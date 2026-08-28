// Which of a student's courses they are currently looking at.
//
// PURE MODULE -- no next/headers, no node:crypto, no DB. Everything here is a
// string function, so it is testable without a request and safe to import from
// anywhere. The cookie is read in lib/auth/current-student.ts; the writing is
// done by app/api/courses/active/route.ts.
//
// WHY A COOKIE, AND WHY IT IS NOT SIGNED
//
// Every other identity-bearing cookie in this app is signed, because the server
// trusts what it says. This one is not signed, because the server trusts
// NOTHING it says: the value is only ever used as a lookup key against the
// signed-in student's own rows in course_enrollments, and a course that does
// not come back from that query is discarded and replaced by the fallback.
//
// So the worst a tampered cookie can do is name a course the student is not
// enrolled in, which resolves to zero rows and falls back to their real
// enrollment -- the same outcome as sending no cookie at all. Signing it would
// add a way for a STALE value to be trusted (a signed course id survives the
// enrollment being removed), which is strictly worse than validating every
// time.
//
// This is the same discipline as everywhere else in the project: the client may
// express a preference, and the server decides whether it is true.

/** Cookie name. Deliberately not the session cookie -- switching course must
 *  never re-issue or invalidate the session. */
export const ACTIVE_COURSE_COOKIE = 'active_course'

/** A year. The cookie is a UI preference, not a credential, and it is
 *  re-validated against the database on every single read, so a long life
 *  costs nothing and saves a student re-picking their course every day. */
export const ACTIVE_COURSE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365

/**
 * Normalise whatever arrived in the cookie into something safe to use as a
 * query parameter, or null.
 *
 * courses.id is a bigserial, so a valid value is digits and nothing else. This
 * refuses everything else -- including '8; drop table', '0x08', ' 8 ', a
 * 400-digit number, and the empty string -- before the value reaches SQL.
 *
 * That is defence in depth, not the defence: the query itself is parameterised
 * like every other query in this repo, and the value is additionally constrained
 * by `where student_id = <session id>`. This function exists so a malformed
 * cookie is discarded early and identically everywhere, rather than each caller
 * inventing its own idea of what a course id looks like.
 *
 * The length cap is what stops a hostile cookie forcing Postgres to parse a
 * huge numeric literal; bigint has 19 digits, so 19 is generous and finite.
 */
export function parseActiveCourseCookie(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string') return null
  if (raw.length === 0 || raw.length > 19) return null
  if (!/^[0-9]+$/.test(raw)) return null
  return raw
}

/**
 * The value to send to SQL for the "is this the requested course" comparison.
 *
 * Empty string rather than null on purpose. The ordering clause compares
 * `course_id::text = $2`; with NULL that expression is NULL rather than false,
 * which drags NULLS FIRST/LAST semantics into an ORDER BY that is already doing
 * two jobs. With '' it is plainly false for every row, so "no preference" and
 * "preference that matched nothing" take the identical code path -- the oldest
 * enrollment.
 */
export function activeCourseSqlParam(parsed: string | null): string {
  return parsed ?? ''
}
