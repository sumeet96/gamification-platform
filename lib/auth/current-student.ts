// Server-only helper for Server Components and Route Handlers. Never import this
// (or anything under lib/auth/) into a 'use client' file — node:crypto and
// next/headers both break the client bundle.

import { cache } from 'react'
import { cookies } from 'next/headers'
import { readSession, SESSION_COOKIE } from './session'
import { getSql } from '@/lib/db/client'
import { normalizeArm, type ExperimentalArm } from '@/lib/game/experimental-arm'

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

/** The signed-in student's randomised experimental arm, read straight from
 *  course_enrollments.experimental_arm (db/022_add_instructors_and_courses.sql)
 *  -- never a cookie claim, never a request body. The arm lives on the
 *  enrollment row, not on `students` (there is no such column there; the
 *  table maps a student to a course AND their assigned lever together), so
 *  this joins through student id the same way app/dashboard/page.tsx's course
 *  lookup does.
 *
 *  `order by enrolled_at asc` is load-bearing, not cosmetic: `limit 1` with no
 *  ordering returns an arbitrary row, so a student enrolled in two courses
 *  would get a NON-DETERMINISTIC arm between calls -- fine today with one
 *  course per student, silently wrong the moment that stops being true, and
 *  the kind of thing that corrupts a dataset without ever failing.
 *
 *  Assigned once at signup (lib/game/experimental-arm.server.ts) and never
 *  re-drawn; this is the only server-authoritative read path for it, so every
 *  caller that needs a student's arm goes through here instead of trusting
 *  anything the client claims. Returns null on no session, no DB, no
 *  enrollment row, a query error, or an unrecognised value -- callers must
 *  treat null as "not assigned", never silently default to a lever.
 *
 *  The query is wrapped because callers depend on this returning rather than
 *  throwing: app/api/crossword/board/route.ts awaits it inside a handler whose
 *  own contract is that it "fails open to the base window, never blocks
 *  serving the board". An unguarded throw here would break that promise and
 *  take the whole board fetch down on a transient Neon error. */
export const getCurrentStudentArm = cache(async (): Promise<ExperimentalArm | null> => {
  const current = await getCurrentStudent()
  if (!current) return null

  const sql = getSql()
  if (!sql) return null

  try {
    const rows = (await sql`
      select experimental_arm from course_enrollments
      where student_id = ${current.id}
      order by enrolled_at asc
      limit 1
    `) as Array<{ experimental_arm: string }>

    return normalizeArm(rows[0]?.experimental_arm)
  } catch (err) {
    // Loud, not silent: a lookup failure means this round is logged as
    // unassigned, which is a data-quality event an analyst needs to know about.
    console.error('getCurrentStudentArm: enrollment lookup failed, treating as unassigned', err)
    return null
  }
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
    const current = await getCurrentStudent()
    if (!current) return { ok: false, reason: 'no-session' }

    const sql = getSql()
    if (!sql) {
      console.error('resolveCurrentStudentCourseId: no DB configured, refusing to resolve a course')
      return { ok: false, reason: 'error' }
    }

    try {
      const rows = (await sql`
        select course_id from course_enrollments
        where student_id = ${current.id}
        order by enrolled_at asc
        limit 1
      `) as Array<{ course_id: number | string }>

      if (rows.length === 0) {
        console.warn('resolveCurrentStudentCourseId: student has no enrollment, refusing to resolve a course', {
          student_id: current.id,
        })
        return { ok: false, reason: 'no-enrollment' }
      }

      return { ok: true, courseId: String(rows[0].course_id) }
    } catch (err) {
      // Loud, not silent -- same reasoning as getCurrentStudentArm's catch: a
      // lookup failure here must never be mistaken for "resolved to nothing to
      // filter on", it has to read as an actual failure a caller refuses on.
      console.error('resolveCurrentStudentCourseId: enrollment lookup failed, refusing to resolve a course', err)
      return { ok: false, reason: 'error' }
    }
  }
)
