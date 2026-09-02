// Type-level test for EventLever (DECISIONS.md "events.lever is a three-value
// vocabulary, not two", 1 Sep 2026's own "open item" paragraph: 'unresolved' was
// enforced by nothing). node's native TS stripping (`node --test`) erases the type
// annotations below and just runs the assignments/comments as plain JS -- the
// assertions after them are a runtime sanity check, but the actual type-level
// guarantee is enforced by `npx tsc --noEmit`, which DOES check this file (tsconfig's
// include is `**/*.ts`) and fails the build if either @ts-expect-error below stops
// being a real error.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Lever, EventLever } from '../lib/game/engine.ts'

// EventLever must admit all three Lever values plus 'unresolved'.
const validAdaptive: EventLever = 'adaptive'
const validTime: EventLever = 'time'
const validNone: EventLever = 'none'
const validUnresolved: EventLever = 'unresolved'

// Lever (the gameplay type resolveLever()/advanceLeverState() consume) must NOT admit
// 'unresolved' -- widening it would let game code legally branch on a value that only
// ever exists at the event-log write boundary. If this ever stops being a type error,
// tsc --noEmit fails on the next line ("Unused '@ts-expect-error' directive").
// @ts-expect-error -- 'unresolved' must never be assignable to Lever
const leverRejectsUnresolved: Lever = 'unresolved'

// EventLever must not silently admit a fifth, unintended value either.
// @ts-expect-error -- EventLever must reject a value outside the four
const eventLeverRejectsGarbage: EventLever = 'garbage'

test('EventLever admits exactly the four values (adaptive/time/none/unresolved)', () => {
  assert.equal(validAdaptive, 'adaptive')
  assert.equal(validTime, 'time')
  assert.equal(validNone, 'none')
  assert.equal(validUnresolved, 'unresolved')
})

test('Lever does not admit unresolved -- the @ts-expect-error above is what tsc --noEmit actually checks', () => {
  // Erased at runtime, so this still holds the literal -- the guarantee under test is
  // the compile-time rejection, not this value.
  assert.equal(leverRejectsUnresolved, 'unresolved')
  assert.equal(eventLeverRejectsGarbage, 'garbage')
})
