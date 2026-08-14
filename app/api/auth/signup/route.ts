import { NextResponse } from 'next/server'
import { NeonDbError } from '@neondatabase/serverless'
import { getSql } from '@/lib/db/client'
import { hashPassword } from '@/lib/auth/password'
import { generateStudentId, generateInstructorId, signSession, sessionCookieOptions, SESSION_COOKIE } from '@/lib/auth/session'
import { verifyInviteSecret } from '@/lib/auth/invite-secret'
import { assignExperimentalArm } from '@/lib/game/experimental-arm.server'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// POST /api/auth/signup — creates a student or instructor row, hashes the password, and signs them in.
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }
  // JSON.parse('null') and JSON.parse('[]') both succeed, so the catch above does
  // not cover them; reading a property off null then throws an uncaught 500.
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const role = typeof body.role === 'string' && body.role === 'instructor' ? 'instructor' : 'student'
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const email = (typeof body.email === 'string' ? body.email.trim() : '').toLowerCase()
  const password = typeof body.password === 'string' ? body.password : ''

  if (role === 'student') {
    const consent = body.consent === true
    const joinCode = typeof body.joinCode === 'string' ? body.joinCode.trim().toLowerCase() : ''
    
    if (!name || !EMAIL_RE.test(email) || password.length < 8 || !consent || !joinCode) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Provide a name, a valid email, a password of at least 8 characters, a valid course join code, and confirm the research consent.',
        },
        { status: 400 }
      )
    }

    const sql = getSql()
    if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

    // Pre-verify join code to prevent password-hashing DoS attack
    const courseRes = await sql`select id from courses where lower(join_code) = ${joinCode}`
    if (courseRes.length === 0) {
      return NextResponse.json({ ok: false, error: 'Invalid join code.' }, { status: 400 })
    }

    const id = generateStudentId()
    const passwordHash = await hashPassword(password)
    const phone = typeof body.phone === 'string' && body.phone ? body.phone : null
    const dob = typeof body.dob === 'string' && body.dob ? body.dob : null
    const gender = typeof body.gender === 'string' && body.gender ? body.gender : null
    const education = typeof body.education === 'string' && body.education ? body.education : null
    const learningGoals = typeof body.learningGoals === 'string' && body.learningGoals ? body.learningGoals : null

    // Server-authoritative randomisation: each student is drawn into exactly one
    // of the two live arms here, once, and it is written straight to their
    // enrollment row below -- never chosen by the student, never re-drawn. The
    // CHECK constraint accepting 'time-tight'/'time-generous' is a parallel
    // migration; this insert assumes it has landed.
    const experimentalArm = assignExperimentalArm()

    try {
      // Use CTE to atomically insert student and enrollment.
      await sql`
        with new_student as (
          insert into students
            (id, email, password_hash, name, phone, gender, education, learning_goals, dob, consented_at)
          values
            (${id}, ${email}, ${passwordHash}, ${name}, ${phone}, ${gender}, ${education}, ${learningGoals}, ${dob}, now())
          returning id
        )
        insert into course_enrollments (student_id, course_id, experimental_arm)
        select n.id, ${courseRes[0].id}, ${experimentalArm}
        from new_student n
      `
    } catch (err) {
      if (err instanceof NeonDbError && err.code === '23505') {
        return NextResponse.json({ ok: false, error: 'An account with that email already exists.' }, { status: 409 })
      }
      return NextResponse.json({ ok: false, error: 'signup failed' }, { status: 500 })
    }

    const res = NextResponse.json({ ok: true, id })
    res.cookies.set(SESSION_COOKIE, signSession(id), sessionCookieOptions())
    return res

  } else {
    // Instructor signup
    const inviteSecret = typeof body.inviteSecret === 'string' ? body.inviteSecret : ''
    const expectedSecret = process.env.PROFESSOR_INVITE_SECRET || ''

    if (!verifyInviteSecret(inviteSecret, expectedSecret)) {
      return NextResponse.json({ ok: false, error: 'Invalid or missing professor invite secret.' }, { status: 403 })
    }
    
    if (!name || !EMAIL_RE.test(email) || password.length < 8) {
      return NextResponse.json(
        { ok: false, error: 'Provide a name, a valid email, and a password of at least 8 characters.' },
        { status: 400 }
      )
    }

    const sql = getSql()
    if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

    const id = generateInstructorId()
    const passwordHash = await hashPassword(password)

    try {
      await sql`
        insert into instructors (id, email, password_hash, name)
        values (${id}, ${email}, ${passwordHash}, ${name})
      `
    } catch (err) {
      if (err instanceof NeonDbError && err.code === '23505') {
        return NextResponse.json({ ok: false, error: 'An account with that email already exists.' }, { status: 409 })
      }
      return NextResponse.json({ ok: false, error: 'signup failed' }, { status: 500 })
    }

    const res = NextResponse.json({ ok: true, id })
    res.cookies.set(SESSION_COOKIE, signSession(id), sessionCookieOptions())
    return res
  }
}
