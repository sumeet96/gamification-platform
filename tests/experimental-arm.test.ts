// Server-authoritative arm assignment (Aug 2026): each student must be drawn
// into exactly one of the two live experimental arms at signup, using a CSPRNG
// (crypto.randomInt), never Math.random() and never a client-chosen value.
// Route handlers can't be imported here (next/server, no resolver in plain
// node:test) so this drives the pure draw function directly, many times, and
// checks the distribution never produces a stale value ('none', 'adaptive')
// or a value outside the two live arms.
//
// 2x2 factorial (31 Aug 2026, DECISIONS.md "The experimental design is a 2x2
// factorial"): Factor A's live pair is now time-tight/time-off, NOT
// time-tight/time-generous. 'time-generous' is retired from the draw but
// must keep normalising and resolving correctly forever -- 3 legacy rows
// carry it in the live database.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignExperimentalArm } from '../lib/game/experimental-arm.server.ts'
import {
  normalizeArm, resolveArmLever, resolveArmTimeDose, type ExperimentalArm,
} from '../lib/game/experimental-arm.ts'
import { TIGHT_TIME_DOSE, GENEROUS_TIME_DOSE } from '../lib/game/engine.ts'

const EXPECTED = new Set(['time-tight', 'time-off'])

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

// 2x2 factorial (31 Aug 2026): the dose contrast is retired. 'time-generous'
// must never be drawn again -- it stays in the TYPE and in normalizeArm/
// armToLever/armToTimeDose for the 3 legacy rows, but a draw that ever
// produces it silently turns the factor three-way, which no analysis in
// DECISIONS.md expects.
test('assignExperimentalArm never draws the retired time-generous dose arm', () => {
  for (let i = 0; i < 500; i++) {
    assert.notEqual(assignExperimentalArm(), 'time-generous')
  }
})

// Legacy rows (3 of them, live in the DB) must keep working exactly as
// before the factorial redesign -- this package widens the type, it does
// not retire the old arm's behaviour.
test('time-generous still normalises and resolves correctly (legacy rows)', () => {
  assert.equal(normalizeArm('time-generous'), 'time-generous')
  assert.equal(resolveArmLever('time-generous'), 'time')
  assert.equal(resolveArmTimeDose('time-generous'), GENEROUS_TIME_DOSE)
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

test('resolveArmLever/resolveArmTimeDose: the timed arms map to the time lever with their own dose', () => {
  const cases: Array<[ExperimentalArm, number]> = [
    ['time-tight', TIGHT_TIME_DOSE],
    ['time-generous', GENEROUS_TIME_DOSE],
  ]
  for (const [arm, dose] of cases) {
    assert.equal(resolveArmLever(arm), 'time')
    assert.equal(resolveArmTimeDose(arm), dose)
  }
})

// 2x2 factorial (31 Aug 2026): 'time-off' resolves to the SAME inert lever
// as an unassigned (null) student -- resolveLever's 'none' branch needed no
// changes -- but armToTimeDose must still return a value (TIGHT_TIME_DOSE,
// unused since the lever never reads it) to keep the switch exhaustive.
test('resolveArmLever/resolveArmTimeDose: time-off resolves to the inert lever', () => {
  assert.equal(resolveArmLever('time-off'), 'none')
  assert.equal(resolveArmTimeDose('time-off'), TIGHT_TIME_DOSE)
})

test('normalizeArm: only the live arm strings pass through; everything else (including the legacy "none") maps to null', () => {
  assert.equal(normalizeArm('time-tight'), 'time-tight')
  assert.equal(normalizeArm('time-generous'), 'time-generous')
  assert.equal(normalizeArm('time-off'), 'time-off')
  assert.equal(normalizeArm('none'), null)
  assert.equal(normalizeArm(null), null)
  assert.equal(normalizeArm(undefined), null)
  assert.equal(normalizeArm(''), null)
  assert.equal(normalizeArm('adaptive'), null)
})

// Pinning test (31 Aug 2026): 'time-off' and 'none' must NEVER normalise to
// the same thing, even though both look like "no timer" at a glance.
// 'none' is the legacy unassigned value (no student was ever drawn);
// 'time-off' is a student drawn into the untimed control condition and is
// half of what the Factor A main effect is computed from. Collapsing the
// two into the same null would silently delete the control group from
// analysis -- db/039's header calls this out by name as the trap the
// migration exists to avoid.
test('normalizeArm: time-off is never collapsed into the legacy unassigned "none" value', () => {
  assert.notEqual(normalizeArm('time-off'), null)
  assert.equal(normalizeArm('time-off'), 'time-off')
  assert.equal(normalizeArm('none'), null)
})
