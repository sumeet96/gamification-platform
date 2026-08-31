import { NextResponse } from 'next/server'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArm } from '@/lib/auth/current-student'
import type { ExperimentalArm } from '@/lib/game/experimental-arm'

// GET /api/auth/me — the logged-in student's id, name, and experimental arm.
// Never the password hash. `arm` is read via getCurrentStudentArm() (never
// trusted from the client) so a client page like app/game-setup/page.tsx can
// learn which lever it is assigned without ever being trusted to claim one
// itself.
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
  // Name is a plain lookup on `students` here. The arm is NOT re-derived with
  // its own enrollment join any more -- this route used to LEFT JOIN
  // course_enrollments with no ordering at all, which silently returned an
  // ARBITRARY enrollment's arm for a student in more than one course
  // (multi-course support shipped this month). getCurrentStudentArm()
  // (lib/auth/current-student.ts) is the one place that ordering lives --
  // active/requested course first, then oldest -- via resolveActiveEnrollment,
  // and it is cache()-wrapped so calling it here costs nothing extra even
  // though app/dashboard/page.tsx may call it again in the same render. It is
  // already called from other route handlers (e.g. app/api/answer/route.ts),
  // so this works the same way here.
  //
  // IN PARALLEL, AND BOTH INSIDE THE TRY. The name lookup and the enrollment
  // lookup do not depend on each other, and this is a hot endpoint -- every
  // game page mount fetches it (lib/game/use-experimental-arm.ts), so under
  // classroom load an unnecessary sequential await is one extra Neon
  // round-trip per mount. Promise.all also keeps getCurrentStudentArm() inside
  // the guard: the previous single-join version was written that way
  // deliberately so that no lookup failure here could escape as an uncaught
  // error instead of the JSON 500 the comment above promises. Splitting the
  // queries must not quietly give that up.
  let rows: Array<{ name: string | null }>
  let arm: ExperimentalArm | null
  try {
    const [nameRows, resolvedArm] = await Promise.all([
      sql`select name from students where id = ${current.id} limit 1`,
      // Already applies normalizeArm, and already returns null for "no
      // enrollment row at all" -- the same observable shape the old left join
      // + normalizeArm(null) produced for an unenrolled student.
      getCurrentStudentArm(),
    ])
    rows = nameRows as Array<{ name: string | null }>
    arm = resolvedArm
  } catch (err) {
    console.error('auth/me: lookup failed', err)
    return NextResponse.json({ ok: false, error: 'lookup failed' }, { status: 500 })
  }

  if (!rows[0]) return NextResponse.json({ ok: false, error: 'not signed in' }, { status: 401 })
  return NextResponse.json({ ok: true, id: current.id, name: rows[0].name, arm })
}
