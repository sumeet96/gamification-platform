import { randomUUID } from 'node:crypto'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { getSql } from '@/lib/db/client'
import { BOARD_SIZE as MATCH_BOARD_SIZE } from '@/lib/games/match'

export const RELEASE_GAMES = ['quiz-normal', 'quiz-rapid', 'match', 'choose-word', 'connections', 'crossword'] as const
type ReleaseGame = typeof RELEASE_GAMES[number]
type PublishedGameStatus = 'ready' | 'blocked'

// Connections may be published as blocked, but cannot be the only available
// activity. The two quiz modes stay separate for serving yet one conceptual
// game for this publication rule.
const TIMER_SENSITIVE_GAMES: readonly ReleaseGame[] = ['quiz-normal', 'quiz-rapid', 'match', 'choose-word', 'crossword']
const ARCHIVABLE_RELEASE_STATUSES = new Set(['review', 'ready', 'failed', 'retired'])

export function canArchiveRelease(input: {
  status: string
  isActive: boolean
  isArchived: boolean
  hasPendingRun: boolean
  hasActiveLease: boolean
}): boolean {
  return !input.isActive
    && !input.isArchived
    && ARCHIVABLE_RELEASE_STATUSES.has(input.status)
    && !input.hasPendingRun
    && !input.hasActiveLease
}

function iso(value: string | Date | null): string | null {
  return value ? new Date(value).toISOString() : null
}

async function assertCourseOwner(courseId: number, instructorId?: string) {
  if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new Error('Invalid course')
  const instructor = await getCurrentInstructor()
  if (!instructor || (instructorId && instructor.id !== instructorId)) throw new Error('Unauthorized')
  const sql = getSql()
  if (!sql) throw new Error('Database unavailable')
  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) throw new Error('Forbidden')
  return sql
}

/** Candidate source IDs are validated inside the same statement that creates
 * the release and queued run; a caller cannot smuggle another course's deck. */
export async function startContentRelease(courseId: number, selectedSourceIds: string[]) {
  const sql = await assertCourseOwner(courseId)
  const ids = [...new Set(selectedSourceIds)]
  if (ids.length < 2 || ids.length !== selectedSourceIds.length
    || ids.some((id) => typeof id !== 'string' || !id.trim() || id.length > 128)) {
    throw new Error('Select at least two distinct uploaded decks')
  }
  const releaseId = `rel_${randomUUID()}`
  const runId = `run_${randomUUID()}`
  // A worker that died after taking the lease must not block this course
  // indefinitely. The worker checks its run status and token before writes.
  await sql`
    with expired as (
      update content_generation_runs r set status = 'failed', finished_at = now(),
        error_message = 'Generation lease expired before completion'
      where r.course_id = ${courseId} and (
        (r.status = 'queued' and r.queued_at < now() - interval '10 minutes')
        or (r.status = 'running' and r.lease_expires_at < now()
          and not exists (
            select 1 from course_generation_leases l
            where l.course_id = r.course_id and l.generation_run_id = r.id
              and l.lease_token = r.lease_token and l.released_at is null and l.expires_at >= now()
          ))
      )
      returning r.id, r.release_id, r.course_id
    ), released as (
      update course_generation_leases l set released_at = now()
      from expired e where l.course_id = e.course_id and l.generation_run_id = e.id
        and l.released_at is null
      returning l.course_id
    )
    update content_releases c set status = 'failed'
    from expired e where c.id = e.release_id and c.course_id = e.course_id
      and c.status in ('candidate', 'generating')
  `
  const rows = await sql`
    with eligible as (
      select count(*)::int as n
      from sources
      where course_id = ${courseId} and id = any(${ids}::text[]) and status = 'ready'
    ), created as (
      insert into content_releases (id, course_id, status, selected_source_ids)
      select ${releaseId}, ${courseId}, 'candidate', ${ids}::text[]
      from eligible where n = ${ids.length}
        and not exists (
          select 1 from content_generation_runs
          where course_id = ${courseId} and status in ('queued', 'running')
        )
      returning id, course_id
    )
    insert into content_generation_runs (id, release_id, course_id, status)
    select ${runId}, id, course_id, 'queued' from created
    returning id
  `
  if (rows.length !== 1) throw new Error('Selected decks are unavailable or generation is in progress')

  const processUrl = process.env.CONTENTPROCESSOR_URL
  const token = process.env.CONTENTPROCESSOR_TOKEN
  if (!processUrl || !token) {
    await sql`
      with failed as (
        update content_generation_runs set status = 'failed', finished_at = now(),
          error_message = 'Generation service is not configured'
        where id = ${runId} and status = 'queued' returning release_id
      )
      update content_releases set status = 'failed'
      where id in (select release_id from failed) and status = 'candidate'
    `
    throw new Error(`Release ${releaseId} could not start; generation service is not configured`)
  }
  const generateUrl = new URL('releases/generate', processUrl.replace(/\/process\/?$/, '/'))
  let response: Response
  try {
    response = await fetch(generateUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ courseId, releaseId, runId }),
    })
  } catch {
    throw new Error(`Release ${releaseId} queued; check its status before starting another release`)
  }
  if (!response.ok) {
    // A definitive HTTP refusal leaves a queued job with no worker. If the
    // worker already acquired it, the status predicate preserves that run.
    await sql`
      with failed as (
        update content_generation_runs set status = 'failed', finished_at = now(),
          error_message = ${`Generation trigger returned ${response.status}`}
        where id = ${runId} and status = 'queued' returning release_id
      )
      update content_releases set status = 'failed'
      where id in (select release_id from failed) and status = 'candidate'
    `
    throw new Error(`Release ${releaseId} generation trigger returned ${response.status}`)
  }
  return { releaseId, runId }
}

