// Deployment hardening: the instructor invite gate must fail closed.
//
// Found while preparing the first deployment. The signup route compared the
// submitted secret against `process.env.PROFESSOR_INVITE_SECRET || ''` with
// timingSafeEqual, which returns true for two zero-length buffers. An
// environment that had never set the variable -- the default state of a fresh
// Vercel project, and the state the .env template steered you into, since it
// did not mention the variable at all -- therefore accepted an empty secret and
// handed out the instructor role to anyone who asked.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyInviteSecret } from '../lib/auth/invite-secret.ts'

test('unset server secret rejects an empty submission (the production hole)', () => {
  assert.equal(verifyInviteSecret('', ''), false)
})

test('unset server secret rejects any submission at all', () => {
  assert.equal(verifyInviteSecret('anything', ''), false)
  assert.equal(verifyInviteSecret('0', ''), false)
})

test('configured server secret rejects an empty submission', () => {
  assert.equal(verifyInviteSecret('', 'the-real-secret'), false)
})

test('the correct secret is accepted', () => {
  assert.equal(verifyInviteSecret('the-real-secret', 'the-real-secret'), true)
})

test('a wrong secret of the same length is rejected', () => {
  assert.equal(verifyInviteSecret('the-real-secrez', 'the-real-secret'), false)
})

test('a wrong secret of a different length is rejected rather than throwing', () => {
  // timingSafeEqual throws on unequal lengths; the guard must catch that first.
  assert.doesNotThrow(() => verifyInviteSecret('short', 'the-real-secret'))
  assert.equal(verifyInviteSecret('short', 'the-real-secret'), false)
  assert.equal(verifyInviteSecret('much-longer-than-the-real-secret', 'the-real-secret'), false)
})

test('a prefix of the correct secret is rejected', () => {
  assert.equal(verifyInviteSecret('the-real', 'the-real-secret'), false)
})

test('comparison is exact, not normalised', () => {
  assert.equal(verifyInviteSecret('THE-REAL-SECRET', 'the-real-secret'), false)
  assert.equal(verifyInviteSecret(' the-real-secret', 'the-real-secret'), false)
})
