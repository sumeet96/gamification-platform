// P3 (1 Sep 2026): wires the already-built Factor B draw (comparison_arm,
// lib/game/comparison-arm.server.ts, db/040 already live) into the two
// enrollment sites -- app/api/auth/signup/route.ts and
// app/api/courses/join/route.ts -- and into the read path,
// lib/auth/current-student.ts. Mirrors the existing coverage for Factor A:
// tests/signup-route-roster-gate.test.ts, tests/courses-join-route.test.ts,
// and tests/active-course.test.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// Both routes import next/server and current-student.ts imports next/headers;
// `npm test` is plain `node --test` with no bundler or resolver, so importing
// any of them fails outright, and proving "a second course join draws
// independently of the first enrollment's value" end to end would need a live
// (or mocked) Neon connection this project's test setup does not provide.
// Adding either would mean adding test tooling, which AGENTS.md forbids. So,
// in the same style as the files above, this asserts on source text: that
// each site calls assignComparisonArm() as a fresh, independent draw (never
// copies a value from elsewhere), that the write reaches the SAME insert
// statement as experimental_arm (no second round-trip), and that the read
// path pulls comparison_arm off the same row as course_id/experimental_arm.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the distribution of draws
// across many real signups, cannot prove a live two-enrollment student
// actually gets two different comparison_arm values back over HTTP, and
// would not catch a rewrite that keeps every string here but reorders
// statements at runtime in a way source order does not reveal. The real
// end-to-end check is a browser or curl against a running instance with such
// a student seeded, which belongs in the pre-deploy rehearsal, not here.
// assignComparisonArm's own randomness (that it produces both live arms over
// many draws) is covered by tests/comparison-arm.test.ts, not repeated here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SIGNUP_ROUTE = 'app/api/auth/signup/route.ts'
const JOIN_ROUTE = 'app/api/courses/join/route.ts'
const RESOLVER = 'lib/auth/current-student.ts'
const signupSrc = readFileSync(SIGNUP_ROUTE, 'utf8')
const joinSrc = readFileSync(JOIN_ROUTE, 'utf8')
const resolverSrc = readFileSync(RESOLVER, 'utf8')

test('signup draws comparison_arm server-side and writes it in the SAME insert as experimental_arm', () => {
  assert.match(
    signupSrc,
    /import \{ assignComparisonArm \} from '@\/lib\/game\/comparison-arm\.server'/,
    `${SIGNUP_ROUTE} must import assignComparisonArm`
  )
  assert.match(
    signupSrc,
    /const comparisonArm = assignComparisonArm\(\)/,
    `${SIGNUP_ROUTE} must draw comparisonArm server-side, never accept one from the client`
  )
  // Extends the EXISTING three-CTE insert -- no second insert, no second
  // round-trip. The claim->student->enrollment dependency chain closes the
  // plus-addressing hole and must not be restructured for this change.
  assert.match(
    signupSrc,
    /insert into course_enrollments \(student_id, course_id, experimental_arm, comparison_arm\)\s*\n\s*select n\.id, \$\{courseId\}, \$\{experimentalArm\}, \$\{comparisonArm\}\s*\n\s*from new_student n/,
    `${SIGNUP_ROUTE} must write comparison_arm in the same insert/select as experimental_arm, from new_student`
  )
  // Only one insert into course_enrollments in the whole file.
  const inserts = signupSrc.match(/insert into course_enrollments/g) ?? []
  assert.equal(inserts.length, 1, `${SIGNUP_ROUTE} must have exactly one insert into course_enrollments`)
})

