// Server-only helper for Server Components and Route Handlers. Never import this
// (or anything under lib/auth/) into a 'use client' file — node:crypto and
// next/headers both break the client bundle.

import { cache } from 'react'
import { cookies } from 'next/headers'
import { readSession, SESSION_COOKIE } from './session'
import { ACTIVE_COURSE_COOKIE, activeCourseSqlParam, parseActiveCourseCookie } from './active-course'
import { getSql } from '@/lib/db/client'
import { normalizeArm, type ExperimentalArm } from '@/lib/game/experimental-arm'
import { normalizeComparisonArm, type ComparisonArm } from '@/lib/game/comparison-arm'

// MED 2 (adversarial review, 20 Aug 2026): all three exports below are
// wrapped in React's cache() -- Next.js's documented pattern for deduping a
// non-fetch (DB/SDK) data-access call within a single request/render cycle,
// same mechanism it uses to dedupe fetch() automatically (per-request only,
// thrown away at the end of the request, never shared across concurrent
// requests from different students). None of the five course-scoped routes
// currently call any one of these twice in the same request, but
// app/api/crossword/board/route.ts calls all three together, and the whole
// point of this wrap is that a future caller doing the same never re-pays a
// Neon round-trip (or even a re-verify of the session cookie) it already paid
// for earlier in the same request.
export const getCurrentStudent = cache(async (): Promise<{ id: string } | null> => {
  const jar = await cookies()
  const session = readSession(jar.get(SESSION_COOKIE)?.value)
  return session ? { id: session.id } : null
})

/** The signed-in student's ACTIVE enrollment: which course they are currently
 *  playing, and the experimental arm(s) drawn for that enrollment -- both
 *  Factor A (timer, experimental_arm) and Factor B (social comparison,
 *  comparison_arm; DECISIONS.md "The experimental design is a 2x2 factorial").
 *
 *  ONE QUERY, RETURNING ALL THREE, ON PURPOSE.
 *
 *  The course and Factor A arm used to be two independent lookups, each doing
 *  `order by enrolled_at asc limit 1`, and both carried a comment saying a
 *  student in two courses would be silently wrong. Now that a student CAN be in
 *  two courses and can switch between them, separate lookups are not merely
 *  imprecise, they are a correctness bug: the two queries could return a course
 *  from one enrollment and an arm from another, so a round would be served from
 *  one course's content and scored under a different course's time dose. The
 *  same argument applies to Factor B: it is a fact about the same enrollment
 *  row, not a fact about the student, so it is read off the SAME row as
 *  course_id and experimental_arm rather than a second query that could
 *  resolve to a different enrollment.
 *
 *  HOW THE ACTIVE COURSE IS CHOSEN
 *
 *  The `active_course` cookie expresses a preference; this query decides
 *  whether it is true. The ordering puts the requested course first IF the
 *  student is actually enrolled in it, and otherwise falls back to their oldest
 *  enrollment -- which is exactly the pre-multi-course behaviour, so a student
 *  with no cookie, a stale cookie, or a forged one is served precisely what
 *  they were served before this existed. The cookie is never used as anything
 *  but a sort key over rows already filtered by `student_id = <session id>`;
 *  see lib/auth/active-course.ts for why it is deliberately unsigned.
 *
 *  Returns null on no session, no DB, no enrollment, or a query error. Callers
 *  must fail closed on null and never fall back to an unscoped serve. */
