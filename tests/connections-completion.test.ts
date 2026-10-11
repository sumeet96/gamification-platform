import assert from 'node:assert/strict'
import test from 'node:test'
import { readConnectionsCompletion } from '../lib/games/connections-completion.ts'
import { isConnectionsCompletion } from '../lib/games/connections-result.ts'
import { getGame, type PartitionBoardPoints } from '../lib/games/registry.ts'

const points = getGame('connections').points as PartitionBoardPoints
const complete = { ok: true, groupsSolved: 4, mistakes: 0, accrual: 80, bonus: 20,
  mistakeCost: 0, floor: 0, net: 100, potential: 100, perfect: true, roundStopped: false,
  terminalReason: 'solved', timedOut: false, previouslySolved: false }

test('only complete committed results reconcile success or duplicates', () => {
  assert.equal(isConnectionsCompletion(complete), true)
  assert.equal(isConnectionsCompletion({ ...complete, ok: false, duplicate: true }), true)
  for (const key of Object.keys(complete).filter(key => key !== 'ok')) {
    const partial: Record<string, unknown> = { ...complete }
    delete partial[key]
    assert.equal(isConnectionsCompletion(partial), false, key)
  }
  for (const net of [undefined, NaN, Infinity, '100', 1.5]) {
    assert.equal(isConnectionsCompletion({ ...complete, net }), false)
  }
  assert.equal(isConnectionsCompletion({ duplicate: true, net: 0, groupsSolved: 0 }), false)
  assert.equal(isConnectionsCompletion({ ...complete, net: 90 }), false)
})

test('replay includes group accrual plus terminal adjustment and persisted round stop', async () => {
  const sql = (async () => [{ groups_solved: 4, mistakes_made: 0,
    terminal_reason: 'solved', points_delta: points.perfectBonus,
    round_stopped: false, timed_out: false, previously_solved: false, accrual: 4 * points.perGroup }]) as never
  const result = await readConnectionsCompletion(sql, 'first', points)
  assert.equal(result?.net, 4 * points.perGroup + points.perfectBonus)
  assert.equal(result?.previouslySolved, false)
  assert.equal(result?.roundStopped, false)
})

test('practice payout remains zero without rewriting factual groups or future reclassification', async () => {
  const sql = (async () => [{ groups_solved: 4, mistakes_made: 0,
    terminal_reason: 'solved', points_delta: 0, round_stopped: false, timed_out: false, previously_solved: true, accrual: 0 }]) as never
  const result = await readConnectionsCompletion(sql, 'practice', points)
  assert.equal(result?.groupsSolved, 4)
  assert.equal(result?.net, 0)
  assert.equal(result?.bonus, 0)
  assert.equal(result?.previouslySolved, true)
})

test('missing or malformed terminal evidence is unavailable rather than fabricated', async () => {
  assert.equal(await readConnectionsCompletion((async () => []) as never, 'missing', points), null)
  assert.equal(await readConnectionsCompletion((async () => [{ groups_solved: null }]) as never, 'broken', points), null)
})
