import { NextResponse } from 'next/server'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent } from '@/lib/auth/current-student'
import {
  ACTIVE_COURSE_COOKIE,
  ACTIVE_COURSE_MAX_AGE_SECONDS,
  parseActiveCourseCookie,
} from '@/lib/auth/active-course'

// POST /api/courses/active -- switch which of the student's courses they are
// playing.
//
// The cookie this sets is a preference, not a credential: every read of it in
// lib/auth/current-student.ts re-checks it against course_enrollments and
// discards it if the student is not enrolled. This route validates anyway,
// before writing, so that a switch to a course you are not in fails LOUDLY here
// (403) instead of silently resolving to a different course later. A user who
// gets a success response and then sees different content would have no way to
// tell what happened.
//
// Note there is deliberately no GET: which course is active is already part of
// what /api/auth/me reports, and a second read path would be a second thing to
// keep consistent.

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
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  // Same validator the cookie reader uses, so a value this route accepts is
  // exactly a value the reader will later accept -- if these two disagreed, a
  // switch could appear to succeed and then be silently discarded on the next
  // request.
  const courseId = parseActiveCourseCookie(
    typeof body.courseId === 'string' ? body.courseId : typeof body.courseId === 'number' ? String(body.courseId) : null
  )
  if (!courseId) {
    return NextResponse.json({ ok: false, error: 'bad course id' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // The authorisation check: the student's OWN enrollments, nothing else.
  const enrolled = await sql`
    select 1 from course_enrollments where student_id = ${student.id} and course_id = ${courseId}
  `
  if (enrolled.length === 0) {
    return NextResponse.json({ ok: false, error: 'You are not enrolled in that course.' }, { status: 403 })
  }

  const res = NextResponse.json({ ok: true, courseId })
  res.cookies.set(ACTIVE_COURSE_COOKIE, courseId, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: ACTIVE_COURSE_MAX_AGE_SECONDS,
  })
  return res
}
