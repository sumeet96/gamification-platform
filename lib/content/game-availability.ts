import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { getSql } from '@/lib/db/client'

export const CANONICAL_GAME_IDS = ['quiz', 'match', 'choose-word', 'connections', 'crossword'] as const
export type CanonicalGameId = typeof CANONICAL_GAME_IDS[number]

export type GameAvailability = {
  available: boolean
  resumable: boolean
  /** Quiz's pending marker owns its mode; other games have no setup mode. */
  resumeMode: 'normal' | 'rapid' | null
}

export type StudentGameAvailability = {
  /** False means the server could not determine the student's course or read
   * its release state. Consumers must block a new start in that case. */
  resolved: boolean
  activeReleaseId: string | null
  games: Record<CanonicalGameId, GameAvailability>
}

type StatusRow = {
  active_release_id: string | null
  game_type: string | null
  status: string | null
}

type ResumableRow = Record<CanonicalGameId, boolean | null> & {
  quiz_game_type: string | null
}

function emptyGames(): Record<CanonicalGameId, GameAvailability> {
  return {
    quiz: { available: false, resumable: false, resumeMode: null },
    match: { available: false, resumable: false, resumeMode: null },
    'choose-word': { available: false, resumable: false, resumeMode: null },
    connections: { available: false, resumable: false, resumeMode: null },
    crossword: { available: false, resumable: false, resumeMode: null },
  }
}

export function unresolvedGameAvailability(): StudentGameAvailability {
  return { resolved: false, activeReleaseId: null, games: emptyGames() }
}

/** Maps the release-owned status rows to the dashboard's five canonical tiles.
 * Quiz remains one tile but starts in either mode, so both internal statuses
 * must be ready before its new-start affordance is enabled. */
export function availabilityFromRows(
  activeReleaseId: string | null,
  rows: readonly Pick<StatusRow, 'game_type' | 'status'>[],
  resumable: Partial<Record<CanonicalGameId, boolean>> = {},
): StudentGameAvailability {
  const games = emptyGames()
  const ready = new Set(rows.filter((row) => row.status === 'ready').map((row) => row.game_type))
  if (activeReleaseId) {
    games.quiz.available = ready.has('quiz-normal') && ready.has('quiz-rapid')
    games.match.available = ready.has('match')
    games['choose-word'].available = ready.has('choose-word')
    games.connections.available = ready.has('connections')
    games.crossword.available = ready.has('crossword')
  }
  for (const game of CANONICAL_GAME_IDS) games[game].resumable = resumable[game] === true
  return { resolved: true, activeReleaseId, games }
}

/** Reads the active *published* release and statuses for one server-resolved
 * course. A missing pointer/status is a normal unavailable state; a query
 * failure is represented by null so callers can return retryable 503. */
export async function getCourseGameAvailability(
  sql: NonNullable<ReturnType<typeof getSql>>,
  courseId: string,
): Promise<Pick<StudentGameAvailability, 'activeReleaseId' | 'games'> | null> {
  try {
    const rows = (await sql`
      select r.id as active_release_id, gs.game_type, gs.status
      from courses c
      left join content_releases r
        on r.id = c.active_content_release_id
       and r.course_id = c.id
       and r.published_at is not null
      left join content_release_game_status gs on gs.release_id = r.id
      where c.id = ${courseId}::bigint
    `) as StatusRow[]
    if (rows.length === 0) return availabilityFromRows(null, [])
    const activeReleaseId = rows[0].active_release_id
    const availability = availabilityFromRows(activeReleaseId, rows)
    return { activeReleaseId: availability.activeReleaseId, games: availability.games }
  } catch (error) {
    console.error('game availability: active release lookup failed', error)
    return null
  }
}

/** Dashboard/read-model boundary. Identity and course come only from the
 * session helpers. Outstanding attempts are release-independent on purpose:
 * a published pointer swap must never hide a board or item already issued.
 * `resumable` also covers an elapsed open attempt: its game route owns the
 * required atomic expiry/finalization before it consults availability. */
export async function getCurrentStudentGameAvailability(): Promise<StudentGameAvailability> {
  const sql = getSql()
  if (!sql) return unresolvedGameAvailability()

  const [student, course] = await Promise.all([getCurrentStudent(), resolveCurrentStudentCourseId()])
  if (!student || !course.ok) return unresolvedGameAvailability()

  const [availability, resumableRows] = await Promise.all([
    getCourseGameAvailability(sql, course.courseId),
    (async (): Promise<ResumableRow[] | null> => {
      try {
        return (await sql`
          select
            exists (
              select 1 from quiz_serve_anchors a
              join content_releases r on r.id = a.content_release_id
                and r.course_id = a.course_id and r.published_at is not null
              where a.student_id = ${student.id} and a.course_id = ${course.courseId}::bigint
                and a.consumed_event_id is null and a.invalidated_at is null
            ) as quiz,
            (
              select a.game_type from quiz_serve_anchors a
              join content_releases r on r.id = a.content_release_id
                and r.course_id = a.course_id and r.published_at is not null
              where a.student_id = ${student.id} and a.course_id = ${course.courseId}::bigint
                and a.consumed_event_id is null and a.invalidated_at is null
              order by a.served_at, a.nonce
              limit 1
            ) as quiz_game_type,
            exists (
              select 1 from events e
              join content_items ci on ci.id = e.content_item_id
              join content_releases r on r.id = ci.content_release_id
                and r.course_id = e.course_id and r.published_at is not null
              where e.student_id = ${student.id} and e.course_id = ${course.courseId}::bigint
                and e.event_type = 'board_token_issued' and e.game_type = 'choose-word'
                and e.answer_consumed_at is null and e.answer_invalidated_at is null
            ) as "choose-word",
            exists (
              select 1 from board_attempts a
              where a.student_id = ${student.id} and a.course_id = ${course.courseId}::bigint
                and a.game_type = 'match' and a.state = 'open'
            ) as match,
            exists (
              select 1 from board_attempts a
              where a.student_id = ${student.id} and a.course_id = ${course.courseId}::bigint
                and a.game_type = 'connections' and a.state = 'open'
            ) as connections,
            exists (
              select 1 from board_attempts a
              where a.student_id = ${student.id} and a.course_id = ${course.courseId}::bigint
                and a.game_type = 'crossword' and a.state = 'open'
            ) as crossword
        `) as ResumableRow[]
      } catch (error) {
        console.error('game availability: resumable attempt lookup failed', error)
        return null
      }
    })(),
  ])
  if (!availability || !resumableRows?.[0]) return unresolvedGameAvailability()
  const games = availability.games
  for (const game of CANONICAL_GAME_IDS) games[game].resumable = resumableRows[0][game] === true
  if (games.quiz.resumable) {
    games.quiz.resumeMode = resumableRows[0].quiz_game_type === 'quiz-rapid'
      ? 'rapid'
      : resumableRows[0].quiz_game_type === 'quiz-normal'
        ? 'normal'
        : null
  }
  return { resolved: true, activeReleaseId: availability.activeReleaseId, games }
}

/** Stable public error for a missing/blocked game. This is deliberately not
 * marked retryable: only a future instructor publication/status change can
 * make a new start possible. */
export function gameUnavailable(): Response {
  return Response.json({ ok: false, error: 'game unavailable' }, { status: 409 })
}
