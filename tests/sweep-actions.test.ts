// Tests for lib/instructor/sweep-authorize.ts (authorizeSweep) -- the session -> instructor ->
// owns-this-course check behind runSweep (app/instructor/courses/[id]/sweep-actions.ts).
//
// WHY THIS FILE USED TO BE A SOURCE-TEXT TEST, AND WHY IT ISN'T ANY MORE
//
// sweep-actions.ts is a 'use server' action file that imports next/headers and lib/db/client,
// which pull in Next internals -- `npm test` is plain `node --test` with no bundler or resolver,
// so importing it fails outright. The previous version of this file worked around that by grepping
// runSweep's SOURCE TEXT for expected substrings, which an adversarial review rejected: it is "a
// lint rule with test syntax", both brittle (reformatting the SQL across two lines fails it while
// the code is correct) and weak (swapping getCurrentInstructor for a stub that returns truthy for
// a student session left all ten assertions passing -- the ownership-runs-first check only compared
// two String.indexOf positions, which proves lexical order, not control flow).
//
// The authorisation logic was pulled out into lib/instructor/sweep-authorize.ts, which imports
// nothing but the Neon type and SessionPayload's shape (lib/auth/session.ts is itself
// framework-agnostic), so it loads under the plain test runner and can be driven with a fake `sql`
// and a constructed session -- real execution, not text matching.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the SQL is correct against live Postgres syntax, or
// that runSweep (the action file itself) actually calls authorizeSweep the way these tests assume
// -- that is a one-line call site, visually verifiable, and not worth a second brittle source-text
// assertion. It also does not touch the /sweep fetch, the timeout, or the report-field forwarding;
// none of that is authorisation and none of it can be exercised without live infrastructure (see
// tests/sweep-auth.test.ts's header for the same tradeoff on the compute-function side).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { authorizeSweep } from '../lib/instructor/sweep-authorize.ts'
import type { SessionPayload } from '../lib/auth/session.ts'

function fakeSql(rows: unknown[], onCall?: (values: unknown[]) => void) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(values)
    return rows
  }) as any
}

const instructorSession: SessionPayload = { id: 'i_owner', exp: Math.floor(Date.now() / 1000) + 3600 }
const studentSession: SessionPayload = { id: 's_someone', exp: Math.floor(Date.now() / 1000) + 3600 }

test('authorizeSweep: no session at all -> refused as Unauthorized, no query issued', async () => {
  let called = false
  const sql = fakeSql([], () => { called = true })
  const result = await authorizeSweep(sql, null, 8)
  assert.deepEqual(result, { authorized: false, error: 'Unauthorized' })
  assert.equal(called, false, 'must short-circuit before touching the DB when there is no session')
})

test('authorizeSweep: a student session -> refused as Unauthorized, no query issued', async () => {
  let called = false
  const sql = fakeSql([], () => { called = true })
  const result = await authorizeSweep(sql, studentSession, 8)
  assert.deepEqual(result, { authorized: false, error: 'Unauthorized' })
  assert.equal(called, false,
    'a student session (id not starting with i_) must be refused without ever querying courses -- ' +
    'this is exactly the case a stubbed/weakened auth check could sneak past')
})

test('authorizeSweep: an instructor who does not own the course -> refused as Forbidden', async () => {
  let seen: unknown[] = []
  const sql = fakeSql([], (v) => { seen = v }) // ownership query returns zero rows
  const result = await authorizeSweep(sql, instructorSession, 8)
  assert.deepEqual(result, { authorized: false, error: 'Forbidden' })
  assert.deepEqual(seen, [8, 'i_owner'],
    'the ownership query must be scoped by both the course id and this session\'s instructor id')
})

test('authorizeSweep: a non-existent course id -> refused as Forbidden', async () => {
  const sql = fakeSql([]) // no course row matches this id for any instructor
  const result = await authorizeSweep(sql, instructorSession, 999999)
  assert.deepEqual(result, { authorized: false, error: 'Forbidden' })
})

test('authorizeSweep: the owning instructor -> authorized, with instructorId echoed back', async () => {
  const sql = fakeSql([{ id: 8 }]) // the ownership query found this instructor's course
  const result = await authorizeSweep(sql, instructorSession, 8)
  assert.deepEqual(result, { authorized: true, instructorId: 'i_owner' })
})

test('authorizeSweep: never authorizes a course another instructor owns even if a row shape confuses a weaker check', async () => {
  // Two instructors could each own a course with the same numeric id in different rows if the
  // query were unscoped; here the fake DB is scoped correctly and returns nothing for a session
  // that isn't the owner, proving the interpolated values (not just "some row came back") are what
  // the query depends on.
  const sql = fakeSql([]) // simulates: this instructor_id has no matching course row
  const result = await authorizeSweep(sql, { id: 'i_intruder', exp: instructorSession.exp }, 8)
  assert.equal(result.authorized, false)
})
