// Locks the on-the-wire format of both signed tokens.
//
// Written alongside the 18 Aug 2026 refactor that extracted the shared
// `<base64url(json)>.<hmac>` envelope out of session.ts and board-token.ts,
// which each carried their own byte-identical copy of it. The refactor was
// meant to be exactly behaviour-preserving, and this file is the evidence:
// it reimplements the ORIGINAL envelope independently and asserts the shipped
// code still produces the same bytes, so a session cookie or board token
// minted before the change still verifies after it.
//
// It also pins the failure modes that a shape check must catch but a signature
// check cannot: a payload that is validly signed but is JSON `null`, a bare
// string, or an array. Those are the inputs a careless `as SessionPayload`
// cast would wave through.
import { test } from 'node:test'
import assert from 'node:assert'
import { createHmac } from 'node:crypto'
// Set before any test body runs. Static imports are safe here because `secret()`
// reads process.env at CALL time, not at module load, so nothing captures the
// variable at import time.
process.env.SESSION_SECRET = 'test-secret-for-wire-format'
import { signSession, readSession } from '../lib/auth/session.ts'
import { issueBoardToken, readBoardToken } from '../lib/auth/board-token.ts'

// Independently reimplement the ORIGINAL pre-refactor wire format and assert the
// refactored code still produces byte-identical output.
function legacySign(payloadB64: string) {
  return createHmac('sha256', process.env.SESSION_SECRET!).update(payloadB64).digest('base64url')
}
function legacyEnvelope(payload: unknown) {
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${b64}.${legacySign(b64)}`
}

test('session token is byte-identical to the legacy envelope', () => {
  const tok = signSession('s_abc', 3600)
  const [b64] = tok.split('.')
  const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'))
  assert.strictEqual(tok, legacyEnvelope(payload))
  assert.deepStrictEqual(readSession(tok), payload)
})

test('a token minted by the LEGACY algorithm still verifies', () => {
  const payload = { id: 's_legacy', exp: Math.floor(Date.now() / 1000) + 600 }
  assert.deepStrictEqual(readSession(legacyEnvelope(payload)), payload)
})

test('board token is byte-identical, and omits boardId when unset', () => {
  const tok = issueBoardToken(['b', 'a'], 's_x', true)
  const [b64] = tok.split('.')
  const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'))
  assert.ok(!('boardId' in payload), 'boardId must be absent, not null')
  assert.deepStrictEqual(payload.itemIds, ['a', 'b'], 'itemIds must be sorted')
  assert.strictEqual(tok, legacyEnvelope(payload))
  assert.ok(readBoardToken(tok))
})

test('tampering and junk are still rejected', () => {
  const tok = signSession('s_abc', 3600)
  assert.strictEqual(readSession(tok.slice(0, -1) + 'x'), null, 'bad signature')
  assert.strictEqual(readSession('nodot'), null)
  assert.strictEqual(readSession(''), null)
  assert.strictEqual(readSession(null), null)
  assert.strictEqual(readSession(legacyEnvelope(null)), null, 'JSON null payload')
  assert.strictEqual(readSession(legacyEnvelope('a string')), null, 'string payload')
  assert.strictEqual(readSession(legacyEnvelope([1, 2])), null, 'array payload')
  assert.strictEqual(readSession(legacyEnvelope({ id: 's', exp: 1 })), null, 'expired')
  assert.strictEqual(readBoardToken(legacyEnvelope(null)), null)
  assert.strictEqual(readBoardToken(legacyEnvelope({ itemIds: 'nope' })), null)
})
