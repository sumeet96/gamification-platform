// FIX 1 (A1 rework): the signed board token is what binds a /api/match/submit
// POST to the exact board GET /api/match/board actually issued. These tests
// exercise lib/auth/board-token.ts directly -- no DB, no HTTP -- covering the
// three things the exploit report cared about: a valid token round-trips, a
// tampered token is rejected, and an expired token is rejected.

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-board-token-tests'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  issueBoardToken,
  readBoardToken,
  isTokenCurrent,
  BOARD_TOKEN_TTL_SECONDS,
  type BoardTokenPayload,
} from '../lib/auth/board-token.ts'
import { secret } from '../lib/auth/session.ts'

/** Build a token the exact way issueBoardToken does, but with a caller-chosen
 *  `iat` -- lets the expiry test construct a genuinely-expired-but-otherwise-
 *  valid token instead of just asserting on the module's internals. */
function signTokenWithIat(payload: Omit<BoardTokenPayload, 'nonce'> & { nonce?: string }): string {
  const full: BoardTokenPayload = { nonce: 'test-nonce', ...payload }
  const payloadB64 = Buffer.from(JSON.stringify(full)).toString('base64url')
  const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
  return `${payloadB64}.${sig}`
}

test('a freshly issued token verifies and carries back exactly what was issued', () => {
  const token = issueBoardToken(['b', 'a', 'c'], 's_student1', false)
  const payload = readBoardToken(token)
  assert.ok(payload)
  // Sorted regardless of the order passed in -- the claim is "this set of ids", not an order.
  assert.deepEqual(payload!.itemIds, ['a', 'b', 'c'])
  assert.equal(payload!.studentId, 's_student1')
  assert.equal(payload!.difficultyHonored, false)
  assert.equal(typeof payload!.nonce, 'string')
  assert.ok(payload!.nonce.length > 0)
})

test('two tokens for the same board get different nonces', () => {
  const t1 = issueBoardToken(['a', 'b'], 's_student1', true)
  const t2 = issueBoardToken(['a', 'b'], 's_student1', true)
  assert.notEqual(readBoardToken(t1)!.nonce, readBoardToken(t2)!.nonce)
})

test('garbage, empty, and malformed tokens are rejected, never thrown on', () => {
  assert.equal(readBoardToken(null), null)
  assert.equal(readBoardToken(undefined), null)
  assert.equal(readBoardToken(''), null)
  assert.equal(readBoardToken('not-a-token'), null)
  assert.equal(readBoardToken('missing-signature.'), null)
  assert.equal(readBoardToken('.no-payload'), null)
})

test('a tampered payload fails signature verification', () => {
  const token = issueBoardToken(['a', 'b', 'c'], 's_student1', false)
  const [payloadB64, sig] = token.split('.')
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  // Attacker adds an extra item id, hoping to walk away with a bigger board.
  payload.itemIds.push('d')
  const tamperedB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const tampered = `${tamperedB64}.${sig}`
  assert.equal(readBoardToken(tampered), null)
})

test('a tampered signature is rejected even if it happens to be the right length', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const [payloadB64, sig] = token.split('.')
  const flipped = sig[0] === 'A' ? 'B' + sig.slice(1) : 'A' + sig.slice(1)
  assert.equal(readBoardToken(`${payloadB64}.${flipped}`), null)
})

test('a token signed with a different secret is rejected', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const originalSecret = process.env.SESSION_SECRET
  process.env.SESSION_SECRET = 'a-completely-different-secret'
  try {
    assert.equal(readBoardToken(token), null)
  } finally {
    process.env.SESSION_SECRET = originalSecret
  }
})

test('an expired token is rejected even with a valid signature', () => {
  const now = Math.floor(Date.now() / 1000)
  const expired = signTokenWithIat({
    itemIds: ['a', 'b'],
    studentId: 's_student1',
    difficultyHonored: false,
    iat: now - BOARD_TOKEN_TTL_SECONDS - 1,
  })
  assert.equal(readBoardToken(expired), null)
})

test('a token issued one second inside the TTL still verifies (boundary check)', () => {
  const now = Math.floor(Date.now() / 1000)
  const stillValid = signTokenWithIat({
    itemIds: ['a', 'b'],
    studentId: 's_student1',
    difficultyHonored: false,
    iat: now - BOARD_TOKEN_TTL_SECONDS + 1,
  })
  assert.ok(readBoardToken(stillValid))
})

// Package A5 (Connections): boardId is an optional 4th arg, added for a game
// whose board is a pre-authored atomic unit rather than composed at request
// time (see lib/auth/board-token.ts's header). Backward compatibility is the
// property under test here -- every call above this point uses the original
// 3-arg form and must keep working unchanged.
test('boardId is optional: an omitted boardId round-trips as undefined, not a decode failure', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.boardId, undefined)
})

test('boardId round-trips when supplied', () => {
  const token = issueBoardToken(['a', 'b', 'c', 'd'], 's_student1', false, 'board-42')
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.boardId, 'board-42')
})

