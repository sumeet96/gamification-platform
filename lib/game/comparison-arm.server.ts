// SERVER-ONLY companion to lib/game/comparison-arm.ts. Holds the actual
// randomisation -- do NOT import this file from a 'use client' component, or
// from any module a client file imports transitively (node:crypto breaks the
// client bundle; see lib/auth/current-student.ts's header for the same rule
// applied to next/headers, and experimental-arm.server.ts for the same split
// applied to Factor A).

import { randomInt } from 'node:crypto'
import { COMPARISON_ARMS, type ComparisonArm } from './comparison-arm.ts'

/** One coin flip per student, at signup, written to that student's
 *  course_enrollments row and never re-drawn -- independent of Factor A's
 *  draw (assignExperimentalArm, experimental-arm.server.ts), which is what
 *  makes the two factors orthogonal rather than confounded (DECISIONS.md
 *  "The experimental design is a 2x2 factorial"). This is a research
 *  randomisation, not a UI coin-flip, so it uses crypto.randomInt (a CSPRNG)
 *  rather than Math.random() -- exported as a pure, argument-free function so
 *  it is unit-testable without spinning up a route handler (route handlers
 *  pull in next/server and there is no resolver for that in this project's
 *  plain node:test setup; see tests/comparison-arm.test.ts). */
export function assignComparisonArm(): ComparisonArm {
  return COMPARISON_ARMS[randomInt(COMPARISON_ARMS.length)]
}
