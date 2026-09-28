// Server-authoritative time_limit reconstruction (lib/game/round-lever.ts).
//
// WHY THIS EXISTS. Two independent adversarial reviews found that
// app/api/answer, app/api/word/answer and app/api/match/submit took `lever` and
// `time_limit` straight off the request body and wrote them into `events`.
// GameConfig is rehydrated from sessionStorage and `configBelongsTo` only checks
// ownerGameId, so a devtools-edited config could claim lever:'time' with an
// inflated timeDose and have both logged as the student's assigned arm. Arm
// membership is exactly the class of field this project never takes from a
// client, and a spoofable arm makes the whole between-arm contrast unusable.
//
// The routes now derive both server-side. `resolveRoundTimeLimit` is the pure
// half of that derivation -- the DB half (replaying this round's own prior
// events to recover the streak) is not unit-testable here, because `npm test`
// is plain `node --test` with no way to stand up Neon. What IS tested is that
// the fold from (lever, dose, history) to a window matches the engine's curves,
// which is where a silent arm/dose mix-up would actually show up.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveRoundTimeLimit } from '../lib/game/round-lever.ts'
import { TIGHT_TIME_DOSE, GENEROUS_TIME_DOSE } from '../lib/game/engine.ts'

test('an empty history is streak 0, i.e. the base window', () => {
  assert.equal(resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, [], 'item'), 20)
  assert.equal(resolveRoundTimeLimit('time', GENEROUS_TIME_DOSE, [], 'item'), 40)
})

test('the generous arm is exactly 2x the tight arm at every streak (item)', () => {
  const history: boolean[] = []
  for (let i = 0; i < 6; i++) {
    const tight = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, history, 'item')
    const generous = resolveRoundTimeLimit('time', GENEROUS_TIME_DOSE, history, 'item')
    assert.equal(generous, tight * 2, `streak ${i}: ${generous} should be 2x ${tight}`)
    history.push(true)
  }
})

test('the generous arm is exactly 2x the tight arm at every streak (board)', () => {
  const history: boolean[] = []
  for (let i = 0; i < 6; i++) {
    const tight = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, history, 'board')
    const generous = resolveRoundTimeLimit('time', GENEROUS_TIME_DOSE, history, 'board')
    assert.equal(generous, tight * 2, `streak ${i}: ${generous} should be 2x ${tight}`)
    history.push(true)
  }
})

test('a wrong answer resets the streak, so the window returns to base', () => {
  const afterThreeCorrect = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, [true, true, true], 'board')
  const afterAWrongOne = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, [true, true, true, false], 'board')
  assert.equal(afterThreeCorrect, 45, 'three correct floors the board window')
  assert.equal(afterAWrongOne, 90, 'a wrong answer returns to the base window')
})

test('history order matters — advanceLeverState is order-sensitive', () => {
  // Same multiset of answers, different order: the trailing run is what counts.
  const trailingCorrect = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, [false, true, true], 'board')
  const trailingWrong = resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, [true, true, false], 'board')
  assert.notEqual(trailingCorrect, trailingWrong)
  assert.equal(trailingWrong, 90, 'a trailing wrong answer means streak 0')
})

test('an unassigned student never gets a generous window through the dose argument', () => {
  // resolveArmTimeDose(null) yields TIGHT_TIME_DOSE, but assert the engine side
  // too: under lever 'none' the dose must not move the pinned base at all.
  const tight = resolveRoundTimeLimit('none', TIGHT_TIME_DOSE, [], 'item')
  const generousDoseIgnored = resolveRoundTimeLimit('none', GENEROUS_TIME_DOSE, [], 'item')
  assert.equal(
    generousDoseIgnored,
    tight,
    'the dose must not leak into the non-time branches — only the time lever is dosed'
  )
})

test('a long correct streak cannot drive the window below the dosed floor', () => {
  const many = Array.from({ length: 40 }, () => true)
  assert.equal(resolveRoundTimeLimit('time', TIGHT_TIME_DOSE, many, 'board'), 45)
  assert.equal(resolveRoundTimeLimit('time', GENEROUS_TIME_DOSE, many, 'board'), 90)
})