const resolveActiveEnrollment = cache(
  async (): Promise<
    | { ok: true; courseId: string; arm: ExperimentalArm | null; comparisonArm: ComparisonArm | null }
    | { ok: false; reason: 'no-session' | 'no-enrollment' | 'error' }
  > => {
    const current = await getCurrentStudent()
    if (!current) return { ok: false, reason: 'no-session' }

    const sql = getSql()
    if (!sql) {
      console.error('resolveActiveEnrollment: no DB configured, refusing to resolve a course')
      return { ok: false, reason: 'error' }
    }

    const jar = await cookies()
    const requested = activeCourseSqlParam(parseActiveCourseCookie(jar.get(ACTIVE_COURSE_COOKIE)?.value))

    // P4 fix (1 Sep 2026, DECISIONS.md "events.lever is a three-value
    // vocabulary"): a transient Neon blip on this SELECT used to turn into
    // `{ok:false, reason:'error'}` on the FIRST failure, which every writing
    // caller downstream then had to treat as "we could not find out" -- a
    // real, permanent category. Most such blips self-heal inside a couple
    // hundred milliseconds, so retrying HERE, on the request path, means the
    // vast majority of them never produce an 'error' outcome at all: 2
    // retries (3 attempts total), short fixed backoff, bounded so this stays
    // cheap on a path that runs on every scored answer. Only after all
    // retries are exhausted does this fall through to the loud, non-silent
    // 'error' return below -- the ordering (requested-course-first, then
    // oldest-enrolled) and the return type are both unchanged.
    const RETRY_DELAYS_MS = [50, 150]
    let lastErr: unknown = null
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        const rows = (await sql`
          select course_id, experimental_arm, comparison_arm
            from course_enrollments
           where student_id = ${current.id}
           order by (course_id::text = ${requested}) desc, enrolled_at asc
           limit 1
        `) as Array<{ course_id: number | string; experimental_arm: string; comparison_arm: string | null }>

        if (rows.length === 0) {
          console.warn('resolveActiveEnrollment: student has no enrollment, refusing to resolve a course', {
            student_id: current.id,
          })
          return { ok: false, reason: 'no-enrollment' }
        }

        return {
          ok: true,
          courseId: String(rows[0].course_id),
          arm: normalizeArm(rows[0].experimental_arm),
          comparisonArm: normalizeComparisonArm(rows[0].comparison_arm),
        }
      } catch (err) {
        lastErr = err
        if (attempt < RETRY_DELAYS_MS.length) {
          console.warn(`resolveActiveEnrollment: enrollment lookup failed, retrying (attempt ${attempt + 1}/${RETRY_DELAYS_MS.length + 1})`, err)
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]))
        }
      }
    }
    // Loud, not silent -- a lookup failure must never be mistaken for
    // "resolved to nothing to filter on"; it has to read as an actual failure
    // that callers refuse on. Reached only once every retry above is spent.
    console.error('resolveActiveEnrollment: enrollment lookup failed after retries', lastErr)
    return { ok: false, reason: 'error' }
  }
)

/** The signed-in student's randomised experimental arm for the course they are
 *  currently playing -- read straight from course_enrollments.experimental_arm,
 *  never a cookie claim, never a request body.
 *
 *  The arm lives on the enrollment, not on `students` (there is no such column
 *  there), so a student in two courses has two independent draws and this
 *  returns the one belonging to their ACTIVE course. That is why it delegates
 *  to resolveActiveEnrollment rather than running its own query -- see there.
 *
 *  Assigned once per enrollment and never re-drawn; this is the only
 *  server-authoritative read path, so every caller that needs a student's arm
 *  goes through here instead of trusting anything the client claims. Returns
 *  null on no session, no DB, no enrollment row, a query error, or an
 *  unrecognised value -- callers must treat null as "not assigned", never
 *  silently default to a lever.
 *
 *  Returns rather than throws, because callers depend on that:
 *  app/api/crossword/board/route.ts awaits it inside a handler whose contract
 *  is that it "fails open to the base window, never blocks serving the board". */
export const getCurrentStudentArm = cache(async (): Promise<ExperimentalArm | null> => {
  const result = await resolveActiveEnrollment()
  return result.ok ? result.arm : null
})

/** Same resolution as getCurrentStudentArm above, but keeps a DB/lookup
 *  ERROR apart from the two legitimately-null cases (no session, no
 *  enrollment) instead of collapsing all three into `null`.
 *
 *  Bug this closes (P3, 1 Sep 2026): getCurrentStudentArm's collapsed null
 *  made a transient Neon error indistinguishable from "never assigned" to
 *  every caller. app/api/auth/me/route.ts turned that into a 200 { arm: null
 *  }, lib/game/use-experimental-arm.ts mapped it to the inert lever and
 *  marked the fetch resolved, and the Start button enabled -- so a
 *  time-tight student could play an UNTIMED round while course_enrollments
 *  still says time-tight and the events row is labelled accordingly. That
 *  is the exact collapse AGENTS.md already forbids for 'time-off' -> 'none'
 *  and 'comparison-hidden' -> NULL, applied to the DB-lookup-failed case:
 *  "we could not find out" must never collapse into "not assigned."
 *
 *  'no-session' and 'no-enrollment' are NOT failures here -- an unenrolled
 *  student genuinely has no arm, so both normalise to { ok: true, arm: null
 *  }, identical to what getCurrentStudentArm already returns for them. Only
 *  'error' is distinguished, as { ok: false, reason: 'error' }, so a caller
 *  can fail closed on it instead of guessing.
 *
 *  Does NOT replace getCurrentStudentArm: several callers (app/api/answer/
 *  route.ts among them) depend on its existing `ExperimentalArm | null`
 *  contract, and widening it everywhere is out of scope for this fix. This
 *  is a narrow, additive accessor for callers that need to act differently
 *  on a genuine lookup failure -- currently app/api/auth/me/route.ts. */
