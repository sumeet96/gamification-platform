// Pure decision: given resolveCurrentStudentCourseId's result shape (lib/auth/current-student.ts),
// decide whether a caller should report infrastructure (503) or a genuine "nothing to serve"
// content outcome (409). Extracted out of app/api/questions/route.ts so this exact branch is
// covered by tests that actually EXECUTE it -- a second review (7 Sep 2026) found the route was
// still calling the collapsed getCurrentStudentCourseId(), which folds a resolution failure into
// the same null a genuinely unenrolled student produces, on the very call this fix exists to
// classify correctly. A source-scanning test on route.ts's text (regexing a window of characters
// after a log literal) did not catch that, because it never runs the branch -- it can only notice
// a literal string reverting, not a wrong call being made. This module exists so the decision
// itself is exercised by execution, not by pattern-matching the file that calls it.
//
// Node's native TS test runner doesn't resolve the "@/*" tsconfig alias (see
// lib/games/item-select.ts's header comment), so this stays a plain relative import with no
// aliases inside it.

export type CourseResolution =
  | { ok: true; courseId: string }
  | { ok: false; reason: 'no-session' | 'no-enrollment' | 'error' }

export type CourseResolutionOutcome =
  | { status: 'ok'; courseId: string }
  /** reason === 'error': resolveCurrentStudentCourseId could not even determine whether the
   *  student has a course (no DB configured, or the enrollment lookup itself threw). That is
   *  infrastructure, never evidence the student lacks content to serve. */
  | { status: 'infra' }
  /** 'no-session' or 'no-enrollment': the lookup ran to completion and there is genuinely no
   *  course to serve from. */
  | { status: 'no-course' }

export function classifyCourseResolution(result: CourseResolution): CourseResolutionOutcome {
  if (result.ok) return { status: 'ok', courseId: result.courseId }
  if (result.reason === 'error') return { status: 'infra' }
  return { status: 'no-course' }
}
