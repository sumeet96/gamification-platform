'use server'

// Same reason every sibling action file in this directory carries the
// directive (status-actions.ts:3-8): this imports the DB layer and the
// session reader, which must never end up in pdf-uploader.tsx's client bundle.
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'
import { createHash } from 'node:crypto'
import { validateBoardFromGroups } from '@/scripts/lib/connections-plan.mjs'
import { computeDraftGroupId } from '@/scripts/lib/connections-propose.mjs'

// "Rebuild games" (increment 6 of the six-tiles plan) -- retries the
// board-building stage (crossword + Connections drafts) for one source. The
// deployed function's POST /boards is the only retry mechanism that exists:
// there is no queue, no cron, no waitUntil, so a dropped self-trigger fetch,
// a cold start, or the function scaling to zero mid-run otherwise leaves a
// source stuck until the 15-minute lease staleness window expires with
// nothing prompting a retry.
export async function rebuildGames(sourceId: string, courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // SEC: ownership check FIRST. Two conditions, both required, same shape as
  // the filterSource lookup in page.tsx:71-76 -- s.uploaded_by alone would
  // let an instructor trigger a rebuild for a source parked under a course_id
  // they don't own by guessing/reusing a source id, and c.instructor_id alone
  // (the status-actions.ts:25 pattern) doesn't prove THIS source belongs to
  // THIS course. An instructor must not be able to trigger builds for a
  // course -- or a source -- they do not own.
  const [source] = await sql`
    select s.id
    from sources s
    join courses c on c.id = s.course_id
    where s.id = ${sourceId}
      and c.id = ${courseId}
      and c.instructor_id = ${instructor.id}
      and s.uploaded_by = ${instructor.id}
  `
  if (!source) return { success: false, error: 'Forbidden' }

  // Mark queued, but never stomp a build already in progress. Same guard as
  // the self-trigger in neon-functions/content-processor.ts:470-471 --
  // `is distinct from 'building'`. The real lock lives in POST /boards' own
  // claim UPDATE (games_lease_id); this write only gives the instructor
  // something to see immediately even if the fetch below never lands.
  await sql`
    update sources
    set games_status = 'pending', games_built_at = now()
    where id = ${sourceId}
      and games_status is distinct from 'building'
  `

  return triggerBoardsBuild(sourceId, courseId)
}

/**
 * Fires POST /boards for one source and reconciles `sources.games_status` with the outcome.
 *
 * Split out of rebuildGames (20 Aug 2026) so recomposeBoards below can reuse it verbatim instead of
 * carrying a second copy of the trigger / 409 / failure-write logic.
 *
 * **This function performs NO authorisation and must never be called before the caller has proved
 * ownership.** It is handed a bare source id and cannot tell whose it is; both call sites do their
 * own ownership check first (rebuildGames on the source, recomposeBoards on the course). Keeping the
 * checks at the call sites rather than folding them in here is deliberate -- they check different
 * things, and a single merged check would have to weaken one of them.
 */
async function triggerBoardsBuild(sourceId: string, courseId: number) {
  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // CONTENTPROCESSOR_URL points at /process (upload-actions.ts:82); /boards
  // is its sibling route (increment 5), derived rather than hardcoded so this
  // never needs a second env var or a duplicated host.
  const processUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'
  const boardsUrl = processUrl.replace(/\/process$/, '/boards')

  try {
    const res = await fetch(boardsUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      body: JSON.stringify({ sourceId })
    })

    // A 409 means a build is already running for this source -- the claim
    // UPDATE above already deferred to it (or lost a race to it), and that is
    // not a failure to surface as one.
    if (res.status === 409) {
      revalidatePath(`/instructor/courses/${courseId}`)
      return { success: true, alreadyRunning: true }
    }

    if (!res.ok) {
      console.error(`POST /boards returned ${res.status} for source:`, sourceId)
      await sql`
        update sources
        set games_status = 'failed', games_built_at = now(),
            games_report = jsonb_build_object('error', ${`POST /boards responded ${res.status}`}::text)
        where id = ${sourceId}
      `
      revalidatePath(`/instructor/courses/${courseId}`)
      return { success: false, error: 'Failed to start board building' }
    }
  } catch (err) {
    console.error('Failed to trigger board rebuild', err)
    await sql`
      update sources
      set games_status = 'failed', games_built_at = now(),
          games_report = jsonb_build_object('error', ${String((err as Error)?.message ?? err)}::text)
      where id = ${sourceId}
    `
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: false, error: 'Failed to reach board-building service' }
  }

  revalidatePath(`/instructor/courses/${courseId}`)
  return { success: true }
}

