// Closes the per-round answer dedupe hole: session_id and round used to come
// straight off the request body in app/api/answer/route.ts and app/api/word/
// answer/route.ts, both unauthenticated and client-rotatable. These tests
// exercise lib/auth/round-token.ts directly -- no DB, no HTTP -- covering
// token round-tripping, tamper/expiry rejection, student/game binding, and
// the pure continue-vs-advance decision the serve routes make.

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-round-token-tests'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import {
  issueRoundToken,
  verifyRoundToken,
  decideRoundToken,
  decideQuizRoundToken,
  ROUND_TOKEN_TTL_SECONDS,
  type RoundTokenPayload,
} from '../lib/auth/round-token.ts'
import { secret } from '../lib/auth/session.ts'
import { roundLength } from '../lib/game/engine.ts'

/** Build a token the exact way issueRoundToken does, but with a caller-chosen
 *  `iat` -- lets the expiry test construct a genuinely-expired-but-otherwise-
 *  valid token instead of just asserting on the module's internals. */
function signTokenWithIat(payload: RoundTokenPayload): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
  return `${payloadB64}.${sig}`
}

test('a freshly issued token verifies and carries back exactly what was issued, not expired', () => {
  const token = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const result = verifyRoundToken(token)
  assert.ok(result)
  assert.equal(result!.expired, false)
  assert.equal(result!.payload.sittingId, 'sit-1')
  assert.equal(result!.payload.round, 1)
  assert.equal(result!.payload.studentId, 's_student1')
  assert.equal(result!.payload.gameType, 'quiz')
})

test('garbage, empty, and malformed tokens are rejected, never thrown on', () => {
  assert.equal(verifyRoundToken(null), null)
  assert.equal(verifyRoundToken(undefined), null)
  assert.equal(verifyRoundToken(''), null)
  assert.equal(verifyRoundToken('not-a-token'), null)
  assert.equal(verifyRoundToken('missing-signature.'), null)
  assert.equal(verifyRoundToken('.no-payload'), null)
})

test('a tampered round (attacker bumping their own round claim) fails signature verification', () => {
  const token = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const [payloadB64, sig] = token.split('.')
  const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  payload.round = 999
  const tamperedB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  assert.equal(verifyRoundToken(`${tamperedB64}.${sig}`), null)
})

test('a tampered signature is rejected even if it happens to be the right length', () => {
  const token = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const [payloadB64, sig] = token.split('.')
  const flipped = sig[0] === 'A' ? 'B' + sig.slice(1) : 'A' + sig.slice(1)
  assert.equal(verifyRoundToken(`${payloadB64}.${flipped}`), null)
})

test('a token signed with a different secret is rejected', () => {
  const token = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const originalSecret = process.env.SESSION_SECRET
  process.env.SESSION_SECRET = 'a-completely-different-secret'
  try {
    assert.equal(verifyRoundToken(token), null)
  } finally {
    process.env.SESSION_SECRET = originalSecret
  }
})

test('a token issued to one student does not silently verify for another (payload carries studentId)', () => {
  const token = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const result = verifyRoundToken(token)
  assert.ok(result)
  // verifyRoundToken itself doesn't know who's asking -- the caller (the
  // answer route) is responsible for comparing payload.studentId to the
  // session cookie's own student id and rejecting on a mismatch. This test
  // just pins that the field is present and correct so that check is
  // possible at all -- see app/api/answer/route.ts and app/api/word/answer/
  // route.ts for the actual rejection.
  assert.equal(result!.payload.studentId, 's_student1')
  assert.notEqual(result!.payload.studentId, 's_student2')
})

test('a token minted for one game does not silently verify for the other (payload carries gameType)', () => {
  const quizToken = issueRoundToken('sit-1', 1, 's_student1', 'quiz')
  const result = verifyRoundToken(quizToken)
  assert.ok(result)
  assert.equal(result!.payload.gameType, 'quiz')
  assert.notEqual(result!.payload.gameType, 'choose-word')
})

test('an invalid gameType in an otherwise-well-formed payload is rejected', () => {
  const bad = { sittingId: 'sit-1', round: 1, studentId: 's1', gameType: 'match', iat: Math.floor(Date.now() / 1000) }
  const payloadB64 = Buffer.from(JSON.stringify(bad)).toString('base64url')
  const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
  assert.equal(verifyRoundToken(`${payloadB64}.${sig}`), null)
})

test('a non-positive or non-integer round is rejected', () => {
  for (const round of [0, -1, 1.5]) {
    const bad = { sittingId: 'sit-1', round, studentId: 's1', gameType: 'quiz', iat: Math.floor(Date.now() / 1000) }
    const payloadB64 = Buffer.from(JSON.stringify(bad)).toString('base64url')
    const sig = createHmac('sha256', secret()).update(payloadB64).digest('base64url')
    assert.equal(verifyRoundToken(`${payloadB64}.${sig}`), null)
  }
})

test('an expired token still verifies its signature but reports expired: true, not null', () => {
  const now = Math.floor(Date.now() / 1000)
  const expired = signTokenWithIat({
    sittingId: 'sit-1', round: 3, studentId: 's_student1', gameType: 'quiz',
    iat: now - ROUND_TOKEN_TTL_SECONDS - 1,
  })
  const result = verifyRoundToken(expired)
  assert.ok(result, 'expired must still return the verified payload, not null -- callers need to distinguish "no token" from "your round timed out"')
  assert.equal(result!.expired, true)
  assert.equal(result!.payload.round, 3)
})

