// Static guard on the roster allowlist gate in app/api/auth/signup/route.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// This is the same situation as tests/signup-route-invite-gate.test.ts: the
// route imports next/server, and `npm test` is plain `node --test` with no
// bundler or resolver, so importing the handler fails outright. Adding a
// loader would mean adding test tooling, which AGENTS.md forbids. So this
// asserts on the route's source text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the claim CTE behaves correctly
// under concurrency (that is the A0 spike and the A5 rehearsal, not a unit
// test), cannot prove the diagnostic query classifies (a) vs (b) correctly at
// runtime, and would not catch a rewrite that keeps every string in this file
// but reorders statements at runtime in a way source order does not reveal.
// It catches exactly the things listed below: the roll number reaching
// `students` from anywhere other than the claim, the `returning` clause or the
// zero-rows guard being dropped, the guard being placed after the cookie is
// set, or a 23505 handler that stops branching on `err.constraint`. The real
// end-to-end check is a browser or curl against a running instance with a real
// roster row, which belongs in the pre-deploy rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ROUTE = 'app/api/auth/signup/route.ts'
const src = readFileSync(ROUTE, 'utf8')

test('the signup route normalises the roll number with the shared module', () => {
  assert.match(src, /from '@\/lib\/identity\/roll-number'/,
    `${ROUTE} must import normaliseRollNumber/isPlausibleRollNumber from lib/identity/roll-number ` +
    `-- the instructor paste and student signup must run through the SAME normaliser or the whole ` +
    `cohort gets rejected`)
  assert.match(src, /normaliseRollNumber\s*\(/, `${ROUTE} must call normaliseRollNumber`)
  assert.match(src, /isPlausibleRollNumber\s*\(/, `${ROUTE} must call isPlausibleRollNumber`)
})

test('the roster precheck is marked advisory only', () => {
  assert.match(src, /advisory/i,
    `${ROUTE} must comment the roster precheck as advisory only -- it exists to avoid burning scrypt ` +
    `cost, it is NOT the authority. The claim CTE's WHERE clause is the real lock.`)
})

test('roll_number reaches students from the claim, never from the request body', () => {
  assert.match(src, /from claim c/,
    `${ROUTE} must insert into students FROM the claim CTE`)
  assert.match(src, /c\.roll_number/,
    `${ROUTE} must select roll_number from the claim row (c.roll_number), not a parameter`)
  // The insert's own select list must not smuggle the raw ${rollNumber} param in
  // as a column value -- it may only appear in a WHERE clause upstream of the
  // claim. This is a narrow textual check: it looks for the claim CTE's WHERE
  // using the roll number, and separately that the students insert's select
  // list pulls from c.roll_number rather than the bound parameter.
  const claimMatch = src.match(/with claim as \(([\s\S]*?)\),\s*new_student/)
  assert.ok(claimMatch, `${ROUTE} must define a 'claim' CTE feeding into 'new_student'`)
  assert.match(claimMatch![1], /where[\s\S]*roll_number\s*=\s*\$\{rollNumber\}/,
    'the roll number parameter must appear only in the claim CTE\'s WHERE clause')

  // The above only proves the claim CTE's WHERE uses the parameter -- it says
  // nothing about the new_student CTE's own select list, which is the actual
  // smuggling risk (rewriting the insert as
  // "select ..., ${rollNumber}, now() from claim c" would keep every string
  // asserted above and still leak the raw body value in). Extract new_student
  // specifically and assert the parameter does NOT appear inside it.
  const newStudentMatch = src.match(/new_student as \(([\s\S]*?)\)\s*insert into course_enrollments/)
  assert.ok(newStudentMatch, `${ROUTE} must define a 'new_student' CTE feeding into the course_enrollments insert`)
  assert.doesNotMatch(newStudentMatch![1], /\$\{rollNumber\}/,
    `${ROUTE}'s new_student CTE must not reference the raw \${rollNumber} parameter -- roll_number must ` +
    `come from c.roll_number (the claimed roster row), never from the request`)
})

test('returning student_id is present and consumed by a rows.length guard before the cookie is set', () => {
  assert.match(src, /returning student_id/,
    `${ROUTE} must 'returning student_id' from the enrollment insert -- a CTE whose leading UPDATE ` +
    `matches zero rows succeeds without it, silently creating no account`)

  const returningIdx = src.indexOf('returning student_id')
  const guardIdx = src.indexOf('rows.length !== 1')
  const cookieIdx = src.indexOf('res.cookies.set(SESSION_COOKIE, signSession(id)')

  assert.ok(returningIdx !== -1 && guardIdx !== -1 && cookieIdx !== -1,
    'all three of returning student_id, the rows.length guard, and the cookie-setting call must be present')
  assert.ok(returningIdx < guardIdx,
    'the rows.length guard must come after the CTE that returns student_id')
  assert.ok(guardIdx < cookieIdx,
    `${ROUTE} must check rows.length !== 1 and return BEFORE the session cookie is set -- otherwise a ` +
    `zero-rows claim (double-claim or race) still hands out a valid cookie for a students row that ` +
    `does not exist`)
})

test('23505 branches on err.constraint and never falls through to the email message alone', () => {
  assert.match(src, /err\.constraint/,
    `${ROUTE} must branch the 23505 handler on err.constraint (NeonDbError carries the index name)`)
  assert.match(src, /students_email_lower_idx/, `${ROUTE} must check the email unique index by name`)
  assert.match(src, /students_roll_number_upper_idx/, `${ROUTE} must check the global roll-number unique index by name`)
  assert.match(src, /course_roster_claimed_by_idx/, `${ROUTE} must check the per-course claim unique index by name`)
})

test('the cross-course claim FK violation (23503) is handled generically, not left to crash', () => {
  assert.match(src, /23503/, `${ROUTE} must handle 23503 (foreign_key_violation)`)
  assert.match(src, /course_roster_claimed_by_roll_fkey/,
    `${ROUTE} must reference the composite FK by name in the 23503 branch`)
})

test('the malformed-roll rejection happens before hashPassword is called', () => {
  const malformedIdx = src.indexOf('isPlausibleRollNumber(rollNumber)')
  const hashIdx = src.indexOf('await hashPassword(password)')
  assert.ok(malformedIdx !== -1 && hashIdx !== -1,
    'both the isPlausibleRollNumber check and the hashPassword call must be present')
  assert.ok(malformedIdx < hashIdx,
    `${ROUTE} must reject a malformed roll number before calling hashPassword -- scrypt is expensive ` +
    `and this route is unauthenticated`)
})
