'use server'

// Same reason every sibling action file in this directory carries the
// directive (status-actions.ts:3-8): this imports the DB layer and the
// session reader, which must never end up in pdf-uploader.tsx's client bundle.
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'
import { createHash } from 'node:crypto'
import { validateBoardFromGroups } from '@/scripts/lib/connections-plan.mjs'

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
  members: Array<{ contentItemId: string; retiredAt: string | null }>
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

  const memberRows = await sql`
    select gm.group_id as "groupId", gm.ordinal, ci.id as "contentItemId", ci.retired_at as "retiredAt"
    from connection_group_members gm
    join content_items ci on ci.id = gm.content_item_id
    where gm.group_id = any(${ids})
    order by gm.group_id, gm.ordinal
  `
  const membersByGroup = new Map<string, Array<{ contentItemId: string; retiredAt: string | null }>>()
  for (const m of memberRows) {
    const list = membersByGroup.get(m.groupId) ?? []
    list.push({ contentItemId: m.contentItemId, retiredAt: m.retiredAt })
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
  if (resolvedGroups.some((g) => g.subject !== subject)) {
    problems.push(`selected groups do not belong to this course (expected subject "${subject}")`)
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
      sql`
        insert into connection_boards (id, subject) values (${boardId}, ${subject})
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
