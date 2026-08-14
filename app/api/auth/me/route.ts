import { NextResponse } from 'next/server'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent } from '@/lib/auth/current-student'
import { normalizeArm } from '@/lib/game/experimental-arm'

// GET /api/auth/me — the logged-in student's id, name, and experimental arm.
// Never the password hash. `arm` is read straight from course_enrollments
// (never trusted from the client) so a client page like
// app/game-setup/page.tsx can learn which lever it is assigned without ever
// being trusted to claim one itself.
export async function GET() {
  const current = await getCurrentStudent()
  if (!current) return NextResponse.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const sql = getSql()
  if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // The session cookie is valid (we have a student id) — anything past this point is a
  // *lookup* failure, not a sign-out. Callers must get a 500, never an uncaught error
  // that could be misread as "no session": the dashboard's logout control relies on
  // the 401/else distinction to know whether a session exists at all.
  //
  // ONE join of students + course_enrollments, not two sequential queries --
  // this used to be a bare name lookup here, wrapped, followed by a second,
  // UNGUARDED query inside getCurrentStudentArm() (lib/auth/current-student.ts):
  // a DB error on that second query threw uncaught instead of the guaranteed
  // JSON 500 the comment above (and this route's callers) depend on. `left
  // join` because a student with no course_enrollments row (unenrolled, or a
  // pre-enrollment account) must still get their name back with `arm: null`,
  // never a failed lookup for something that isn't actually missing.
  let rows: Array<{ name: string | null; experimental_arm: string | null }>
  try {
    rows = (await sql`
      select s.name, ce.experimental_arm
      from students s
      left join course_enrollments ce on ce.student_id = s.id
      where s.id = ${current.id}
      limit 1
    `) as Array<{ name: string | null; experimental_arm: string | null }>
  } catch (err) {
    console.error('auth/me: lookup failed', err)
    return NextResponse.json({ ok: false, error: 'lookup failed' }, { status: 500 })
  }

  if (!rows[0]) return NextResponse.json({ ok: false, error: 'not signed in' }, { status: 401 })
  // Same normalisation getCurrentStudentArm() applies -- an unrecognised or
  // legacy value ('none', or no enrollment row at all) reads as "not
  // assigned," never silently as a live arm.
  const arm = normalizeArm(rows[0].experimental_arm)
  return NextResponse.json({ ok: true, id: current.id, name: rows[0].name, arm })
}
