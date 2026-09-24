import { randomUUID } from 'node:crypto'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { leaderboardBoundary } from '@/lib/leaderboard/boundary'
import { LEADERBOARD_SCORING_VERSION, scoreLeaderboardEvents, topFiveWithTies,
  type LeaderboardScoreEvent, type RankedEntry } from '@/lib/leaderboard/score'
import { serviceUnavailable } from '@/lib/http/service-unavailable'

export const dynamic = 'force-dynamic'

interface EventRow {
  eventId: string
  studentId: string
  contentItemId: string | null
  gameType: string | null
  eventType: string
  pointsDelta: number | null
  boardAttemptId: string | null
  terminalReason: string | null
  entriesCorrect: number | null
  entriesWrong: number | null
  entriesNotAttempted: number | null
  timeLimit: number | null
  serverTimeTakenMs: number | null
  maxTimeBonus: number | null
}

/** Only DB-owned, already committed event rows visible to this statement are
 * included. Persisting the result prevents later expiry finalizers from
 * rewriting what a student saw at an earlier refresh boundary. */
async function makeSnapshot(
  sql: NonNullable<ReturnType<typeof getSql>>,
  courseId: string,
  arm: 'time-tight' | 'time-off',
  boundaryAt: Date,
) {
  const [existing] = await sql`
    select id, standings from leaderboard_snapshots
    where course_id = ${courseId} and experimental_arm = ${arm}
      and boundary_at = ${boundaryAt.toISOString()} and scoring_version = ${LEADERBOARD_SCORING_VERSION}
  `
  if (existing) return { id: String(existing.id), standings: existing.standings as RankedEntry[] }
  const eventRows = await sql`
    select e.id as "eventId", e.student_id as "studentId", e.content_item_id as "contentItemId",
      e.game_type as "gameType", e.event_type as "eventType",
      e.points_delta as "pointsDelta", e.board_attempt_id as "boardAttemptId",
      e.terminal_reason as "terminalReason", e.entries_correct as "entriesCorrect",
      e.entries_wrong as "entriesWrong", e.entries_not_attempted as "entriesNotAttempted",
      e.time_limit as "timeLimit", e.server_time_taken_ms as "serverTimeTakenMs",
      (a.scoring_snapshot->'points'->>'maxTimeBonus')::int as "maxTimeBonus"
    from events e
    join course_enrollments en on en.student_id = e.student_id and en.course_id = e.course_id
    left join board_attempts a on a.id = e.board_attempt_id
    left join content_items ci on ci.id = e.content_item_id
    left join sources s on s.id = ci.source_id
    left join content_releases r on r.id = ci.content_release_id
    where e.course_id = ${courseId} and en.experimental_arm = ${arm}
      and e.created_at < ${boundaryAt.toISOString()} and e.points_delta is not null
      and (e.game_type not in ('quiz-normal', 'quiz-rapid') or (
        e.event_type = 'question_answered' and ci.kind = 'mcq'
        and s.course_id = e.course_id and r.course_id = e.course_id
        and r.published_at is not null and ci.reviewed_at is not null
      ))
    order by e.id asc
  ` as EventRow[]
  const scores = scoreLeaderboardEvents(eventRows as LeaderboardScoreEvent[])
  const roster = await sql`
    select en.student_id as "studentId", split_part(trim(cr.full_name), ' ', 1) as "firstName"
    from course_enrollments en
    join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id
    where en.course_id = ${courseId} and en.experimental_arm = ${arm}
      and cr.full_name is not null and trim(cr.full_name) <> ''
  ` as Array<{ studentId: string; firstName: string }>
  const standings = topFiveWithTies(roster.map((student) => ({
    studentId: student.studentId,
    firstName: student.firstName,
    points: scores.get(student.studentId) ?? 0,
  })))
  const id = `lbs_${randomUUID()}`
  await sql`
    insert into leaderboard_snapshots
      (id, course_id, experimental_arm, boundary_at, cutoff_at, scoring_version, standings, entry_count)
    values (${id}, ${courseId}, ${arm}, ${boundaryAt.toISOString()}, ${boundaryAt.toISOString()},
      ${LEADERBOARD_SCORING_VERSION}, ${JSON.stringify(standings)}::jsonb, ${standings.length})
    on conflict (course_id, experimental_arm, boundary_at, scoring_version) do nothing
  `
  const [saved] = await sql`
    select id, standings from leaderboard_snapshots
    where course_id = ${courseId} and experimental_arm = ${arm}
      and boundary_at = ${boundaryAt.toISOString()} and scoring_version = ${LEADERBOARD_SCORING_VERSION}
  `
  if (!saved) throw new Error('Leaderboard snapshot could not be read')
  return { id: String(saved.id), standings: saved.standings as RankedEntry[] }
}

