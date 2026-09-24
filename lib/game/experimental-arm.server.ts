// SERVER-ONLY companion to lib/game/experimental-arm.ts. Holds the actual
// randomisation -- do NOT import this file from a 'use client' component, or
// from any module a client file imports transitively (node:crypto breaks the
// client bundle; see lib/auth/current-student.ts's header for the same rule
// applied to next/headers). Today its only importer is
// app/api/auth/signup/route.ts.

import { randomInt } from 'node:crypto'
import { LIVE_EXPERIMENTAL_ARMS, type ExperimentalArm } from './experimental-arm.ts'

/** One coin flip per student, at signup, written to that student's
 *  course_enrollments row and never re-drawn. This is a research
 *  randomisation, not a UI coin-flip, so it uses crypto.randomInt (a CSPRNG)
 *  rather than Math.random() -- exported as a pure, argument-free function so
 *  it is unit-testable without spinning up a route handler (route handlers
 *  pull in next/server and there is no resolver for that in this project's
 *  plain node:test setup; see tests/experimental-arm.test.ts). Draws from
 *  LIVE_EXPERIMENTAL_ARMS, NOT the broader EXPERIMENTAL_ARMS -- the latter
 *  also lists the retired 'time-generous' value, which must keep resolving
 *  for the 3 legacy rows that already carry it but must never be drawn
 *  again (DECISIONS.md "The experimental design is a 2x2 factorial"). */
export function assignExperimentalArm(): ExperimentalArm {
  return LIVE_EXPERIMENTAL_ARMS[randomInt(LIVE_EXPERIMENTAL_ARMS.length)]
}

/** Cryptographic tie breaker for the section-balanced database assignment.
 * The DB counts both arms under a course/section lock; randomness applies only
 * when their counts match. Never use this bit as the assigned arm itself. */
export function drawTimerTieBit(): 0 | 1 {
  return randomInt(2) as 0 | 1
}