/** Only the explicitly chosen, owned candidate can be used for Connections
 * authoring. No subject/join-code fallback exists for release content. */
export async function getInstructorAuthoringRelease(courseId: number, instructorId: string, releaseId: string): Promise<string | null> {
  const sql = await assertCourseOwner(courseId, instructorId)
  const [row] = await sql`
    select r.id from content_releases r join courses c on c.id = r.course_id
    where r.id = ${releaseId} and r.course_id = ${courseId}
      and r.status in ('review', 'ready')
      and c.active_content_release_id is distinct from r.id
  `
  return row ? String(row.id) : null
}

type Readiness = {
  mcqReviewed: number
  mcqPlayable: number
  matchPlayable: number
  wordTerms: number
  connections: number
  crossword: number
}

/** Recomputes readiness from reviewed rows and viable release-owned boards.
 * Pipeline status is useful for the UI, but is never publication authority. */
async function readReadiness(sql: NonNullable<ReturnType<typeof getSql>>, courseId: number, releaseId: string): Promise<Readiness> {
  const [counts] = await sql`
    select count(*) filter (where ci.kind = 'mcq'
        and s.course_id = ${courseId}
        and ci.reviewed_at is not null and ci.retired_at is null)::int as "mcqReviewed",
      count(*) filter (where ci.kind = 'mcq'
        and s.course_id = ${courseId}
        and ci.reviewed_at is not null and ci.retired_at is null
        and btrim(ci.id) <> ''
        and ci.stem is not null and trim(ci.stem) <> ''
        and case when jsonb_typeof(ci.options) = 'array' then
          jsonb_array_length(ci.options) >= 2
          and ci.answer >= 0
          and ci.answer < jsonb_array_length(ci.options)
          and not exists (
            select 1 from jsonb_array_elements(
              case when jsonb_typeof(ci.options) = 'array' then ci.options else '[]'::jsonb end
            ) as option_value(value)
            where jsonb_typeof(option_value.value) <> 'string'
              or btrim(option_value.value #>> '{}') = ''
          )
          and (select count(distinct option_value.value #>> '{}') = jsonb_array_length(ci.options)
            from jsonb_array_elements(
              case when jsonb_typeof(ci.options) = 'array' then ci.options else '[]'::jsonb end
            ) as option_value(value))
        else false end)::int as "mcqPlayable",
      count(*) filter (where ci.kind = 'term_definition'
        and s.course_id = ${courseId}
        and recipe is distinct from 'connections-tile-v1'
        and term is not null and trim(term) <> '' and clue is not null and trim(clue) <> ''
        and case when jsonb_typeof(distractors) = 'array'
          then jsonb_array_length(distractors) >= 3
            and (select count(*) = 3
              and count(*) filter (where jsonb_typeof(d.value) = 'string' and btrim(d.value #>> '{}') <> '') = 3
              and count(distinct d.value #>> '{}') = 3
              and count(*) filter (where d.value #>> '{}' = ci.term) = 0
              from jsonb_array_elements(
                case when jsonb_typeof(distractors) = 'array' then distractors else '[]'::jsonb end
              ) with ordinality as d(value, ordinal)
              where d.ordinal <= 3)
          else false
        end)::int as "wordTerms"
    from content_items ci join sources s on s.id = ci.source_id
    where ci.content_release_id = ${releaseId} and ci.reviewed_at is not null and ci.retired_at is null
  `
  const [matchPool] = await sql`
    select coalesce(max(subject_pool.item_count), 0)::int as "matchPlayable"
    from (
      select ci.subject, count(*)::int as item_count
      from content_items ci join sources s on s.id = ci.source_id
      where ci.content_release_id = ${releaseId}
        and ci.kind = 'term_definition' and s.course_id = ${courseId}
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and trim(ci.term) <> ''
        and ci.clue is not null and trim(ci.clue) <> ''
        and ci.reviewed_at is not null and ci.retired_at is null
      group by ci.subject
    ) subject_pool
  `
  const [boards] = await sql`
    select
      (select count(*)::int from connection_boards b
       where b.content_release_id = ${releaseId} and b.course_id = ${courseId} and b.retired_at is null
         and (select count(distinct gm.content_item_id) from connection_board_groups bg
              join connection_group_members gm on gm.group_id = bg.group_id
              join content_items ci on ci.id = gm.content_item_id
              where bg.board_id = b.id and ci.content_release_id = ${releaseId}
                and ci.kind = 'term_definition' and ci.term is not null and btrim(ci.term) <> ''
                and ci.reviewed_at is not null and ci.retired_at is null) = 16
         and (select count(*) from connection_board_groups where board_id = b.id) = 4
         and not exists (
           select 1 from connection_board_groups bg
           where bg.board_id = b.id and
             (select count(*) from connection_group_members gm where gm.group_id = bg.group_id) <> 4
         )
         and not exists (
           select 1 from connection_board_groups bg
           join connection_groups cg on cg.id = bg.group_id
           join connection_group_members gm on gm.group_id = bg.group_id
           join content_items ci on ci.id = gm.content_item_id
           where bg.board_id = b.id and (cg.content_release_id is distinct from ${releaseId}
             or cg.retired_at is not null or cg.label is null or trim(cg.label) = ''
             or ci.content_release_id is distinct from ${releaseId}
             or ci.kind <> 'term_definition' or ci.term is null or btrim(ci.term) = ''
             or ci.reviewed_at is null or ci.retired_at is not null)
         )
      ) as connections,
      (select count(*)::int from crossword_boards b
       join content_releases r on r.id = b.content_release_id
       where b.content_release_id = ${releaseId} and b.course_id = ${courseId} and b.retired_at is null
         and b.width > 0 and b.height > 0
         and (select count(*) from crossword_entries ce
              join content_items ci on ci.id = ce.content_item_id
              where ce.board_id = b.id and ci.content_release_id = ${releaseId}
                and btrim(ce.clue) <> '' and btrim(ce.fragment) <> ''
                and ci.kind = 'term_definition'
                and ci.reviewed_at is not null and ci.retired_at is null) >= 6
         and (select count(distinct ci.source_id) from crossword_entries ce
              join content_items ci on ci.id = ce.content_item_id
              where ce.board_id = b.id) >= 2
         and not exists (
           select 1 from crossword_entries ce
           left join content_items ci on ci.id = ce.content_item_id
           where ce.board_id = b.id and (ci.id is null
             or ci.content_release_id is distinct from ${releaseId}
             or ci.kind <> 'term_definition'
             or btrim(ce.clue) = '' or btrim(ce.fragment) = ''
             or ci.reviewed_at is null or ci.retired_at is not null
             or ce.x < 0 or ce.y < 0 or ce.direction not in ('H', 'V')
             or (ce.direction = 'H' and (ce.y >= b.height or ce.x + char_length(ce.fragment) > b.width))
             or (ce.direction = 'V' and (ce.x >= b.width or ce.y + char_length(ce.fragment) > b.height)))
         )
         and (select count(*) = count(distinct ce.content_item_id)
                and count(*) = count(distinct ce.ordinal)
              from crossword_entries ce where ce.board_id = b.id)
         and not exists (
           select 1 from crossword_entries ce
           join content_items ci on ci.id = ce.content_item_id
           where ce.board_id = b.id group by ci.source_id
           having count(*) > case cardinality(r.selected_source_ids)
             when 2 then 10 when 3 then 7 else 6 end
         )
         and not exists (
           select 1 from crossword_entries ce
           join content_items ci on ci.id = ce.content_item_id
           where ce.board_id = b.id group by ci.source_id
           having count(*) > case cardinality(r.selected_source_ids)
             when 2 then 10 when 3 then 7 else 6 end
         )
      ) as crossword
  `
  return { mcqReviewed: Number(counts?.mcqReviewed ?? 0), mcqPlayable: Number(counts?.mcqPlayable ?? 0),
    matchPlayable: Number(matchPool?.matchPlayable ?? 0), wordTerms: Number(counts?.wordTerms ?? 0),
    connections: Number(boards?.connections ?? 0), crossword: Number(boards?.crossword ?? 0) }
}

