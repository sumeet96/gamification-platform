// Structural checks for the 22 Aug 2026 round-token rework that closed the
// six findings an adversarial review found still open in the first pass.
// Most of the actual logic (HIGH 1's fullness gate, HIGH 2's fresh-sitting
// mint) is pure and covered directly in tests/round-token.test.ts
// (decideRoundToken/decideQuizRoundToken). What CANNOT be exercised that way:
//
//   - app/api/questions/route.ts, app/api/word/question/route.ts and
//     app/api/round/advance/route.ts transitively import next/headers (via
//     lib/auth/current-student.ts) and are unresolvable under node's native
//     test runner -- same constraint tests/answer-round-dedupe.test.ts
//     documents and works around, applied here the same way: read the route
//     source as text and assert on its shape.
//   - app/quiz/page.tsx, app/games/word/page.tsx and lib/game/game-context.tsx
//     are 'use client' React components/providers with no test-renderer in
//     this project (AGENTS.md: no external test framework) -- the same
//     source-text technique is the only way to pin their wiring without one.
//
// These are deliberately narrow, mechanical assertions (a literal appears, a
// pattern doesn't) -- they exist to catch a regression that silently
// resurrects one of the six findings, not to re-prove the logic itself.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

// --- HIGH 1: quiz's GET must gate its advance on genuine fullness --------

test('app/api/questions/route.ts: the round decision goes through decideQuizRoundToken, not a bare presented.round + 1', () => {
  const src = read('app/api/questions/route.ts')
  assert.ok(src.includes('decideQuizRoundToken'), 'must call the fullness-gated decision, not advance unconditionally')
  assert.equal(
    /presented\s*\?\s*\{\s*sittingId:\s*presented\.sittingId,\s*round:\s*presented\.round\s*\+\s*1/.test(src),
    false,
    'must not still contain the old unconditional-advance ternary (HIGH 1)'
  )
})

test('app/api/questions/route.ts: the answered-in-round lookup scopes to both quiz game_type variants', () => {
  const src = read('app/api/questions/route.ts')
  assert.ok(src.includes("quizGameId('rapid')") && src.includes("quizGameId('normal')"), 'must count both quiz-rapid and quiz-normal rows, not just one pace')
  assert.ok(src.includes("event_type = 'question_answered'"), 'must scope to answered rows')
})

// --- HIGH 2: no-valid-token path mints a FRESH sitting id, never the client's ---

for (const rel of ['app/api/questions/route.ts', 'app/api/word/question/route.ts']) {
  test(`${rel}: the no-presented-token fallback sitting id is server-generated, never clientSessionId`, () => {
    const src = read(rel)
    assert.ok(src.includes('crypto.randomUUID()'), 'must mint a fresh server-side sitting id')
    // The two call sites that decide the round (decideRoundToken /
    // decideQuizRoundToken) must never be handed the client's own session_id
    // as the fallback sitting id -- that's the exact HIGH 2 collision.
    assert.equal(
      /decide(Quiz)?RoundToken\([^)]*clientSessionId\)/.test(src),
      false,
      'clientSessionId must never be passed as the round-decision fallback sitting id'
    )
  })
}

// --- MED 4: the server's round number is returned so the client stops deriving one ---

test('app/api/questions/route.ts: the success response returns the authoritative round number', () => {
  const src = read('app/api/questions/route.ts')
  assert.ok(/roundToken,\s*round:\s*roundDecision\.round/.test(src), 'must echo roundDecision.round back to the client')
})

test('app/api/word/question/route.ts: the success response returns the authoritative round number', () => {
  const src = read('app/api/word/question/route.ts')
  const start = src.indexOf('itemId: chosen.id,')
  assert.ok(start !== -1, 'the success response object must still exist')
  const block = src.slice(start, src.indexOf('})', start))
  assert.ok(block.includes('roundToken,'), 'must include roundToken')
  assert.ok(/\bround,\s*$/m.test(block), 'must include the plain `round` field alongside roundToken')
})

test('app/quiz/page.tsx: round_start is labelled from the server round, session.roundsPlayed is only a no-DB fallback', () => {
  const src = read('app/quiz/page.tsx')
  assert.ok(src.includes('const roundNo = serverRound ?? session.roundsPlayed + 1'), 'must prefer the server round, falling back to the global counter only when there is no server round at all (seed/no-DB path)')
  assert.ok(src.includes("round: roundNo, difficulty_level: startDiff"), 'round_start must be labelled with the resolved roundNo')
})

