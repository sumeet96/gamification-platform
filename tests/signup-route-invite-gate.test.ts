// Static guard on the instructor invite gate in app/api/auth/signup/route.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// An adversarial review made a fair point about tests/invite-secret.test.ts: it
// exercises the pure comparison, so restoring the old inline timingSafeEqual block
// in the route while leaving lib/auth/invite-secret.ts untouched reopens the hole
// with every one of those assertions still green.
//
// Executing the route handler here is not available: it imports next/server, and
// `npm test` is plain `node --test` with no bundler or resolver, so the import
// fails outright. Adding a loader would mean adding test tooling, which AGENTS.md
// forbids. So this asserts on the route's source text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the gate returns 403, cannot prove
// ordering against getSql()/hashPassword at runtime, and would not catch a rewrite
// that still calls verifyInviteSecret but ignores the result. It catches exactly
// one thing: the gate being reverted to an inline comparison, or the call being
// dropped. The real end-to-end check is a browser or curl against a running
// instance with PROFESSOR_INVITE_SECRET unset, which belongs in the pre-deploy
// rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ROUTE = 'app/api/auth/signup/route.ts'
const src = readFileSync(ROUTE, 'utf8')

test('the signup route delegates the invite check to verifyInviteSecret', () => {
  assert.match(src, /verifyInviteSecret\s*\(/,
    `${ROUTE} must call verifyInviteSecret`)
  assert.match(src, /from '@\/lib\/auth\/invite-secret'/,
    `${ROUTE} must import verifyInviteSecret from lib/auth/invite-secret`)
})

test('the signup route does not compare the invite secret inline', () => {
  assert.doesNotMatch(src, /timingSafeEqual/,
    `${ROUTE} must not compare secrets inline -- that is the pattern that failed ` +
    `open when PROFESSOR_INVITE_SECRET was unset. Use verifyInviteSecret.`)
})

test('the invite gate is negated, so a false result rejects', () => {
  assert.match(src, /if\s*\(\s*!\s*verifyInviteSecret\s*\(/,
    `${ROUTE} must reject when verifyInviteSecret returns false`)
})

test('both auth routes guard against a non-object JSON body', () => {
  for (const route of [ROUTE, 'app/api/auth/login/route.ts']) {
    const text = readFileSync(route, 'utf8')
    assert.match(text, /body === null/,
      `${route} must reject a literal null body -- JSON.parse('null') succeeds, ` +
      `so the try/catch does not cover it and property access throws a 500`)
  }
})

test('the login route looks up instructors as well as students', () => {
  const login = readFileSync('app/api/auth/login/route.ts', 'utf8')
  assert.match(login, /from\s+instructors/,
    'login must query the instructors table -- querying only students locked ' +
    'every instructor out permanently after their first logout')
  assert.match(login, /from\s+students/, 'login must still query the students table')
})
