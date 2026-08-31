// Server-authoritative arm assignment (Factor B of the 2x2 factorial, 31 Aug
// 2026, DECISIONS.md "The experimental design is a 2x2 factorial"): each
// student must be drawn into exactly one of the two live comparison arms at
// signup, using a CSPRNG (crypto.randomInt), never Math.random() and never a
// client-chosen value. Route handlers can't be imported here (next/server,
// no resolver in plain node:test) so this drives the pure draw function
// directly, many times, and checks the distribution never produces a value
// outside the two live arms. Mirrors tests/experimental-arm.test.ts, which
// covers Factor A.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignComparisonArm } from '../lib/game/comparison-arm.server.ts'
import { normalizeComparisonArm, resolveComparisonVisibility } from '../lib/game/comparison-arm.ts'

const EXPECTED = new Set(['comparison-shown', 'comparison-hidden'])

test('assignComparisonArm only ever returns the two live arms', () => {
  for (let i = 0; i < 500; i++) {
    const arm = assignComparisonArm()
    assert.ok(EXPECTED.has(arm), `unexpected arm: ${arm}`)
  }
})

test('assignComparisonArm produces both arms over many draws', () => {
  const seen = new Set<string>()
  for (let i = 0; i < 500; i++) {
    seen.add(assignComparisonArm())
    if (seen.size === EXPECTED.size) break
  }
  assert.deepEqual(seen, EXPECTED)
})

test('normalizeComparisonArm: only the two live arm strings pass through', () => {
  assert.equal(normalizeComparisonArm('comparison-shown'), 'comparison-shown')
  assert.equal(normalizeComparisonArm('comparison-hidden'), 'comparison-hidden')
})

// normalizeComparisonArm must reject garbage without throwing -- it sits
// between an arbitrary DB column value and the rest of the app, so a bad
// value must fail closed (null) rather than crash the caller.
test('normalizeComparisonArm: rejects garbage, empty string, null, undefined and non-strings without throwing', () => {
  assert.equal(normalizeComparisonArm('garbage'), null)
  assert.equal(normalizeComparisonArm(''), null)
  assert.equal(normalizeComparisonArm(null), null)
  assert.equal(normalizeComparisonArm(undefined), null)
  // @ts-expect-error -- deliberately passing a non-string to prove it fails closed, not just typed-closed
  assert.equal(normalizeComparisonArm(42), null)
})

test('resolveComparisonVisibility: null arm never shows the standings overlay', () => {
  assert.equal(resolveComparisonVisibility(null), false)
})

test('resolveComparisonVisibility: comparison-shown is visible, comparison-hidden is not', () => {
  assert.equal(resolveComparisonVisibility('comparison-shown'), true)
  assert.equal(resolveComparisonVisibility('comparison-hidden'), false)
})

// Pinning test (31 Aug 2026, mirrors experimental-arm.test.ts's time-off/none
// pin): 'comparison-hidden' and null must NEVER be treated as the same
// state by normalizeComparisonArm, even though resolveComparisonVisibility
// happens to return false for both. 'comparison-hidden' is a student drawn
// into the no-standings CONTROL condition and is half of what the Factor B
// main effect is computed from; null means the student was never assigned
// at all and is excluded from analysis. db/040's header calls this out by
// name as the trap the nullable-with-no-default column exists to avoid.
test('normalizeComparisonArm: comparison-hidden is never collapsed into the unassigned null state', () => {
  assert.notEqual(normalizeComparisonArm('comparison-hidden'), null)
  assert.equal(normalizeComparisonArm('comparison-hidden'), 'comparison-hidden')
  assert.equal(normalizeComparisonArm('nonsense'), null)
})
