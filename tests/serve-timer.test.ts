import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleSecondsAfterServe } from '../lib/game/serve-timer.ts'

test('serve countdown reserves transport time before showing the item', () => {
  assert.equal(visibleSecondsAfterServe(30, 0), 29)
  assert.equal(visibleSecondsAfterServe(30, 5000), 19)
  assert.equal(visibleSecondsAfterServe(30, 10000), 9)
})

test('slow serves never show a negative countdown', () => {
  assert.equal(visibleSecondsAfterServe(30, 35000), 0)
})