test('a tampered boardId fails signature verification, same as any other field', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false, 'board-1')
  const [payloadB64, sig] = token.split('.')
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  payload.boardId = 'board-2'
  const tamperedB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  assert.equal(readBoardToken(`${tamperedB64}.${sig}`), null)
})

test('a non-string boardId injected into an otherwise-valid payload is rejected', () => {
  // Can't go through issueBoardToken (it's typed to a string) -- construct the
  // payload directly, the same way the malformed-payload tests elsewhere in
  // this file do, to prove readBoardToken's own runtime guard (not just
  // TypeScript) rejects it.
  const bad = { itemIds: ['a', 'b'], nonce: 'n', studentId: 's1', iat: Math.floor(Date.now() / 1000), difficultyHonored: false, boardId: 123 }
  const payloadB64 = Buffer.from(JSON.stringify(bad)).toString('base64url')
  const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
  assert.equal(readBoardToken(`${payloadB64}.${sig}`), null)
})

test('a token issued to one student does not silently verify for another (payload carries studentId)', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const payload = readBoardToken(token)
  assert.ok(payload)
  // readBoardToken itself doesn't know who's asking -- the caller (submit route)
  // is responsible for comparing payload.studentId to the session's student id.
  // This test just pins that the field is present and correct so that check is
  // possible at all.
  assert.equal(payload!.studentId, 's_student1')
  assert.notEqual(payload!.studentId, 's_student2')
})

// review-2 FIX 2: isTokenCurrent is the pure "superseded" decision extracted
// out of app/api/match/submit/route.ts so it is unit-testable without a live
// events table -- see that route's latest-marker query and the function's
// own doc comment for the DB-backed half of this check.
test('isTokenCurrent: matches the latest issued nonce -- current', () => {
  assert.equal(isTokenCurrent('nonce-a', 'nonce-a'), true)
})

test('isTokenCurrent: a different, older nonce is superseded', () => {
  // A newer GET /api/match/board issued 'nonce-b' after this token's
  // 'nonce-a' was minted -- 'nonce-a' must never redeem again.
  assert.equal(isTokenCurrent('nonce-b', 'nonce-a'), false)
})

test('isTokenCurrent: no marker found at all (null) is never current', () => {
  // Fail closed: an unmarked nonce (lookup found nothing, or the marker write
  // itself failed at issue time) is rejected, not treated as trustworthy.
  assert.equal(isTokenCurrent(null, 'nonce-a'), false)
})

// db/035 package 1: gameType is an optional 5th arg, added so
// app/api/word/answer/route.ts can refuse a token minted for a different
// game. Same backward-compatibility contract as boardId's tests above --
// every match/connections call site still uses the 3- or 4-arg form and its
// serialised payload must stay byte-identical (JSON.stringify drops an
// `undefined` field entirely, it does not serialise it as `"gameType":null`
// or similar).
test('gameType is optional: an omitted gameType round-trips as undefined, not a decode failure', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.gameType, undefined)
})

test('gameType round-trips when supplied', () => {
  const token = issueBoardToken(['a'], 's_student1', false, undefined, 'choose-word')
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.gameType, 'choose-word')
})

test('a tampered gameType fails signature verification, same as any other field', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false, undefined, 'choose-word')
  const [payloadB64, sig] = token.split('.')
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  payload.gameType = 'quiz'
  const tamperedB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  assert.equal(readBoardToken(`${tamperedB64}.${sig}`), null)
})

test('a non-string gameType injected into an otherwise-valid payload is rejected', () => {
  const bad = { itemIds: ['a', 'b'], nonce: 'n', studentId: 's1', iat: Math.floor(Date.now() / 1000), difficultyHonored: false, gameType: 42 }
  const payloadB64 = Buffer.from(JSON.stringify(bad)).toString('base64url')
  const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
  assert.equal(readBoardToken(`${payloadB64}.${sig}`), null)
})

// CRITICAL for this package: a match or connections token (issued via the
// existing 3-arg or 4-arg call sites in app/api/match/board/route.ts) must
// serialise to EXACTLY the same bytes as before gameType existed as a field
// on this module at all -- adding an optional field to the type must never
// grow the payload for a caller that doesn't pass it. Proven directly on the
// decoded JSON's own key set, not just on the round-tripped value, since
// `payload!.gameType === undefined` alone would also be true for
// `"gameType": null` explicitly present in the payload (a different, WIDER
// wire shape that would still satisfy that assertion).
test('a match-shaped token (3-arg, no gameType) has no gameType key in its decoded payload at all', () => {
  const token = issueBoardToken(['a', 'b', 'c'], 's_student1', false)
  const [payloadB64] = token.split('.')
  const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  assert.equal('gameType' in decoded, false, 'JSON.stringify must drop the undefined gameType field entirely')
  assert.equal('boardId' in decoded, false, 'JSON.stringify must drop the undefined boardId field entirely')
})

// Connections' 4-arg form (boardId set, gameType omitted) -- same guarantee,
// isolating that boardId being present does not change gameType's omission.
test('a connections-shaped token (4-arg, boardId set, no gameType) still omits the gameType key', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false, 'board-9')
  const [payloadB64] = token.split('.')
  const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  assert.equal('gameType' in decoded, false)
  assert.equal(decoded.boardId, 'board-9')
})