export const getCurrentStudentArmResult = cache(async (): Promise<
  { ok: true; arm: ExperimentalArm | null } | { ok: false; reason: 'error' }
> => {
  const result = await resolveActiveEnrollment()
  if (result.ok) return { ok: true, arm: result.arm }
  if (result.reason === 'error') return { ok: false, reason: 'error' }
  // 'no-session' | 'no-enrollment' -- both legitimately "no arm", not a failure.
  return { ok: true, arm: null }
})

/** The signed-in student's randomised comparison arm (Factor B, social
 *  comparison) for the course they are currently playing -- read straight
 *  from course_enrollments.comparison_arm, off the SAME row getCurrentStudentArm
 *  reads experimental_arm from, never a cookie claim, never a request body.
 *
 *  SERVER-ONLY ON PURPOSE, AND DELIBERATELY NOT SYMMETRIC WITH getCurrentStudentArm.
 *
 *  getCurrentStudentArm's value reaches app/api/auth/me/route.ts, which a
 *  client component (app/game-setup/page.tsx) fetches -- Factor A has to be
 *  client-visible because the timer UI needs it. This function has no such
 *  caller: app/dashboard/page.tsx (where Factor B's standings overlay is
 *  decided) is an async Server Component, so it can call this directly and
 *  never needs to round-trip the value through a client-fetchable endpoint.
 *  Keeping comparison_arm off /api/auth/me and every other client-reachable
 *  payload removes an entire class of "a control student opens devtools or
 *  curls the endpoint and learns they are a control" -- do not add it there
 *  to "match" Factor A; the asymmetry is the point.
 *
 *  Assigned once per enrollment and never re-drawn. Returns null on no
 *  session, no DB, no enrollment row, a query error, or an unrecognised
 *  value -- callers must treat null as "not assigned", never silently default
 *  to a visibility state. */
export const getCurrentStudentComparisonArm = cache(async (): Promise<ComparisonArm | null> => {
  const result = await resolveActiveEnrollment()
  return result.ok ? result.comparisonArm : null
})

/** The signed-in student's enrolled course id, resolved server-side from
 *  course_enrollments -- never a client-supplied param, and never derived
 *  from `sources.subject` (db/027's header documented and rejected that as
 *  a course key: upload-actions.ts's join_code sanitiser,
 *  `courseJoinCode.replace(/[^a-zA-Z0-9_-]/g, '')`, is lossy, so two
 *  distinct join codes -- e.g. "DT 2026" and "DT2026" -- can collapse onto
 *  the same subject string and silently mis-scope a serve). course_id is
 *  the real, non-lossy key.
 *
 *  Replaces the old getCurrentStudentSubject (retired 20 Aug 2026, along
 *  with its pure resolver lib/auth/student-subject.ts -- see AGENTS.md
 *  "delete the machinery a design change obsoletes"). That version's CTE
 *  had to LEFT JOIN sources and distinguish "no sources yet" from
 *  "ambiguous subject" because a subject had to be derived; course_id needs
 *  neither -- it comes straight off the enrollment row, so the query below
 *  is the single `course_enrollments` lookup with no join at all. An empty
 *  course (no sources, no boards) is no longer a case this function
 *  refuses on: it now simply returns that course_id, and every calling
 *  route already treats "zero rows for this course" as its normal
 *  fail-closed "nothing serveable" path.
 *
 *  `order by enrolled_at asc limit 1` mirrors getCurrentStudentArm's own
 *  comment on why: a student enrolled in two courses would otherwise get a
 *  non-deterministic course between calls.
 *
 *  Added for events.course_id (db/031-in-flight): a write path that fails
 *  closed on a resolution failure cannot afford this function's collapsed
 *  `null` -- it hides "genuinely unenrolled" behind the exact same value as
 *  "transient Neon fetch failed", and this project sees the latter
 *  regularly. The real logic now lives in resolveCurrentStudentCourseId
 *  below, which keeps the three failure causes apart; this function is a
 *  thin wrapper over it so the five existing course-scoped serving routes
 *  (db/030) keep their `string | null` contract unchanged. Returns null on
 *  no session, no DB, no enrollment row, or a query error -- callers must
 *  fail closed on that, never fall back to an unscoped serve. */