export async function GET() {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) return course.reason === 'error' ? serviceUnavailable()
    : Response.json({ ok: false, error: 'no active course' }, { status: 403 })
  const sql = getSql()
  if (!sql) return serviceUnavailable()
  try {
    const [enrollment] = await sql`
      select en.experimental_arm, c.leaderboard_approved_at, c.leaderboard_approval_reference,
        exists(select 1 from course_roster where course_id = c.id) as roster_present,
        exists(select 1 from course_roster where course_id = c.id
          and (full_name is null or trim(full_name) = '' or section is null or trim(section) = '')) as roster_incomplete
      from course_enrollments en join courses c on c.id = en.course_id
      where en.student_id = ${student.id} and en.course_id = ${course.courseId}
    `
    if (!enrollment) return Response.json({ ok: false, error: 'no enrollment' }, { status: 403 })
    const arm = enrollment.experimental_arm
    const approved = Boolean(enrollment.leaderboard_approved_at && enrollment.leaderboard_approval_reference)
    if (!approved || !enrollment.roster_present || enrollment.roster_incomplete
      || (arm !== 'time-tight' && arm !== 'time-off')) {
      return Response.json({ ok: true, enabled: false, snapshotId: null, boundaryAt: null, arm: null, entries: [] })
    }
    const boundaryAt = leaderboardBoundary(new Date())
    const snapshot = await makeSnapshot(sql, course.courseId, arm, boundaryAt)
    return Response.json({ ok: true, enabled: true, snapshotId: snapshot.id,
      boundaryAt: boundaryAt.toISOString(), arm,
      entries: snapshot.standings.map((entry) => ({ rank: entry.rank, firstName: entry.firstName,
        points: entry.points, isYou: entry.studentId === student.id })) })
  } catch (error) {
    console.error('leaderboard: failed to load immutable standing', error)
    return serviceUnavailable()
  }
}

/** UI acknowledgement after the approved panel has rendered. The snapshot
 * identity, course and timer arm are rechecked against the signed-in student. */
export async function POST(req: Request) {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) return course.reason === 'error' ? serviceUnavailable()
    : Response.json({ ok: false, error: 'no active course' }, { status: 403 })
  let snapshotId: unknown
  try { snapshotId = (await req.json()).snapshotId } catch { return Response.json({ ok: false }, { status: 400 }) }
  if (typeof snapshotId !== 'string' || !/^lbs_[a-f0-9-]{36}$/.test(snapshotId)) {
    return Response.json({ ok: false, error: 'invalid snapshot' }, { status: 400 })
  }
  const sql = getSql()
  if (!sql) return serviceUnavailable()
  try {
    const inserted = await sql`
      insert into leaderboard_exposures (snapshot_id, student_id, course_id, experimental_arm)
      select s.id, ${student.id}, s.course_id, s.experimental_arm
      from leaderboard_snapshots s
      join course_enrollments en on en.course_id = s.course_id and en.student_id = ${student.id}
      join courses c on c.id = s.course_id
      where s.id = ${snapshotId} and s.course_id = ${course.courseId}
        and s.experimental_arm = en.experimental_arm
        and c.leaderboard_approved_at is not null and c.leaderboard_approval_reference is not null
        and exists (select 1 from course_roster where course_id = c.id)
        and not exists (select 1 from course_roster where course_id = c.id
          and (full_name is null or trim(full_name) = '' or section is null or trim(section) = ''))
      on conflict (snapshot_id, student_id) do nothing
      returning id
    `
    if (inserted.length !== 1) {
      const [existing] = await sql`
        select e.id from leaderboard_exposures e
        join leaderboard_snapshots s on s.id = e.snapshot_id
        join course_enrollments en on en.course_id = s.course_id and en.student_id = e.student_id
        join courses c on c.id = s.course_id
        where e.snapshot_id = ${snapshotId} and e.student_id = ${student.id}
          and s.course_id = ${course.courseId} and s.experimental_arm = en.experimental_arm
          and c.leaderboard_approved_at is not null and c.leaderboard_approval_reference is not null
          and exists (select 1 from course_roster where course_id = c.id)
          and not exists (select 1 from course_roster where course_id = c.id
            and (full_name is null or trim(full_name) = '' or section is null or trim(section) = ''))
      `
      if (!existing) return Response.json({ ok: false, error: 'snapshot unavailable' }, { status: 403 })
    }
    return Response.json({ ok: true })
  } catch (error) {
    console.error('leaderboard: exposure acknowledgement failed', error)
    return serviceUnavailable()
  }
}