function playableGames(readiness: Readiness): string[] {
  return [
    ...(readiness.mcqPlayable >= 1 && readiness.mcqPlayable === readiness.mcqReviewed ? ['quiz-normal', 'quiz-rapid'] : []),
    ...(readiness.matchPlayable >= MATCH_BOARD_SIZE ? ['match'] : []),
    ...(readiness.wordTerms >= 1 ? ['choose-word'] : []),
    ...(readiness.connections >= 1 ? ['connections'] : []),
    ...(readiness.crossword >= 1 ? ['crossword'] : []),
  ]
}

function candidateGameStatuses(readiness: Readiness): Map<ReleaseGame, PublishedGameStatus> {
  const playable = new Set(playableGames(readiness))
  return new Map(RELEASE_GAMES.map((game) => [game, playable.has(game) ? 'ready' : 'blocked']))
}

function isPartialPublicationCandidate(statuses: Map<ReleaseGame, PublishedGameStatus>, selectedSourceCount: number) {
  if (selectedSourceCount < 2) return false
  const quizNormal = statuses.get('quiz-normal')
  const quizRapid = statuses.get('quiz-rapid')
  if (quizNormal === undefined || quizRapid === undefined || quizNormal !== quizRapid) return false
  return TIMER_SENSITIVE_GAMES.some((game) => statuses.get(game) === 'ready')
}

