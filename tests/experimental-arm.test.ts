// Server-authoritative arm assignment (Aug 2026): each student must be drawn
// into exactly one of the two live experimental arms at signup, using a CSPRNG
// (crypto.randomInt), never Math.random() and never a client-chosen value.
// Route handlers can't be imported here (next/server, no resolver in plain
// node:test) so this drives the pure draw function directly, many times, and
// checks the distribution never produces a stale value ('none', 'adaptive')
// or a value outside the two live arms.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignExperimentalArm } from '../lib/game/experimental-arm.server.ts'
import {
  normalizeArm, resolveArmLever, resolveArmTimeDose, type ExperimentalArm,
} from '../lib/game/experimental-arm.ts'
import { TIGHT_TIME_DOSE, GENEROUS_TIME_DOSE } from '../lib/game/engine.ts'

const EXPECTED = new Set(['time-tight', 'time-generous'])

test('assignExperimentalArm only ever returns the two live arms', () => {
  for (let i = 0; i < 500; i++) {
    const arm = assignExperimentalArm()
    assert.ok(EXPECTED.has(arm), `unexpected arm: ${arm}`)
  }
})

test('assignExperimentalArm never returns a stale or parked lever value', () => {
  for (let i = 0; i < 500; i++) {
    const arm: string = assignExperimentalArm()
    assert.notEqual(arm, 'none')
    assert.notEqual(arm, 'adaptive')
    assert.notEqual(arm, 'time')
  }
})

test('assignExperimentalArm produces both arms over many draws', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 500; i++) {
    seen.add(assignExperimentalArm())
    if (seen.size === EXPECTED.size) break
  }
  assert.deepEqual(seen, EXPECTED)
})

// Gap-closure package (14 Aug 2026): resolveArmLever/resolveArmTimeDose are
// the pure null-safety layer every arm-consuming page/route now goes
// through (lib/game/use-experimental-arm.ts client-side, crossword's routes
// server-side) instead of each hand-rolling its own "null means don't
// default to a live lever" check -- the bug this package closes. Both must
// map a null (unresolved/unassigned) arm to the INERT lever and the TIGHT
// dose, never a live lever or a live/generous dose, while both live arms
// must still resolve to exactly the values armToLever/armToTimeDose give.

test('resolveArmLever: null arm maps to the inert lever, never a live one', () => {
  assert.equal(resolveArmLever(null), 'none')
})

test('resolveArmTimeDose: null arm maps to TIGHT_TIME_DOSE, never GENEROUS_TIME_DOSE', () => {
  assert.equal(resolveArmTimeDose(null), TIGHT_TIME_DOSE)
  assert.notEqual(resolveArmTimeDose(null), GENEROUS_TIME_DOSE)
})

test('resolveArmLever/resolveArmTimeDose: both live arms map to the time lever with their own dose', () => {
  const cases: Array<[ExperimentalArm, number]> = [
    ['time-tight', TIGHT_TIME_DOSE],
    ['time-generous', GENEROUS_TIME_DOSE],
  ]
  for (const [arm, dose] of cases) {
    assert.equal(resolveArmLever(arm), 'time')
    assert.equal(resolveArmTimeDose(arm), dose)
  }
})

test('normalizeArm: only the two live arm strings pass through; everything else (including the legacy "none") maps to null', () => {
  assert.equal(normalizeArm('time-tight'), 'time-tight')
  assert.equal(normalizeArm('time-generous'), 'time-generous')
  assert.equal(normalizeArm('none'), null)
  assert.equal(normalizeArm(null), null)
  assert.equal(normalizeArm(undefined), null)
  assert.equal(normalizeArm(''), null)
  assert.equal(normalizeArm('adaptive'), null)
})
