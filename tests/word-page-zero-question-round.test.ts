// Fix 3, 22 Aug 2026 review rework. Rule 1b's bucket-exhaustion path (Fix 2 in
// the same session) can now return 'round exhausted' on the VERY FIRST fetch
// of a round, not only mid-round -- e.g. the whole item pool is locked out in
// the current serve bucket after a burst of "keep going" rounds. The old
// handler called finishRound() unconditionally, which recordRound()s a
// fabricated 0-answered round and announces a round_offer for content that
// was never served -- a phantom round_start/round_offer pair repeating on
// every "Keep Going" click until the bucket rolls. Persistence is a primary
// research outcome, so this must not happen.
//
// app/games/word/page.tsx is a client component (imports next/navigation,
// lucide-react, etc.) and cannot be imported under node's native test
// runner, so this proves the fix on the SOURCE TEXT -- same technique the
// rest of this package's tests use for their own route/page files.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
// Normalise Windows line endings at read time. These are source-SCANNING tests: they regex
// the file's text, and a stray carriage return defeats any pattern anchored on a newline or
// on end-of-line. That silently inverted two assertions here (24 Aug 2026), making correct
// production code look broken. 16 test files read source this way; only these two tripped.
const read = (rel: string) => readFileSync(root + rel, 'utf8').replace(/\r\n/g, '\n')

test("word page: 'round exhausted' with zero answers this round does NOT call finishRound()", () => {
  const src = read('app/games/word/page.tsx')

  const branchStart = src.indexOf("if (data?.error === 'round exhausted') {")
  assert.ok(branchStart !== -1, "the 'round exhausted' branch must still exist")

  const zeroCheckStart = src.indexOf('answeredThisRound === 0', branchStart)
  assert.ok(zeroCheckStart !== -1, 'must distinguish a round that served zero questions from a genuinely short one')
  assert.ok(zeroCheckStart > branchStart, 'the zero-answered check must be inside the round-exhausted branch')

  // The zero-answered arm (between the check and the next ACTUAL finishRound()
  // statement -- matched with surrounding whitespace so a prose mention of
  // "finishRound()" inside this arm's own explanatory comment can never be
  // mistaken for the real call) must abandon, not finish.
  const finishCallMatch = /\n\s+finishRound\(\)\n\s+return\b/.exec(src.slice(zeroCheckStart))
  assert.ok(finishCallMatch, 'finishRound() must still be called (as a real statement) for a genuinely short round')
  const zeroArm = src.slice(zeroCheckStart, zeroCheckStart + finishCallMatch.index)
  assert.ok(zeroArm.includes('abandonRound('), 'a zero-question round must be abandoned, pairing with the round_start already emitted, never finished')
  assert.equal(/\n\s+finishRound\(\)/.test(zeroArm), false, 'finishRound() must not be called as a real statement from the zero-answered arm')
})

test('word page: fetchQuestion takes an explicit answeredThisRound param, not a closed-over roundTotals read', () => {
  const src = read('app/games/word/page.tsx')
  assert.ok(
    /async function fetchQuestion\(cfg: GameConfig, state: LeverState, round: number, answeredThisRound: number\)/.test(src),
    'fetchQuestion must take answeredThisRound explicitly -- beginRound calls setRoundTotals then fetchQuestion in the ' +
      'same tick, so a closed-over roundTotals read there would see the PREVIOUS round\'s stale value, not 0'
  )
})

test('word page: beginRound (round start) passes 0, nextQuestion passes the live roundTotals.answered', () => {
  const src = read('app/games/word/page.tsx')
  assert.ok(src.includes('void fetchQuestion(cfg, startState, nextRoundNo, 0)'), 'beginRound must pass 0 -- a brand new round has answered nothing yet')
  assert.ok(
    src.includes('void fetchQuestion(config, leverState, roundNo, roundTotals.answered)'),
    'nextQuestion must pass the current answered count so a later exhaustion is still treated as a short-but-real round'
  )
})