/**
 * "Recompose boards" -- a COURSE-level trigger for the same subject-wide board build.
 *
 * Why this exists alongside rebuildGames (20 Aug 2026). POST /boards is per-source in its argument
 * but subject-wide in its WORK: buildCrosswordStage resolves the triggering source's subject and
 * draws candidates from every approved, page-bearing term in it, and the Connections stage proposes
 * from the whole subject too. So triggering it for ANY one source recomposes the entire course.
 * Exposed per-source, that reads as three separate rebuilds for three decks when it is in fact the
 * same global job run three times.
 *
 * The gap this closes: recomposition is triggered by an UPLOAD, never by an approval. Pooled
 * crossword authors from approved items only, and `canRebuild` (page.tsx) hides the per-source
 * button once a source reaches 'games_ready'. Approve a batch after a source has finished building
 * and there was previously no way to pull those items into a board short of uploading another deck.
 *
 * Non-destructive: classifyLiveBoards RETAINS every live board whose entries are all still in the
 * candidate pool, untouched and with the same id, and only composes ADDITIONAL boards from what is
 * left over (scripts/lib/crossword-pool.mjs, FIX B). It does not remix existing boards -- a better
 * partition never displaces a valid worse one.
 *
 * `sources.subject` is the sanitised course join code (upload-actions.ts:32), so every source in a
 * course shares one subject and any of them is an equivalent trigger.
 */
