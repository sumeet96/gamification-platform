import assert from 'node:assert/strict'
import test from 'node:test'
import {
  connectionsClientDeadline,
  connectionsSecondsRemaining,
} from '../lib/games/connections-timer.ts'

test('Connections deadline ignores request work before the server measurement', () => {
  // Almost all of this slow request was server work before the late deadline
  // measurement. Subtract only the 200 ms outside measured server processing.
  const deadline = connectionsClientDeadline({
    deadlineAtEpochMs: 190_000,
    measuredAtEpochMs: 145_000,
    processingTimeMs: 44_900,
  }, 1_000_000, 1_045_100)

  assert.equal(deadline, 1_089_900)
  assert.equal(connectionsSecondsRemaining(deadline, 1_045_100), 45)
})

test('Connections deadline deducts delivery after the server measurement', () => {
  const deadline = connectionsClientDeadline({
    deadlineAtEpochMs: 190_000,
    measuredAtEpochMs: 145_000,
    processingTimeMs: 5_000,
  }, 20_000, 30_000)

  assert.equal(deadline, 70_000)
  assert.equal(connectionsSecondsRemaining(deadline, 30_000), 40)
  assert.equal(connectionsSecondsRemaining(deadline, 35_001), 35)
})

test('Connections countdown is unaffected by wall-clock jumps after initialization', () => {
  const originalDateNow = Date.now
  try {
    Date.now = () => 120_000
    const behindClockDeadline = connectionsClientDeadline({
      deadlineAtEpochMs: 190_000,
      measuredAtEpochMs: 145_000,
      processingTimeMs: 5_000,
    }, 20_000, 30_000)
    Date.now = () => 360_000
    const aheadClockDeadline = connectionsClientDeadline({
      deadlineAtEpochMs: 190_000,
      measuredAtEpochMs: 145_000,
      processingTimeMs: 5_000,
    }, 20_000, 30_000)

    assert.equal(behindClockDeadline, 70_000)
    assert.equal(aheadClockDeadline, behindClockDeadline)
    assert.equal(connectionsSecondsRemaining(aheadClockDeadline, 69_001), 1)
    assert.equal(connectionsSecondsRemaining(aheadClockDeadline, 70_000), 0)
    assert.equal(connectionsSecondsRemaining(aheadClockDeadline, 90_000), 0)
  } finally {
    Date.now = originalDateNow
  }
})

test('server processing longer than observed client round trip never adds time', () => {
  const deadline = connectionsClientDeadline({
    deadlineAtEpochMs: 190_000,
    measuredAtEpochMs: 145_000,
    processingTimeMs: 50_000,
  }, 5_000, 10_000)

  assert.equal(deadline, 55_000)
  assert.equal(connectionsSecondsRemaining(deadline, 10_000), 45)
})