test('join draws comparison_arm server-side and writes it in the SAME insert as experimental_arm', () => {
  assert.match(
    joinSrc,
    /import \{ assignComparisonArm \} from '@\/lib\/game\/comparison-arm\.server'/,
    `${JOIN_ROUTE} must import assignComparisonArm`
  )
  assert.match(
    joinSrc,
    /const comparisonArm = assignComparisonArm\(\)/,
    `${JOIN_ROUTE} must draw comparisonArm server-side, never accept one from the client -- this is the ` +
      `site that gets missed: assignExperimentalArm was already called here, but comparison_arm was never ` +
      `written, so every join-created enrollment would have been permanently unassigned`
  )
  assert.match(
    joinSrc,
    /insert into course_enrollments \(student_id, course_id, experimental_arm, comparison_arm\)\s*\n\s*select \$\{student\.id\}, \$\{courseId\}, \$\{experimentalArm\}, \$\{comparisonArm\}\s*\n\s*from claim/,
    `${JOIN_ROUTE} must write comparison_arm in the same insert/select as experimental_arm, from claim`
  )
  const inserts = joinSrc.match(/insert into course_enrollments/g) ?? []
  assert.equal(inserts.length, 1, `${JOIN_ROUTE} must have exactly one insert into course_enrollments`)
})

test('both enrollment sites draw a FRESH comparisonArm -- never copy a value from another enrollment or from the request body', () => {
  for (const [route, src] of [
    [SIGNUP_ROUTE, signupSrc],
    [JOIN_ROUTE, joinSrc],
  ] as const) {
    assert.doesNotMatch(
      src,
      /body\.comparisonArm|body\.comparison_arm/,
      `${route} must never read comparison_arm from the request body`
    )
    // Exactly one call to assignComparisonArm() -- a copied/reused value would
    // show up as the variable being assigned from something other than a
    // fresh call, which the insert-match test above already pins for the
    // write side; this pins the draw call count itself.
    const calls = src.match(/assignComparisonArm\(\)/g) ?? []
    assert.equal(calls.length, 1, `${route} must call assignComparisonArm() exactly once, for a fresh independent draw`)
  }
})

test('resolveActiveEnrollment reads comparison_arm off the SAME row as course_id and experimental_arm', () => {
  assert.match(
    resolverSrc,
    /select course_id, experimental_arm, comparison_arm\s*\n\s*from course_enrollments\s*\n\s*where student_id = \$\{current\.id\}\s*\n\s*order by \(course_id::text = \$\{requested\}\) desc, enrolled_at asc/,
    `${RESOLVER} must select comparison_arm alongside course_id and experimental_arm in the same query, ` +
      `subject to the same active-course-first ordering -- a separate query could resolve to a different ` +
      `enrollment than the one course_id/experimental_arm came from`
  )
  assert.match(
    resolverSrc,
    /comparisonArm: normalizeComparisonArm\(rows\[0\]\.comparison_arm\)/,
    `${RESOLVER} must normalise comparison_arm with normalizeComparisonArm, mirroring normalizeArm for experimental_arm`
  )
})

test('getCurrentStudentComparisonArm exists, is cache()-wrapped, and delegates to resolveActiveEnrollment', () => {
  assert.match(
    resolverSrc,
    /export const getCurrentStudentComparisonArm = cache\(async \(\): Promise<ComparisonArm \| null> => \{\s*\n\s*const result = await resolveActiveEnrollment\(\)\s*\n\s*return result\.ok \? result\.comparisonArm : null\s*\n\s*\}\)/,
    `${RESOLVER} must export getCurrentStudentComparisonArm, cache()-wrapped like getCurrentStudentArm, ` +
      `delegating to resolveActiveEnrollment rather than running its own query`
  )
})

test('comparison_arm never reaches /api/auth/me or any other client-reachable payload', () => {
  const meSrc = readFileSync('app/api/auth/me/route.ts', 'utf8')
  assert.doesNotMatch(
    meSrc,
    /comparison_arm|comparisonArm|ComparisonArm|getCurrentStudentComparisonArm/,
    'app/api/auth/me/route.ts must never expose comparison_arm -- Factor B must stay server-only so a ' +
      'control student cannot learn their condition by curling the endpoint or opening devtools'
  )
  // The read path must document WHY, so a future "fix the asymmetry" pass has
  // something to read before adding it there.
  assert.match(
    resolverSrc,
    /server-only|SERVER-ONLY/i,
    `${RESOLVER} must comment that getCurrentStudentComparisonArm is deliberately server-only`
  )
})