export async function recomposeBoards(courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // SEC: ownership is checked on the COURSE, not on a source -- this action takes no source id from
  // the caller, so there is no id to forge. The source is chosen below by the server, scoped to the
  // course we just proved the instructor owns.
  const [course] = await sql`
    select id from courses where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) return { success: false, error: 'Forbidden' }

  // Any non-building source in the course is an equivalent trigger (same subject). Newest first,
  // purely for determinism. `is distinct from 'building'` mirrors rebuildGames: never stomp a build
  // already in flight -- POST /boards' own claim UPDATE is the real lock, this just avoids picking a
  // source that would be refused.
  const [source] = await sql`
    select id from sources
    where course_id = ${courseId} and games_status is distinct from 'building'
    order by created_at desc
    limit 1
  `

  if (!source) {
    // Two different causes, one message on purpose: a course with no sources at all and a course
    // whose every source is mid-build both mean "nothing to trigger right now", and distinguishing
    // them would need a second query to say something the instructor cannot act on differently.
    return { success: false, error: 'No source is available to trigger a rebuild. If a build is already running, wait for it to finish.' }
  }

  await sql`
    update sources
    set games_status = 'pending', games_built_at = now()
    where id = ${source.id}
      and games_status is distinct from 'building'
  `

  return triggerBoardsBuild(source.id as string, courseId)
}

// --- Connections board formation (increment 7) --------------------------------------------------
// Turns 4 instructor-picked DRAFT connection_groups (proposed automatically by /boards, increment
// 5) into a playable connection_boards row. See docs/plan "Connections -- propose from
// content_items": a draft is a connection_groups row with no connection_board_groups link; this is
// the only write path that creates that link outside the CLI (scripts/author-connections-boards.mjs,
// which is the curated-JSON path and untouched by this).

// Same content-hash-of-a-natural-key convention as computeBoardId/computeGroupId in
// scripts/lib/connections-plan.mjs, but keyed on the SORTED SELECTED GROUP IDS rather than a
// human-authored slug -- there is no slug in this flow, and sorting first means the id (and
// therefore the upsert below) does not depend on the order the instructor happened to click the 4
// checkboxes in. A double-submit of the same 4 groups therefore lands on the same board id and
// upserts rather than minting a second board.
function computeInstructorBoardId(subject: string, sortedGroupIds: string[]): string {
  return createHash('sha256').update(`${subject}::connections-board::${sortedGroupIds.join(',')}`).digest('hex').slice(0, 32)
}

type ResolvedGroup = {
  id: string
  subject: string
  label: string
  retiredAt: string | null
  linkedToBoard: boolean
  // sourceCourseId is the OWNING course of the member's content_items row, read off `sources` --
  // string (not number) because the driver returns the bigint course_id column as text, same
  // convention content-processor.ts's buildCrosswordStage uses for the identical column. null for a
  // pre-course-id, CLI-authored row (db/027).
  members: Array<{ contentItemId: string; term: string; retiredAt: string | null; sourceCourseId: string | null }>
}

export async function formConnectionsBoard(courseId: number, groupIds: string[]) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // Ownership check FIRST, same rigour as rebuildGames above.
  const [course] = await sql`
    select id, join_code from courses
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) return { success: false, error: 'Forbidden' }

  // connection_groups carries no course_id (db/011's known limitation) -- course scoping rides on
  // `subject`, which is written from this exact sanitisation of the join code
  // (upload-actions.ts's safeJoinCode, and the proposal path that writes draft groups uses the
  // same value). Reused here rather than re-derived so a future change to the sanitiser can't
  // silently diverge between the two call sites.
  const subject = (course.join_code as string).replace(/[^a-zA-Z0-9_-]/g, '')

  const ids = Array.from(new Set(groupIds))
  if (ids.length !== 4) {
    return { success: false, error: `Select exactly 4 groups (got ${ids.length} distinct).` }
  }

  // Resolve every selected group and its members off the DB -- never trust the client's claim
  // about a group's subject, retirement state, or board-link state; that is exactly what
  // validateBoardFromGroups below re-checks server-side.
  const groupRows = await sql`
    select cg.id, cg.subject, cg.label, cg.retired_at as "retiredAt",
      exists(select 1 from connection_board_groups bg where bg.group_id = cg.id) as "linkedToBoard"
    from connection_groups cg
    where cg.id = any(${ids})
  `
  if (groupRows.length !== ids.length) {
    return { success: false, error: 'One or more selected groups no longer exist.' }
  }

  // `ci.term` is selected so validateBoardFromGroups' distinct-tile-TEXT check (added alongside
  // its distinct-id check) actually has something to compare here -- the editor below
  // (editDraftGroup) lets an instructor swap a group's members freely, so two selected groups can
  // now carry two different content_items rows for the identical term in a way the old
  // proposal-only flow couldn't produce.
  //
  // Also joins `sources` for s.course_id -- the course-scope check below verifies membership by
  // this, not by the `subject` string on connection_groups. connection_groups still has no
  // course_id of its own (db/011's known limitation, unchanged by this fix), but every MEMBER
  // resolves to a content_items row, and that row's source carries a real course_id.
  const memberRows = await sql`
    select gm.group_id as "groupId", gm.ordinal, ci.id as "contentItemId", ci.term, ci.retired_at as "retiredAt",
      s.course_id as "sourceCourseId"
    from connection_group_members gm
    join content_items ci on ci.id = gm.content_item_id
    join sources s on s.id = ci.source_id
    where gm.group_id = any(${ids})
    order by gm.group_id, gm.ordinal
  `
  const membersByGroup = new Map<string, Array<{ contentItemId: string; term: string; retiredAt: string | null; sourceCourseId: string | null }>>()
  for (const m of memberRows) {
    const list = membersByGroup.get(m.groupId) ?? []
    list.push({ contentItemId: m.contentItemId, term: m.term, retiredAt: m.retiredAt, sourceCourseId: m.sourceCourseId })
    membersByGroup.set(m.groupId, list)
  }

  const resolvedGroups: ResolvedGroup[] = groupRows.map((g: any) => ({
    id: g.id,
    subject: g.subject,
    label: g.label,
    retiredAt: g.retiredAt,
    linkedToBoard: g.linkedToBoard,
    members: membersByGroup.get(g.id) ?? [],
  }))

  const problems: string[] = validateBoardFromGroups(resolvedGroups)
  // Course-scope check: distinct from validateBoardFromGroups' one-shared-subject check (which
  // only proves the 4 groups agree with EACH OTHER), this proves they agree with THIS course.
  // Verified via each member's actual source course_id, not the sanitised `subject` string --
  // upload-actions.ts's join-code sanitisation can collapse two distinct courses onto the same
  // subject (db/030's header), which made the old `g.subject !== subject` check pass for a group
  // that actually belongs to a different course. A member whose source carries no course_id
  // (legacy CLI-authored content, db/027) falls back to the subject match, the same fallback the
  // candidate queries elsewhere in this file (editDraftGroup, below) already use.
  const courseIdStr = String(courseId)
  if (resolvedGroups.some((g) => g.members.some((m) => !(m.sourceCourseId === courseIdStr || (m.sourceCourseId == null && g.subject === subject))))) {
    problems.push(`selected groups do not belong to this course (course id ${courseId})`)
  }
  if (problems.length > 0) {
    return { success: false, error: problems.join('; ') }
  }

  const sortedGroupIds = [...ids].sort()
  const boardId = computeInstructorBoardId(subject, sortedGroupIds)
  // Ordinal assignment follows the same sorted order used to derive the id -- arbitrary but
  // stable, so a repeat submission of the same 4 groups upserts identical (board_id, ordinal,
  // group_id) rows rather than reshuffling them. See the plan's "board rewrites must not rebind
  // positions in place" rule: this is safe specifically because the id is a hash of the exact
  // group SET, so re-submitting a materially different 4 groups always yields a different id.
  const orderedGroups = sortedGroupIds.map((id) => resolvedGroups.find((g) => g.id === id)!)

  try {
    await sql.transaction([
      // `courseId` here is the parameter this action already verified against
      // `courses.instructor_id` above (line ~231) -- never re-derived from `subject`, which db/030's
      // own header calls out as a lossy, collision-prone key. A board inserted with course_id NULL
      // would be invisible to students the moment serving filters on it, so this is the
      // ownership-verified value, not an unverified client input.
      //
      // course_id is DELIBERATELY ABSENT from the `on conflict` SET. boardId hashes the sorted
      // SELECTED GROUP IDS, not the course -- two different instructors whose join codes sanitise to
      // the same `subject` (upload-actions.ts's collision, see db/030's header) could in principle
      // submit the same 4 group ids and land on the same boardId. If course_id were re-set on
      // conflict, the second submission would silently re-point an already-served board (and every
      // `board_served`/`guess_submitted` event already logged against it) at a different course --
      // dataset corruption in the research log this project exists to produce. Leaving course_id out
      // of the SET means an existing board's course is fixed at first insert and structurally cannot
      // be rebound by a later call, whatever course_id that call carries.
      sql`
        insert into connection_boards (id, subject, course_id) values (${boardId}, ${subject}, ${courseId})
        on conflict (id) do update set subject = excluded.subject
      `,
      ...orderedGroups.map((g, ordinal) => sql`
        insert into connection_board_groups (board_id, group_id, ordinal)
        values (${boardId}, ${g.id}, ${ordinal})
        on conflict (board_id, ordinal) do update set group_id = excluded.group_id
      `),
    ])
  } catch (err) {
    console.error('formConnectionsBoard: transaction failed', err)
    return { success: false, error: 'Failed to write the board' }
  }

  revalidatePath(`/instructor/courses/${courseId}/connections`)
  revalidatePath(`/instructor/courses/${courseId}`)
  return { success: true, boardId }
}

