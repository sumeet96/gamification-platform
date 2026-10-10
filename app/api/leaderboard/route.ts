import { Client } from 'pg'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { leaderboardBoundary } from '@/lib/leaderboard/boundary'
import { captureLeaderboardSnapshot } from '@/lib/leaderboard/snapshot'
import { serviceUnavailable } from '@/lib/http/service-unavailable'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export async function GET() {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) return course.reason === 'error' ? serviceUnavailable()
    : Response.json({ ok: false, error: 'no active course' }, { status: 403 })
  if (!process.env.DATABASE_URL) return serviceUnavailable()
  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000 })
  try {
    await client.connect()
    const boundaryAt = leaderboardBoundary(new Date())
    const snapshot = await captureLeaderboardSnapshot(client, { courseId: course.courseId, studentId: student.id, boundaryAt })
    if (!snapshot.enabled) {
      return Response.json({ ok: true, enabled: false, snapshotId: null, boundaryAt: null, arm: null, section: null, entries: [] })
    }
    return Response.json({ ok: true, enabled: true, snapshotId: snapshot.id,
      boundaryAt: boundaryAt.toISOString(), capturedAt: snapshot.capturedAt, arm: snapshot.arm, section: snapshot.section,
      entries: snapshot.standings.map(entry => ({ rank: entry.rank, firstName: entry.firstName,
        points: entry.points, isYou: entry.studentId === student.id })) })
  } catch (error) {
    console.error('leaderboard: failed to load immutable standing', error)
    return serviceUnavailable()
  } finally {
    await client.end().catch(error => console.error('leaderboard: connection teardown failed', error))
  }
}

/** UI acknowledgement after the approved panel has rendered. The snapshot
 * identity, course and section are rechecked against the signed-in student. */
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
      insert into leaderboard_exposures (snapshot_id, student_id, course_id, experimental_arm, section)
      select s.id, ${student.id}, s.course_id, s.experimental_arm, s.section
      from leaderboard_snapshots s
      join course_enrollments en on en.course_id = s.course_id and en.student_id = ${student.id}
      left join course_roster cr on cr.course_id = s.course_id and cr.claimed_by = ${student.id}
      join courses c on c.id = s.course_id
      where s.id = ${snapshotId} and s.course_id = ${course.courseId}
        and (s.section is null or s.section = cr.section)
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
        left join course_roster cr on cr.course_id = s.course_id and cr.claimed_by = e.student_id
        join courses c on c.id = s.course_id
        where e.snapshot_id = ${snapshotId} and e.student_id = ${student.id}
          and s.course_id = ${course.courseId}
          and (s.section is null or s.section = cr.section)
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