test('a token issued one second inside the TTL still verifies as not expired (boundary check)', () => {
  const now = Math.floor(Date.now() / 1000)
  const stillValid = signTokenWithIat({
    sittingId: 'sit-1', round: 1, studentId: 's_student1', gameType: 'quiz',
    iat: now - ROUND_TOKEN_TTL_SECONDS + 1,
  })
  const result = verifyRoundToken(stillValid)
  assert.ok(result)
  assert.equal(result!.expired, false)
})

test('an expired AND tampered token is null, never { expired: true } -- tamper detection always wins', () => {
  const now = Math.floor(Date.now() / 1000)
  const expired = signTokenWithIat({
    sittingId: 'sit-1', round: 3, studentId: 's_student1', gameType: 'quiz',
    iat: now - ROUND_TOKEN_TTL_SECONDS - 1,
  })
  const [payloadB64, sig] = expired.split('.')
  const flipped = sig[0] === 'A' ? 'B' + sig.slice(1) : 'A' + sig.slice(1)
  assert.equal(verifyRoundToken(`${payloadB64}.${flipped}`), null)
})

// --- decideRoundToken: the pure continue-vs-advance decision -------------

test('decideRoundToken: no presented token starts a fresh sitting at round 1', () => {
  const decision = decideRoundToken(null, 0, 20, 'client-seed-session')
  assert.deepEqual(decision, { sittingId: 'client-seed-session', round: 1 })
})

test('decideRoundToken: a round below its length limit is continued, not advanced', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 5, studentId: 's1', gameType: 'choose-word', iat: 0 }
  const decision = decideRoundToken(presented, 7, 20, 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 5 })
})

test('decideRoundToken: a round that reached its length limit advances, same sitting, round + 1', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 5, studentId: 's1', gameType: 'choose-word', iat: 0 }
  const decision = decideRoundToken(presented, 20, 20, 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 6 })
})

test('decideRoundToken: round monotonically increases across repeated advances, sitting never changes', () => {
  let presented: RoundTokenPayload | null = null
  let round = 0
  for (let i = 0; i < 5; i++) {
    const decision = decideRoundToken(presented, 20, 20, 'sit-seed')
    assert.ok(decision.round > round, 'round must strictly increase each time the round is full')
    round = decision.round
    presented = { sittingId: decision.sittingId, round: decision.round, studentId: 's1', gameType: 'choose-word', iat: 0 }
  }
  assert.equal(presented!.sittingId, 'sit-seed')
  assert.equal(round, 5)
})

test('decideRoundToken: a count past the limit (a late/duplicate check) still only advances by one round', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 2, studentId: 's1', gameType: 'choose-word', iat: 0 }
  const decision = decideRoundToken(presented, 999, 20, 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 3 })
})

// --- decideQuizRoundToken: HIGH 1 fix (quiz's own fullness gate) --------

test('decideQuizRoundToken: no presented token starts a fresh sitting at round 1, regardless of mode', () => {
  const decision = decideQuizRoundToken(null, 0, null, 'fresh-sitting')
  assert.deepEqual(decision, { sittingId: 'fresh-sitting', round: 1 })
})

test('decideQuizRoundToken: a bare re-GET with nothing answered never advances (HIGH 1 -- the actual exploit)', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 1, studentId: 's1', gameType: 'quiz', iat: 0 }
  // The exploit: GET /api/questions in a tight loop, no POST /api/answer ever
  // in between. 0 answered must never satisfy any round length.
  const decision = decideQuizRoundToken(presented, 0, null, 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 1 })
})

test('decideQuizRoundToken: below the answered round\'s own recorded round length, continues', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 3, studentId: 's1', gameType: 'quiz', iat: 0 }
  assert.deepEqual(decideQuizRoundToken(presented, 9, 'rapid', 'unused'), { sittingId: 'sit-1', round: 3 })
  assert.deepEqual(decideQuizRoundToken(presented, 19, 'normal', 'unused'), { sittingId: 'sit-1', round: 3 })
})

test('decideQuizRoundToken: reaching the answered round\'s own recorded length advances exactly once', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 3, studentId: 's1', gameType: 'quiz', iat: 0 }
  assert.deepEqual(decideQuizRoundToken(presented, roundLength('rapid'), 'rapid', 'unused'), { sittingId: 'sit-1', round: 4 })
  assert.deepEqual(decideQuizRoundToken(presented, roundLength('normal'), 'normal', 'unused'), { sittingId: 'sit-1', round: 4 })
})

test('decideQuizRoundToken: a null recorded mode (no rows yet, or lookup failed) falls back to \'normal\', the LARGER length -- harder to satisfy, never easier', () => {
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 5, studentId: 's1', gameType: 'quiz', iat: 0 }
  // Enough to fill a rapid round (10) but not a normal one (20) -- a null
  // mode must gate on the larger length, i.e. NOT advance here.
  const decision = decideQuizRoundToken(presented, roundLength('rapid'), null, 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 5 }, 'a null mode must never gate on the smaller (rapid) length')
})

test('decideQuizRoundToken: gating uses the ANSWERED round\'s own mode, not whatever pace is about to start', () => {
  // A student finishes a 'rapid' round (10/10 answered under quiz-rapid),
  // then picks 'normal' pace for the next one. The route passes the PAST
  // round's own recorded mode ('rapid') here, never the new request's -- see
  // the function's header for why getting this backwards silently gates on
  // the wrong length the moment a student switches pace between rounds.
  const presented: RoundTokenPayload = { sittingId: 'sit-1', round: 7, studentId: 's1', gameType: 'quiz', iat: 0 }
  const decision = decideQuizRoundToken(presented, roundLength('rapid'), 'rapid', 'unused')
  assert.deepEqual(decision, { sittingId: 'sit-1', round: 8 }, 'must advance off the answered round\'s own (rapid) length')
})