// Dismiss a bad draft group. Needed from day one (per the plan): every upload re-proposes over the
// whole course, so the draft list only grows unless the instructor can prune it. Only ever acts on
// a LIVE, UNLINKED group -- retiring a group already used on a board is a materially different
// action (board retirement) that this function deliberately does not fold in.
export async function retireDraftGroup(groupId: string, courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  const [course] = await sql`
    select id, join_code from courses
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) return { success: false, error: 'Forbidden' }

  const subject = (course.join_code as string).replace(/[^a-zA-Z0-9_-]/g, '')

  // Scoped by subject (this course's) AND liveness AND unlinked -- the same "not exists a board
  // link" predicate the draft query in connections/page.tsx uses, so this can only ever retire a
  // row that page's own draft list actually shows.
  const retired = await sql`
    update connection_groups
    set retired_at = now(), retired_reason = 'ambiguous'
    where id = ${groupId}
      and subject = ${subject}
      and retired_at is null
      and not exists (select 1 from connection_board_groups bg where bg.group_id = connection_groups.id)
    returning id
  `
  if (retired.length === 0) {
    return { success: false, error: 'Group not found, already retired, or already used on a board.' }
  }

  revalidatePath(`/instructor/courses/${courseId}/connections`)
  return { success: true }
}

// Edit a draft group in place: relabel, swap members, or both. The instructor's alternative to
// dismiss-and-hope-a-later-upload-proposes-something-better -- the drafts are repetitive (six of
// ten in the pilot database are blockchain variants), and a human distinguishing "redundant" from
// "useful alternative" is faster and more reliable than a similarity threshold would be. See the
// plan's "Edit Connections draft groups" for the full design; deliberately NO automatic duplicate
// detection is added anywhere in this function -- retireDraftGroup above stays the answer for that.
//
// computeDraftGroupId (scripts/lib/connections-propose.mjs) hashes subject::...::sorted-member-ids,
// so the id depends ONLY on the member set:
//   - label-only change (member ids unchanged) -> id unchanged -> plain in-place UPDATE.
//   - member change -> id changes -> insert the new group + members, retire the old as
//     'superseded', in one transaction. Retire-and-replace (never rewriting members under the old
//     id) is what keeps id = hash(members) true, which is what makes the proposer's own upsert
//     (propose-connections-groups.mjs) idempotent -- a group whose id no longer matched its
//     members would just get re-proposed as a duplicate on the next upload.
export async function editDraftGroup(
  courseId: number,
  groupId: string,
  fields: { label?: string; memberIds?: string[] }
): Promise<{ success: boolean; groupId?: string; mergedInto?: string; error?: string }> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // Ownership check FIRST, same rigour as formConnectionsBoard above.
  const [course] = await sql`
    select id, join_code from courses
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) return { success: false, error: 'Forbidden' }

  const subject = (course.join_code as string).replace(/[^a-zA-Z0-9_-]/g, '')

  // SAFETY BOUNDARY: only a live, UNLINKED group may be edited -- the same `not exists (select 1
  // from connection_board_groups ...)` guard retireDraftGroup uses above. A group already attached
  // to a board is read live at serve time (app/api/connections/board/route.ts), so editing it would
  // change the tiles and revealed category of a board students may already have played, and
  // `events` has no FK to catch that after the fact. This is the one genuinely destructive path in
  // this function -- do not weaken this guard.
  const [group] = await sql`
    select cg.id, cg.subject, cg.label
    from connection_groups cg
    where cg.id = ${groupId}
      and cg.subject = ${subject}
      and cg.retired_at is null
      and not exists (select 1 from connection_board_groups bg where bg.group_id = cg.id)
  `
  if (!group) {
    return { success: false, error: 'Group not found, already retired, or already used on a board.' }
  }

  const label = fields.label !== undefined ? fields.label.trim() : (group.label as string)
  if (!label) return { success: false, error: 'Label cannot be empty' }

  // No member change requested at all: relabel only, id can't have moved.
  if (fields.memberIds === undefined) {
    if (label !== group.label) {
      await sql`update connection_groups set label = ${label} where id = ${group.id}`
      revalidatePath(`/instructor/courses/${courseId}/connections`)
    }
    return { success: true, groupId: group.id }
  }

  // Validate: exactly 4 distinct member ids.
  const memberIds = Array.from(new Set(fields.memberIds))
  if (memberIds.length !== 4) {
    return { success: false, error: `Select exactly 4 members (got ${memberIds.length} distinct).` }
  }

  // Every member must resolve to a live term_definition row in this course's subject -- never
  // trust the client's claim about a candidate id. Same course-or-subject-fallback scoping as the
  // candidate query in connections/page.tsx (course_id match, or a course_id-less CLI-authored row
  // in the same subject).
  const memberRows = await sql`
    select ci.id, ci.term
    from content_items ci
    join sources s on s.id = ci.source_id
    where ci.id = any(${memberIds})
      and ci.kind = 'term_definition'
      and ci.retired_at is null
      and (s.course_id = ${courseId} or (s.course_id is null and ci.subject = ${subject}))
  `
  if (memberRows.length !== 4) {
    return { success: false, error: 'One or more selected members are not live terms in this course.' }
  }

  // Distinct tile TEXT, not just distinct ids -- two different content_items rows carrying the same
  // term would render a board with two identical tiles (the same gap validateBoardFromGroups now
  // also closes at board-formation time).
  const termKeys = new Set(memberRows.map((r: any) => (r.term as string).trim().toLowerCase()))
  if (termKeys.size !== 4) {
    return { success: false, error: 'The 4 members must have 4 distinct terms.' }
  }

  const sortedIds = [...memberIds].sort()
  const newId = computeDraftGroupId(subject, sortedIds)

  // Members unchanged (a relabel that happened to resubmit the same 4 ids, or a reorder of the
  // same set) -- id can't have moved, so this is still just a label update.
  if (newId === group.id) {
    if (label !== group.label) {
      await sql`update connection_groups set label = ${label} where id = ${group.id}`
    }
    revalidatePath(`/instructor/courses/${courseId}/connections`)
    return { success: true, groupId: group.id }
  }

  // Collision: the recomputed id already exists as a LIVE group (there is no UNIQUE constraint on
  // member sets, so two different-id rows CAN carry the identical 4 members). Do not insert a
  // second row for the same member set -- retire the one being edited and report the merge so the
  // UI can say so, rather than silently duplicating.
  const [existingLive] = await sql`
    select id from connection_groups where id = ${newId} and retired_at is null
  `
  if (existingLive) {
    await sql`
      update connection_groups set retired_at = now(), retired_reason = 'superseded'
      where id = ${group.id}
    `
    revalidatePath(`/instructor/courses/${courseId}/connections`)
    return { success: true, mergedInto: existingLive.id }
  }

  // Retire-and-replace, one transaction -- the old group either stays live with its old members, or
  // both the retire and the new group + its 4 members land together. `on conflict` on the insert is
  // defensive idempotency (same convention as formConnectionsBoard's board/board-group upserts
  // above): the recomputed id could already exist as a RETIRED row (e.g. this exact member set was
  // proposed, edited away, and is now being edited back to), and a bare insert would hit that row's
  // primary key instead of reviving it.
  try {
    await sql.transaction([
      sql`
        update connection_groups set retired_at = now(), retired_reason = 'superseded'
        where id = ${group.id}
      `,
      sql`
        insert into connection_groups (id, subject, label) values (${newId}, ${subject}, ${label})
        on conflict (id) do update set subject = excluded.subject, label = excluded.label,
          retired_at = null, retired_reason = null
      `,
      ...sortedIds.map((contentItemId, ordinal) => sql`
        insert into connection_group_members (group_id, content_item_id, ordinal)
        values (${newId}, ${contentItemId}, ${ordinal})
        on conflict (group_id, ordinal) do update set content_item_id = excluded.content_item_id
      `),
    ])
  } catch (err) {
    console.error('editDraftGroup: transaction failed', err)
    return { success: false, error: 'Failed to save changes' }
  }

  revalidatePath(`/instructor/courses/${courseId}/connections`)
  return { success: true, groupId: newId }
}
