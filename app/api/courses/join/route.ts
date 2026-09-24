import { NextResponse } from 'next/server'
import { NeonDbError } from '@neondatabase/serverless'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent } from '@/lib/auth/current-student'
import { drawTimerTieBit } from '@/lib/game/experimental-arm.server'
import { ACTIVE_COURSE_COOKIE, ACTIVE_COURSE_MAX_AGE_SECONDS } from '@/lib/auth/active-course'

// POST /api/courses/join -- enroll an ALREADY REGISTERED student in a second
// (third, ...) course.
//
// WHY THIS EXISTS
//
// A student at XLRI takes several electives. Until this route, the only way to
// get an enrollment was signup, which creates the student and the enrollment
// together -- so one account could only ever hold one course, forever. That is
// not a research constraint, it is just where the code stopped.
//
// HOW IT DIFFERS FROM SIGNUP, AND WHY THAT MAKES IT SMALLER
//
// Signup has to establish an identity: it takes a roll number from the request
// body, and the whole claim CTE exists to make sure the body cannot lie about
// it -- the student row is inserted FROM the claim so roll_number originates in
// the roster, never in the request.
//
// Here the identity already exists. The roll number is read from the signed-in
// student's OWN row (`students.roll_number`), so the request body contributes
// exactly one thing: a join code. There is no new identity surface at all, and
// nothing a caller can say about who they are.
//
// The roster claim still happens, and it is still the gate: a student may only
// join a course whose class list carries their roll number, unclaimed. Roll
// numbers are globally unique, so claiming a second course's row with the same
// roll is the SAME person by construction -- which is exactly the property that
// makes multi-course safe.

export async function POST(req: Request) {
  const student = await getCurrentStudent()
  if (!student) {
    return NextResponse.json({ ok: false, error: 'not signed in' }, { status: 401 })
  }

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }
  // JSON.parse('null') and JSON.parse('[]') both succeed, so the catch above
  // does not cover them; reading a property off null then throws an uncaught 500.
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const joinCode = typeof body.joinCode === 'string' ? body.joinCode.trim().toLowerCase() : ''
  if (!joinCode) {
    return NextResponse.json({ ok: false, error: 'Enter the join code for the course you want to add.' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

  const courseRes = await sql`select id, name from courses where lower(join_code) = ${joinCode}`
  if (courseRes.length === 0) {
    return NextResponse.json({ ok: false, error: 'Invalid join code.' }, { status: 400 })
  }
  const courseId = courseRes[0].id
  const courseName = courseRes[0].name

  // The student's own roll number, from their own row. This is the value the
  // claim below matches on -- it is never taken from the request.
  const meRes = await sql`select roll_number from students where id = ${student.id}`
  const rollNumber: string | null = meRes[0]?.roll_number ?? null
  if (!rollNumber) {
    // Nullable on purpose (db/025) so seeded and demo accounts can exist. Such
    // an account cannot claim a roster row, so it cannot join anything.
    return NextResponse.json(
      { ok: false, error: 'This account has no roll number on file, so it cannot join a course. Contact your instructor.' },
      { status: 403 }
    )
  }

  // Already in it? Answered before the claim so the message can say so, rather
  // than the claim matching zero rows and being reported as "not on the list".
  const already = await sql`
    select 1 from course_enrollments where student_id = ${student.id} and course_id = ${courseId}
  `
  if (already.length > 0) {
    return NextResponse.json(
      { ok: false, error: `You are already enrolled in ${courseName}.`, alreadyEnrolled: true, courseId: String(courseId) },
      { status: 409 }
    )
  }

  // Advisory only, exactly as in signup: this classifies "not on the roster"
  // against "someone already claimed it" so the two get different messages. It
  // is NOT the gate -- `claimed_by is null` inside the UPDATE below is, and a
  // concurrent claim can still race past this read and be caught there.
  const rosterRes = await sql`
    select claimed_by is not null as claimed,
      section is not null and trim(section) <> '' and full_name is not null and trim(full_name) <> '' as ready
    from course_roster
    where course_id = ${courseId} and roll_number = ${rollNumber}
  `
  if (rosterRes.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error: `Roll number ${rollNumber} isn't on the class list for ${courseName}. Ask that course's instructor to add you.`,
      },
      { status: 400 }
    )
  }
  if (rosterRes[0].claimed) {
    return NextResponse.json(
      {
        ok: false,
        error: `Roll number ${rollNumber} has already been claimed on ${courseName} by another account. Contact your instructor.`,
      },
      { status: 409 }
    )
  }
  if (!rosterRes[0].ready) {
    return NextResponse.json({ ok: false, error: `The class list needs a name and section for this roll number on ${courseName}. Ask the instructor to complete it.` }, { status: 409 })
  }

  // The DB balances the timer arms within this course's roster section. The
  // cryptographic bit resolves a tie; comparison_arm remains NULL for new rows.
  const tieBit = drawTimerTieBit()

  let rows
  try {
    // Same dependency-chain discipline as signup: the claim locks the roster
    // row, and the enrollment is inserted FROM the claim. No claim -> no
    // enrollment -> no arm recorded. `where claimed_by is null` is the lock; a
    // second concurrent request blocks, then matches zero rows.
    rows = await sql`
      with claim as (
        update course_roster set claimed_by = ${student.id}, claimed_at = now()
        where course_id = ${courseId}
          and roll_number = ${rollNumber}
          and claimed_by is null
          and section is not null and trim(section) <> ''
          and full_name is not null and trim(full_name) <> ''
        returning roll_number
      )
      insert into course_enrollments (student_id, course_id, experimental_arm, comparison_arm)
      select ${student.id}, ${courseId}, assign_timer_arm_for_roster(${courseId}, claim.roll_number, ${tieBit}), null
      from claim
      returning student_id
    `
  } catch (err) {
    if (err instanceof NeonDbError && err.code === '23505') {
      // course_enrollments' primary key is (student_id, course_id). Only
      // reachable if two joins raced past the `already` check above.
      return NextResponse.json(
        { ok: false, error: `You are already enrolled in ${courseName}.`, alreadyEnrolled: true, courseId: String(courseId) },
        { status: 409 }
      )
    }
    console.error('courses/join: enrollment failed', err)
    return NextResponse.json({ ok: false, error: 'Could not join that course.' }, { status: 500 })
  }

  if (rows.length === 0) {
    // The claim matched nothing: the advisory read above was raced. Report the
    // same thing that read would have said.
    return NextResponse.json(
      {
        ok: false,
        error: `Roll number ${rollNumber} has already been claimed on ${courseName}. Contact your instructor.`,
      },
      { status: 409 }
    )
  }

  // Switch them to the course they just joined -- the alternative is joining a
  // course and appearing to still be in the old one, which reads as a failure.
  // The cookie is only ever a preference; current-student.ts re-validates it
  // against course_enrollments on every read.
  const res = NextResponse.json({ ok: true, courseId: String(courseId), courseName })
  res.cookies.set(ACTIVE_COURSE_COOKIE, String(courseId), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: ACTIVE_COURSE_MAX_AGE_SECONDS,
  })
  return res
}