export const getCurrentStudentCourseId = cache(async (): Promise<string | null> => {
  const result = await resolveCurrentStudentCourseId()
  return result.ok ? result.courseId : null
})

/** Same resolution as getCurrentStudentCourseId above, but keeps the four
 *  reasons a course id can fail to resolve apart instead of collapsing them
 *  to `null`: no session, no DB configured, no enrollment row, or a query
 *  error. "No DB configured" is folded into 'error', not 'no-enrollment' --
 *  it is not evidence the student lacks an enrollment, it is evidence
 *  nothing was checked at all.
 *
 *  Built for events.course_id (db/031-in-flight), whose write path must
 *  fail closed: a transient Neon `fetch failed` and a genuinely unenrolled
 *  student have to produce different HTTP statuses (503 vs 403) rather than
 *  both silently dropping the event as getCurrentStudentCourseId's
 *  collapsed null would force. 'no-session' is likewise kept apart from
 *  the other two so a caller can return 401 instead of guessing.
 *
 *  Wrapped in cache() same as the other exports here, and safe to call
 *  alongside getCurrentStudentCourseId() in the same request: React's
 *  cache() memoizes by function identity within the request store, so the
 *  wrapper calling this function is just another cache hit against the
 *  same entry, not a second query. */
export const resolveCurrentStudentCourseId = cache(
  async (): Promise<{ ok: true; courseId: string } | { ok: false; reason: 'no-session' | 'no-enrollment' | 'error' }> => {
    const result = await resolveActiveEnrollment()
    return result.ok ? { ok: true, courseId: result.courseId } : result
  }
)

/** The signed-in student's full active enrollment: courseId, experimental arm,
 *  and comparison arm -- read in one single query from resolveActiveEnrollment.
 *  Prevents multiple sequential queries across route handlers. */
export const getCurrentStudentEnrollment = cache(
  async (): Promise<
    | { ok: true; courseId: string; arm: ExperimentalArm | null; comparisonArm: ComparisonArm | null }
    | { ok: false; reason: 'no-session' | 'no-enrollment' | 'error' }
  > => {
    return resolveActiveEnrollment()
  }
)

/** The active course id, resolved WITHOUT React's per-request cache.
 *
 *  Has two callers, both in app/api/crossword/submit/route.ts: the abandon
 *  path, and the interactive-complete path's pre-503 retry -- both need a
 *  genuine second attempt after a transient Neon failure. Every cached export
 *  above would hand that retry the SAME memoized rejection instantly, so it
 *  has to run its own query.
 *
 *  It lives here rather than being inlined at that call site -- which is what it
 *  used to be -- because the ordering below is what decides which of a student's
 *  courses is active. A copy of that ordering somewhere else is a copy that can
 *  drift, and the drift is silent and specific: the retry would resolve the
 *  student's OLDEST course while the rest of the request used their ACTIVE one,
 *  writing an event attributed to a course the student was not playing.
 *
 *  Returns null on no DB, no enrollment, or a query error. The caller
 *  distinguishes those itself; here they are all "could not resolve". */
export async function resolveActiveCourseIdUncached(studentId: string): Promise<string | null> {
  const sql = getSql()
  if (!sql) return null

  const jar = await cookies()
  const requested = activeCourseSqlParam(parseActiveCourseCookie(jar.get(ACTIVE_COURSE_COOKIE)?.value))

  try {
    const rows = (await sql`
      select course_id from course_enrollments
       where student_id = ${studentId}
       order by (course_id::text = ${requested}) desc, enrolled_at asc
       limit 1
    `) as Array<{ course_id: number | string }>
    return rows.length > 0 ? String(rows[0].course_id) : null
  } catch (err) {
    console.error('resolveActiveCourseIdUncached: lookup failed', err)
    return null
  }
}