export async function getCourseReleaseOverview(courseId: number, instructorId: string) {
  const sql = await assertCourseOwner(courseId, instructorId)
  const [course] = await sql`select active_content_release_id from courses where id = ${courseId}`
  const sourceRows = await sql`
    select s.id, s.title, s.status, s.created_at as "createdAt",
      count(ci.id)::int as "itemCount",
      count(ci.id) filter (where ci.reviewed_at is not null and ci.retired_at is null)::int as "approvedItemCount"
    from sources s left join content_items ci on ci.source_id = s.id
    where s.course_id = ${courseId}
    group by s.id order by s.created_at desc
  `
  const releaseRows = await sql`
    select r.id, r.status, r.created_at as "createdAt", r.published_at as "publishedAt",
      r.deleted_at as "archivedAt", r.selected_source_ids as "selectedSourceIds",
      count(ci.id)::int as "generatedCount",
      count(ci.id) filter (where ci.reviewed_at is not null and ci.retired_at is null)::int as "reviewedCount",
      exists (
        select 1 from content_generation_runs gr
        where gr.release_id = r.id and gr.course_id = r.course_id
          and gr.status in ('queued', 'running')
      ) as "hasPendingRun",
      exists (
        select 1
        from course_generation_leases l
        join content_generation_runs gr
          on gr.id = l.generation_run_id
         and gr.course_id = l.course_id
         and gr.lease_token = l.lease_token
        where gr.release_id = r.id and gr.course_id = r.course_id
          and l.released_at is null and l.expires_at >= now()
      ) as "hasActiveLease"
    from content_releases r left join content_items ci on ci.content_release_id = r.id
    where r.course_id = ${courseId}
    group by r.id order by r.created_at desc
  `
  const releases = await Promise.all(releaseRows.map(async (row) => {
    const releaseId = String(row.id)
    const ready = await readReadiness(sql, courseId, releaseId)
    const previewStatuses = candidateGameStatuses(ready)
    const gameRows = await sql`
      select game_type, status, generated_count, reviewed_count, playable_count
      from content_release_game_status where release_id = ${releaseId}
    `
    const gameMap = new Map(gameRows.map((game) => [String(game.game_type), game]))
    // Candidate readiness is a server-derived preview. db/054 writes the
    // immutable six-row ready/blocked manifest inside publication; every
    // published release, including a retired one, must keep showing that
    // historical manifest rather than its current retired content.
    const isPublished = row.publishedAt != null
    const hasValidPublishedManifest = isPublished
      && gameRows.length === RELEASE_GAMES.length
      && RELEASE_GAMES.every((game) => {
        const status = String(gameMap.get(game)?.status ?? '')
        return status === 'ready' || status === 'blocked'
      })
      && gameMap.get('quiz-normal')?.status === gameMap.get('quiz-rapid')?.status
    const gameStatuses = new Map<ReleaseGame, PublishedGameStatus>(RELEASE_GAMES.map((game) => {
      const publishedStatus = String(gameMap.get(game)?.status ?? '')
      const status = hasValidPublishedManifest && (publishedStatus === 'ready' || publishedStatus === 'blocked')
        ? publishedStatus
        : isPublished ? 'blocked' : previewStatuses.get(game)!
      return [game, status]
    }))
    const isPublishableCandidate = isPartialPublicationCandidate(gameStatuses, Array.isArray(row.selectedSourceIds) ? row.selectedSourceIds.length : 0)
    // Old visibility markers must never bury the currently serving release or
    // a resumed job. Keep them in the working list until the work is terminal.
    const isArchived = row.archivedAt != null
      && releaseId !== course.active_content_release_id
      && !Boolean(row.hasPendingRun) && !Boolean(row.hasActiveLease)
      && !['candidate', 'generating'].includes(String(row.status))
    const canReactivate = isPublished && releaseId !== course.active_content_release_id && hasValidPublishedManifest
    const canArchive = canArchiveRelease({
      status: String(row.status),
      isActive: releaseId === course.active_content_release_id,
      isArchived,
      hasPendingRun: Boolean(row.hasPendingRun),
      hasActiveLease: Boolean(row.hasActiveLease),
    })
    return {
      id: releaseId, status: String(row.status), createdAt: iso(row.createdAt as Date | string | null),
      publishedAt: iso(row.publishedAt as Date | string | null),
      archivedAt: iso(row.archivedAt as Date | string | null),
      isArchived,
      canReactivate,
      canArchive,
      hasPendingGeneration: Boolean(row.hasPendingRun) || Boolean(row.hasActiveLease),
      selectedSourceIds: row.selectedSourceIds as string[],
      yieldByGame: RELEASE_GAMES.map((game) => ({ game,
        generated: Number(gameMap.get(game)?.generated_count ?? 0),
        reviewed: Number(gameMap.get(game)?.reviewed_count ?? 0),
        status: gameStatuses.get(game)!, playable: gameStatuses.get(game) === 'ready' })),
      reviewSummary: `${row.reviewedCount} of ${row.generatedCount} items approved`,
      playableGames: RELEASE_GAMES.filter((game) => gameStatuses.get(game) === 'ready'),
      canPublish: String(row.status) === 'review' && isPublishableCandidate
        && releaseId !== course.active_content_release_id,
    }
  }))
  return {
    sources: sourceRows.map((row) => ({ id: String(row.id), title: String(row.title), status: String(row.status),
      createdAt: iso(row.createdAt as Date | string | null), itemCount: Number(row.itemCount),
      approvedItemCount: Number(row.approvedItemCount) })),
    releases,
    activeReleaseId: course.active_content_release_id ? String(course.active_content_release_id) : null,
  }
}

/** Publication is one database transaction owned by the migration function.
 * It rechecks live content and board readiness, then switches the pointer. */
export async function publishContentRelease(courseId: number, releaseId: string) {
  const sql = await assertCourseOwner(courseId)
  const [row] = await sql`
    select publish_content_release(${courseId}, ${releaseId}) as id
  `
  if (!row || row.id !== releaseId) throw new Error('Publication conditions changed; refresh and retry')
  return { releaseId }
}

/** Reactivates a previously published release atomically. */
export async function reactivateContentRelease(courseId: number, releaseId: string) {
  const sql = await assertCourseOwner(courseId)
  const [row] = await sql`
    select reactivate_content_release(${courseId}, ${releaseId}) as id
  `
  if (!row || row.id !== releaseId) throw new Error('Reactivation failed; refresh and retry')
  return { releaseId }
}

/** Archives or restores an inactive release without deleting its content or history. */
export async function setContentReleaseArchived(courseId: number, releaseId: string, archived: boolean) {
  const sql = await assertCourseOwner(courseId)
  const [row] = await sql`
    select soft_delete_content_release(${courseId}, ${releaseId}, ${!archived}) as success
  `
  return { success: Boolean(row?.success) }
}
