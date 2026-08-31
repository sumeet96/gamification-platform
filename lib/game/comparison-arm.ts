// Comparison arm assignment (Factor B of the 2x2 factorial, 31 Aug 2026,
// DECISIONS.md "The experimental design is a 2x2 factorial"). Each student
// is randomised to exactly one arm once, at signup, independently of Factor A
// (lib/game/experimental-arm.ts) -- and it is stored on their enrollment row
// -- course_enrollments.comparison_arm (db/040_add_comparison_arm.sql) --
// never on `students`, same reasoning as experimental_arm: the arm belongs to
// the (student, course) pair, not the student alone.
//
// CLIENT-SAFE MODULE. The random draw itself needs node:crypto and lives in
// comparison-arm.server.ts instead -- see that file's header, and
// experimental-arm.ts/experimental-arm.server.ts for the same split applied
// to Factor A. This file holds only the type and the pure arm -> visibility
// mapping, both safe to import from a 'use client' component.

export type ComparisonArm = 'comparison-shown' | 'comparison-hidden'

/** The two live arm values, in draw order. Exported so the server-only draw
 *  (comparison-arm.server.ts) and the CHECK constraint migration (db/040)
 *  stay visibly in sync with this list rather than each hardcoding it
 *  separately. Unlike Factor A, there is no retired third value here --
 *  both values have always been live, so a single const covers both "what
 *  the CHECK accepts" and "what the draw may produce". */
export const COMPARISON_ARMS: readonly ComparisonArm[] = ['comparison-shown', 'comparison-hidden']

/** Maps a student's assigned arm to whether their games should render the
 *  standings overlay. Written as an exhaustive switch (mirrors armToLever in
 *  experimental-arm.ts) so a third arm value is a compile error here instead
 *  of a silent pass-through. */
export function armToVisibility(arm: ComparisonArm): boolean {
  switch (arm) {
    case 'comparison-shown':
      return true
    case 'comparison-hidden':
      return false
    default: {
      const exhaustive: never = arm
      throw new Error(`armToVisibility: unhandled arm ${exhaustive}`)
    }
  }
}

/** Normalises a raw `course_enrollments.comparison_arm` column value to one
 *  of the two live arms, or null for anything else -- no enrollment row, a
 *  column that predates this package (every row does, per db/040's "no
 *  backfill"), or any other unrecognised string. 'comparison-hidden' MUST
 *  normalise to itself, never to null: null means "never assigned" and is
 *  excluded from analysis, while 'comparison-hidden' is a student drawn into
 *  the no-standings control condition and is half of what the Factor B main
 *  effect is computed from -- collapsing the two destroys the control group,
 *  the same trap db/039's header documents for Factor A's 'time-off'. The
 *  one comparison every DB read of this column must apply, so it lives here
 *  instead of being hand-copied. */
export function normalizeComparisonArm(raw: string | null | undefined): ComparisonArm | null {
  return raw === 'comparison-shown' || raw === 'comparison-hidden' ? raw : null
}

/** Safe fallback for a student with no LIVE arm -- an unresolved fetch, no
 *  enrollment row, or anything normalizeComparisonArm above rejects. Mirrors
 *  resolveArmLever/resolveArmTimeDose in experimental-arm.ts: null means "not
 *  assigned," and callers must never silently default that into a live
 *  condition. Returns false for null -- the same "unassigned is inert, never
 *  silently a live condition" contract Factor A uses -- so an unassigned
 *  student never sees the standings overlay meant for a drawn arm. */
export function resolveComparisonVisibility(arm: ComparisonArm | null): boolean {
  return arm ? armToVisibility(arm) : false
}