// Package 1, revision 2 (design doc's "Rule 1" closing paragraphs): the
// optional 6th arg app/api/word/question/route.ts's serve-side re-issue uses
// to stamp a re-issued token with an ALREADY-ELAPSED iat instead of "now" --
// see that route and issueBoardToken's own doc comment for why a fresh iat on
// re-issue would let a token outlive the anchor row it actually resolves to.
test('iatOverride: a token issued with an explicit iat carries that iat, not "now"', () => {
  const now = Math.floor(Date.now() / 1000)
  const earlier = now - 900 // 15 minutes ago, well inside the 30-minute TTL
  const token = issueBoardToken(['a'], 's_student1', false, undefined, 'choose-word', earlier)
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.iat, earlier)
})

test('iatOverride: omitted entirely, iat is "now" (existing behaviour unchanged)', () => {
  const before = Math.floor(Date.now() / 1000)
  const token = issueBoardToken(['a'], 's_student1', false)
  const payload = readBoardToken(token)
  const after = Math.floor(Date.now() / 1000)
  assert.ok(payload)
  assert.ok(payload!.iat >= before && payload!.iat <= after)
})

test('iatOverride: an already-expired override iat produces a token readBoardToken rejects', () => {
  const now = Math.floor(Date.now() / 1000)
  const staleIat = now - BOARD_TOKEN_TTL_SECONDS - 1
  const token = issueBoardToken(['a'], 's_student1', false, undefined, 'choose-word', staleIat)
  // Round-trips the iat itself (signature/shape are fine)...
  const raw = token.split('.')
  assert.equal(raw.length, 2)
  // ...but readBoardToken's own TTL check rejects it, same as any other
  // expired token -- proving the override genuinely participates in expiry,
  // not just cosmetic payload content.
  assert.equal(readBoardToken(token), null)
})

// courseId (2 Sep 2026): snapshotted at issue time by
// app/api/crossword/board/route.ts so crossword/submit can attribute a
// board_complete row with no DB lookup when its own course resolution fails.
// Optional, because match/Connections tokens never carry it and crossword
// tokens issued before that change stay redeemable for up to
// BOARD_TOKEN_TTL_SECONDS.

test('courseId round-trips when stamped at issue time', () => {
  const token = issueBoardToken(['a', 'b'], 's_student1', false, 'board-9', undefined, undefined, '8')
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.courseId, '8')
  // The other optional fields are untouched by its presence.
  assert.equal(payload!.boardId, 'board-9')
  assert.equal(payload!.gameType, undefined)
})

test('a token issued without courseId still verifies, with courseId undefined', () => {
  // The backward-compatibility case that matters in production: every token
  // already in flight at deploy time, plus every match/Connections token.
  const token = issueBoardToken(['a', 'b'], 's_student1', false)
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.courseId, undefined)
})

test('a non-string courseId is rejected outright, not coerced', () => {
  // Signed by us, so this is not a forgery scenario -- it is the shape guard
  // that stops a malformed payload reaching the events insert, where course_id
  // participates in db/032's CHECK and an FK to courses.
  const token = signTokenWithIat({
    itemIds: ['a'],
    studentId: 's_student1',
    iat: Math.floor(Date.now() / 1000),
    difficultyHonored: false,
    // @ts-expect-error -- deliberately the wrong type, which is what is under test
    courseId: 8,
  })
  assert.equal(readBoardToken(token), null)
})

test('attemptId and a persisted nonce round-trip for a reissued board token', () => {
  const nonce = 'persisted-attempt-nonce'
  const token = issueBoardToken(
    ['a', 'b'], 's_student1', false, 'board-9', 'crossword', undefined, '8', 'ba_123', nonce,
  )
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload!.attemptId, 'ba_123')
  assert.equal(payload!.nonce, nonce)
})

test('a malformed attemptId is rejected before any route can use it as an attempt lookup key', () => {
  const token = signTokenWithIat({
    itemIds: ['a'], studentId: 's_student1', iat: Math.floor(Date.now() / 1000), difficultyHonored: false,
    // @ts-expect-error -- deliberate malformed signed payload
    attemptId: 42,
  })
  assert.equal(readBoardToken(token), null)
})

test('an explicit signed expiry can extend a Word token beyond the legacy board TTL', () => {
  const now = Math.floor(Date.now() / 1000)
  const token = issueBoardToken(
    ['item-1'], 's_student1', false, undefined, 'choose-word',
    now - BOARD_TOKEN_TTL_SECONDS - 60, undefined, undefined, 'marker-nonce', now + 3600
  )
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.equal(payload.nonce, 'marker-nonce')
  assert.equal(payload.exp, now + 3600)
})

test('an elapsed explicit expiry rejects a token even inside the legacy board TTL', () => {
  const now = Math.floor(Date.now() / 1000)
  const token = issueBoardToken(
    ['item-1'], 's_student1', false, undefined, 'choose-word',
    now, undefined, undefined, 'marker-nonce', now - 1
  )
  assert.equal(readBoardToken(token), null)
})
