import { NextResponse } from 'next/server'
import { NeonDbError } from '@neondatabase/serverless'
import { getSql } from '@/lib/db/client'
import { hashPassword } from '@/lib/auth/password'
import { generateStudentId, generateInstructorId, signSession, sessionCookieOptions, SESSION_COOKIE } from '@/lib/auth/session'
import { verifyInviteSecret } from '@/lib/auth/invite-secret'
import { assignExperimentalArm } from '@/lib/game/experimental-arm.server'
import { assignComparisonArm } from '@/lib/game/comparison-arm.server'
import { normaliseRollNumber, isPlausibleRollNumber } from '@/lib/identity/roll-number'
import { profileErrorMessage, validateDob, validateGender } from '@/lib/identity/student-profile'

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
    const rollNumberRaw = typeof body.rollNumber === 'string' ? body.rollNumber : ''

    if (!name || !EMAIL_RE.test(email) || password.length < 8 || !consent || !joinCode || !rollNumberRaw) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Provide a name, a valid email, a password of at least 8 characters, a valid course join code, a roll number, and confirm the research consent.',
        },
        { status: 400 }
      )
    }

    // Date of birth and gender are MANDATORY for students as of 29 Aug 2026, and
    // this is the enforcing check -- the form's matching validation is a courtesy
    // that tells the student which field is wrong, not the gate. Both run the
    // same validator (lib/identity/student-profile.ts) so they cannot drift.
    //
    // Checked here, before scrypt, for the same reason the roll number is: this
    // route is unauthenticated and hashing is expensive.
    //
    // dob is also the only field whose shape Postgres would otherwise enforce
    // for us, by throwing on an unparseable `date` -- a 500 where the student
    // deserves a 400 that names the field.
    const dobRaw = typeof body.dob === 'string' ? body.dob : ''
    const genderRaw = typeof body.gender === 'string' ? body.gender : ''

    const dobError = validateDob(dobRaw)
    if (dobError) {
      return NextResponse.json(
        { ok: false, field: 'dob', error: `Date of birth: ${profileErrorMessage(dobError)}` },
        { status: 400 }
      )
    }
    const genderError = validateGender(genderRaw)
    if (genderError) {
      return NextResponse.json(
        { ok: false, field: 'gender', error: `Gender: ${profileErrorMessage(genderError)}` },
        { status: 400 }
      )
    }

    // Reject a malformed roll number before anything else touches the database or
    // hashes the password -- scrypt is expensive and this path is unauthenticated.
    // Both the instructor's roster paste and this value pass through the SAME
    // normaliser (lib/identity/roll-number.ts); they must never diverge.
    const rollNumber = normaliseRollNumber(rollNumberRaw)
    if (!isPlausibleRollNumber(rollNumber)) {
      return NextResponse.json(
        { ok: false, error: 'Enter your roll number using letters and numbers only, e.g. G25111.' },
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
    const courseId = courseRes[0].id

    // Advisory only. This is a plain read, not part of the claim's authority --
    // it exists to avoid burning scrypt cost on a roll number that is obviously
    // not claimable, and (now that it distinguishes unrostered from
    // already-claimed) to answer with the right copy. It is NOT the gate:
    // `where claimed_by is null` in the claim CTE below is the actual lock, and
    // a concurrent claim can still race past this read and be caught there
    // instead -- the post-decision diagnostic block below still exists for
    // exactly that race.
    const rosterRes = await sql`
      select claimed_by is not null as claimed from course_roster
      where course_id = ${courseId} and roll_number = ${rollNumber}
    `
    if (rosterRes.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "That roll number isn't on the class list for this course. Check you've typed it exactly as it appears (e.g. G25111). If it's right, ask your instructor to add you.",
        },
        { status: 400 }
      )
    }
    if (rosterRes[0].claimed) {
      return NextResponse.json(
        {
          ok: false,
          error: `An account has already been created with roll number ${rollNumber} for this course. If that was you, sign in instead. If it wasn't, contact your instructor before creating another account.`,
        },
        { status: 409 }
      )
    }

    const id = generateStudentId()
    const passwordHash = await hashPassword(password)
    const phone = typeof body.phone === 'string' && body.phone ? body.phone : null
    // Validated above, so these are known-good rather than coerced-to-null. Kept
    // as separate consts because the insert reads them by name.
    const dob = dobRaw.trim()
    const gender = genderRaw.trim()
    const education = typeof body.education === 'string' && body.education ? body.education : null
    const learningGoals = typeof body.learningGoals === 'string' && body.learningGoals ? body.learningGoals : null

    // Server-authoritative randomisation: each student is drawn into exactly one
    // of the two live arms here, once, and it is written straight to their
    // enrollment row below -- never chosen by the student, never re-drawn. The
    // CHECK constraint accepting 'time-tight'/'time-generous' is a parallel
    // migration; this insert assumes it has landed.
    const experimentalArm = assignExperimentalArm()
    // Factor B of the 2x2 factorial (DECISIONS.md "The experimental design is
    // a 2x2 factorial"), drawn independently of experimentalArm above -- see
    // lib/game/comparison-arm.server.ts's header for why that independence is
    // what keeps the two factors orthogonal rather than confounded.
    const comparisonArm = assignComparisonArm()

    let rows
    try {
      // Three writes, strict dependency chain: the claim locks the roster row,
      // the student is inserted FROM the claim (roll_number comes from
      // `c.roll_number`, never from the request body -- the body appears only
      // in the claim's WHERE, same discipline as lever/time_limit), and the
      // enrollment is inserted FROM the new student. No claim -> no student ->
      // no enrollment -> no arm draw.
      rows = await sql`
        with claim as (
          update course_roster set claimed_by = ${id}, claimed_at = now()
          where course_id = ${courseId} and roll_number = ${rollNumber} and claimed_by is null
          returning roll_number
        ),
        new_student as (
          insert into students
            (id, email, password_hash, name, phone, gender, education, learning_goals, dob, roll_number, consented_at)
          select ${id}, ${email}, ${passwordHash}, ${name}, ${phone}, ${gender}, ${education}, ${learningGoals}, ${dob}, c.roll_number, now()
          from claim c
          returning id
        )
        insert into course_enrollments (student_id, course_id, experimental_arm, comparison_arm)
        select n.id, ${courseId}, ${experimentalArm}, ${comparisonArm}
        from new_student n
        returning student_id
      `
    } catch (err) {
      if (err instanceof NeonDbError && err.code === '23505') {
        // NeonDbError carries the unique INDEX name in .constraint. Never fall
        // through to the email message -- that would send a student to check an
        // address that is fine.
        if (err.constraint === 'students_email_lower_idx') {
          return NextResponse.json({ ok: false, error: 'An account with that email already exists.' }, { status: 409 })
        }
        if (err.constraint === 'students_roll_number_upper_idx') {
          return NextResponse.json(
            { ok: false, error: `An account already exists for roll number ${rollNumber}. Please sign in with that account.` },
            { status: 409 }
          )
        }
        if (err.constraint === 'course_roster_claimed_by_idx') {
          // Defensive, not exercised as a live case: the advisory precheck
          // above now classifies (a) vs (b) before we ever reach the claim,
          // so this can only fire in the sub-second race window between that
          // read and the UPDATE's own WHERE. Kept for that race, not as
          // evidence this branch is covered by anything that runs today.
          return NextResponse.json(
            {
              ok: false,
              error: `An account has already been created with roll number ${rollNumber} for this course. If that was you, sign in instead. If it wasn't, contact your instructor before creating another account.`,
            },
            { status: 409 }
          )
        }
        return NextResponse.json({ ok: false, error: 'signup failed' }, { status: 500 })
      }
      if (err instanceof NeonDbError && err.code === '23503' && err.constraint === 'course_roster_claimed_by_roll_fkey') {
        // Defensive, not currently exercised: a cross-course claim (a roll
        // number claimed against a roster row belonging to a different course)
        // is not reachable through this route today, and the response below is
        // byte-identical to the generic fallthrough. Kept so a future
        // second-course flow that hits this FK gets a named branch to trace
        // instead of the generic 500 -- not evidence this path is tested.
        return NextResponse.json({ ok: false, error: 'signup failed' }, { status: 500 })
      }
      return NextResponse.json({ ok: false, error: 'signup failed' }, { status: 500 })
    }

    // `returning student_id` is mandatory and must be consumed: a CTE whose
    // leading UPDATE matches zero rows SUCCEEDS -- it does not raise. Without
    // this guard a student gets a valid session cookie for a students row that
    // does not exist. Return the error BEFORE the cookie is set.
    if (rows.length !== 1) {
      // Diagnose AFTER the decision, not inside it -- this read has no
      // authority; the WHERE clauses above already made the call.
      const diag = await sql`
        select claimed_by is not null as claimed
        from course_roster
        where course_id = ${courseId} and roll_number = ${rollNumber}
      `
      if (diag.length > 0 && diag[0].claimed) {
        return NextResponse.json(
          {
            ok: false,
            error: `An account has already been created with roll number ${rollNumber} for this course. If that was you, sign in instead. If it wasn't, contact your instructor before creating another account.`,
          },
          { status: 409 }
        )
      }
      return NextResponse.json(
        {
          ok: false,
          error:
            "That roll number isn't on the class list for this course. Check you've typed it exactly as it appears (e.g. G25111). If it's right, ask your instructor to add you.",
        },
        { status: 400 }
      )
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