test('app/games/word/page.tsx: round_start fires from inside fetchQuestion once the server round is known, not from beginRound eagerly', () => {
  const src = read('app/games/word/page.tsx')
  assert.equal(src.includes('const nextRoundNo = session.roundsPlayed + 1'), false, 'the old global-counter round_start numbering must be gone')
  assert.ok(src.includes("setRoundNo(data.round)"), 'roundNo state must be set from the server-returned round field')
  assert.ok(/if \(roundStart\) \{\s*emit\(\{/.test(src), 'round_start must be gated on the round-start call, emitted only once the server round is known')
})

test('lib/game/game-context.tsx: round_continue is labelled from lastRound.round, not the global roundsPlayed counter alone', () => {
  const src = read('lib/game/game-context.tsx')
  assert.ok(src.includes('round: lastRound?.round ?? session.roundsPlayed'), 'registerContinue must prefer the server-authoritative lastRound.round')
})

// --- HIGH 3: quiz's duplicate-409 must not be a dead end ------------------

test('app/quiz/page.tsx: a duplicate 409 sets feedback from the recorded result instead of leaving it \'none\'', () => {
  const src = read('app/quiz/page.tsx')
  const start = src.indexOf("if (data?.duplicate) {")
  assert.ok(start !== -1, 'the duplicate branch must exist')
  const end = src.indexOf('\n      }\n', start)
  const block = src.slice(start, end === -1 ? undefined : end)
  assert.ok(block.includes('appliedItemIdsRef'), 'must be guarded so a second duplicate response cannot double-count')
  assert.ok(block.includes('setFeedback('), 'must set feedback so the Next button renders and options disable -- the actual HIGH 3 dead end')
  assert.ok(block.includes('setCorrectIndex('), 'must reveal the recorded correct answer, same contract as a normal scored response')
})

test('app/quiz/page.tsx: handleAnswer/options are gated on feedback, so setting it on a duplicate genuinely unblocks the UI', () => {
  const src = read('app/quiz/page.tsx')
  assert.ok(src.includes("disabled={feedback !== 'none' || submitting}"), 'options must still be disabled once feedback is set -- pins the mechanism the duplicate fix relies on')
})

// --- MED 5: an early abandonment force-advances its round's token ---------

test('app/api/round/advance/route.ts exists and is a POST that advances a valid, unexpired token by exactly one round', () => {
  const src = read('app/api/round/advance/route.ts')
  assert.ok(src.includes('export async function POST'), 'must be a POST handler')
  assert.ok(src.includes('verified.payload.studentId !== student.id'), 'must bind the token to the calling student before advancing it')
  assert.ok(src.includes('verified.expired'), 'must special-case an already-expired token (nothing to advance)')
  assert.ok(
    src.includes('issueRoundToken(verified.payload.sittingId, verified.payload.round + 1, student.id, verified.payload.gameType)'),
    'must advance by exactly one round, same sitting and game type, never a client-supplied round number'
  )
})

test('lib/game/game-context.tsx: abandonRound calls POST /api/round/advance for the abandoned game\'s token', () => {
  const src = read('lib/game/game-context.tsx')
  const start = src.indexOf('const abandonRound =')
  assert.ok(start !== -1)
  const end = src.indexOf('\n  const setConfig', start)
  const block = src.slice(start, end === -1 ? undefined : end)
  assert.ok(block.includes("fetch('/api/round/advance'"), 'abandonRound must force-advance the round token server-side (MED 5)')
  assert.ok(block.includes('roundTokenKindFor(ctx.game_type)'), 'must route to the correct per-game token slot')
})

// --- Finding 2: quiz and choose-word hold SEPARATE round-token slots ------

test('lib/game/game-context.tsx: round tokens are two separate slots, not one shared string', () => {
  const src = read('lib/game/game-context.tsx')
  assert.ok(src.includes("Record<RoundTokenGameKind, string | null>"), 'must key round tokens by game, not hold a single shared token')
  assert.ok(src.includes('getRoundToken') && src.includes('setRoundToken'), 'must expose a per-game getter/setter, not a raw shared field')
})

for (const [rel, kind] of [
  ['app/quiz/page.tsx', "getRoundToken('quiz')"],
  ['app/games/word/page.tsx', "getRoundToken('choose-word')"],
] as const) {
  test(`${rel}: reads its own round-token slot by game kind`, () => {
    const src = read(rel)
    assert.ok(src.includes(kind), `must call ${kind} rather than reading a shared roundToken field`)
  })
}
