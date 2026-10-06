import { NextResponse } from 'next/server'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArmResult } from '@/lib/auth/current-student'
import type { ExperimentalArm } from '@/lib/game/experimental-arm'

function authMeResponse(body: Record<string, unknown>, status = 200) {
  const response = NextResponse.json(body, { status })
  // The active course and arm can change when the student joins or switches
  // courses. This endpoint is also called immediately after authentication,
  // so neither the browser nor an intermediary may reuse an earlier account's
  // identity/arm response.
  response.headers.set('Cache-Control', 'private, no-store, max-age=0')
  return response
}

// GET /api/auth/me — the logged-in student's id, name, and experimental arm.
// Never the password hash. `arm` is read via getCurrentStudentArmResult()
// (never trusted from the client) so a client page like app/game-setup/page.tsx
// can learn which lever it is assigned without ever being trusted to claim
// one itself.
export async function GET() {
  const current = await getCurrentStudent()
  if (!current) return authMeResponse({ ok: false, error: 'not signed in' }, 401)

  const sql = getSql()
  if (!sql) return authMeResponse({ ok: false, error: 'database not configured' }, 500)

  // The session cookie is valid (we have a student id) — anything past this point is a
  // *lookup* failure, not a sign-out. Callers must get a 500, never an uncaught error
  // that could be misread as "no session": the dashboard's logout control relies on
  // the 401/else distinction to know whether a session exists at all.
  //
  // Name is a plain lookup on `students` here. The arm is NOT re-derived with
  // its own enrollment join any more -- this route used to LEFT JOIN
  // course_enrollments with no ordering at all, which silently returned an
  // ARBITRARY enrollment's arm for a student in more than one course
  // (multi-course support shipped this month). getCurrentStudentArmResult()
  // (lib/auth/current-student.ts) delegates to resolveActiveEnrollment, the
  // one place that ordering lives -- active/requested course first, then
  // oldest -- and is cache()-wrapped so any other caller in the same request
  // that also resolves this student's active enrollment shares the same
  // cache entry rather than paying a second Neon round-trip. (Corrected 1
  // Sep 2026: this used to claim app/dashboard/page.tsx calls
  // getCurrentStudentArm() again in the same render -- it does not; that
  // page only calls getStats() and getMe(), and getMe() is this route.)
  //
  // IN PARALLEL, AND BOTH INSIDE THE TRY. The name lookup and the enrollment
  // lookup do not depend on each other, and this is a hot endpoint -- every
  // game page mount fetches it (lib/game/use-experimental-arm.ts), so under
  // classroom load an unnecessary sequential await is one extra Neon
  // round-trip per mount. Promise.all also keeps getCurrentStudentArmResult()
  // inside the guard: the previous single-join version was written that way
  // deliberately so that no lookup failure here could escape as an uncaught
  // error instead of the JSON 500 the comment above promises. Splitting the
  // queries must not quietly give that up.
  let rows: Array<{ name: string | null }>
  let arm: ExperimentalArm | null
  try {
    const [nameRows, armResult] = await Promise.all([
      sql`select name from students where id = ${current.id} limit 1`,
      // getCurrentStudentArmResult, NOT getCurrentStudentArm (P3, 1 Sep
      // 2026): the plain accessor collapses a genuine DB lookup error into
      // the SAME null it returns for "never assigned", which made this route
      // hand back 200 { arm: null } on a transient Neon error --
      // indistinguishable from a genuinely unassigned student to every
      // caller downstream (lib/game/use-experimental-arm.ts among them),
      // enabling Start under a guessed condition. See
      // getCurrentStudentArmResult's header in lib/auth/current-student.ts.
      getCurrentStudentArmResult(),
    ])
    if (!armResult.ok) {
      // A genuine lookup failure, not "no enrollment" -- must surface as the
      // same 500 this route already returns for any other lookup failure,
      // never as arm: null.
      console.error('auth/me: arm lookup failed')
      return authMeResponse({ ok: false, error: 'lookup failed' }, 500)
    }
    rows = nameRows as Array<{ name: string | null }>
    arm = armResult.arm
  } catch (err) {
    console.error('auth/me: lookup failed', err)
    return authMeResponse({ ok: false, error: 'lookup failed' }, 500)
  }

  if (!rows[0]) return authMeResponse({ ok: false, error: 'not signed in' }, 401)
  return authMeResponse({ ok: true, id: current.id, name: rows[0].name, arm })
}
