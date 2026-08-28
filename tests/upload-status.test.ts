import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  deriveJobState,
  getJobMessage,
  isJobTerminal,
  deriveGamesState,
  getGamesMessage,
  isPipelineTerminal,
} from '../lib/instructor/upload-status.ts'

test('deriveJobState - ready', () => {
  assert.equal(deriveJobState('ready', new Date().toISOString(), Date.now()), 'ready')
})

test('deriveJobState - failed', () => {
  assert.equal(deriveJobState('failed', new Date().toISOString(), Date.now()), 'failed')
})

test('deriveJobState - pending < 60s', () => {
  const created = Date.now() - 30 * 1000
  assert.equal(deriveJobState('pending', new Date(created).toISOString(), Date.now()), 'queued')
})

test('deriveJobState - pending >= 60s', () => {
  const created = Date.now() - 61 * 1000
  assert.equal(deriveJobState('pending', new Date(created).toISOString(), Date.now()), 'queued_stale')
})

test('deriveJobState - processing < 5m', () => {
  const created = Date.now() - 4 * 60 * 1000
  assert.equal(deriveJobState('processing', new Date(created).toISOString(), Date.now()), 'working')
})

test('deriveJobState - processing >= 5m', () => {
  const created = Date.now() - 6 * 60 * 1000
  assert.equal(deriveJobState('processing', new Date(created).toISOString(), Date.now()), 'stalled')
})

test('getJobMessage - ready', () => {
  assert.equal(getJobMessage('ready', 5), '5 questions ready.')
  assert.equal(getJobMessage('ready', 0), '0 questions generated — the deck may be mostly images.')
})

test('isJobTerminal', () => {
  assert.equal(isJobTerminal('ready'), true)
  assert.equal(isJobTerminal('failed'), true)
  assert.equal(isJobTerminal('stalled'), true)
  assert.equal(isJobTerminal('queued_stale'), true)
  
  assert.equal(isJobTerminal('working'), false)
  assert.equal(isJobTerminal('queued'), false)
  assert.equal(isJobTerminal('uploading'), false)
})

// --- deriveGamesState -------------------------------------------------

test('deriveGamesState - null status is not_attempted', () => {
  assert.equal(deriveGamesState(null, null, Date.now()), 'not_attempted')
})

test('deriveGamesState - undefined status is not_attempted', () => {
  assert.equal(deriveGamesState(undefined, undefined, Date.now()), 'not_attempted')
})

test('deriveGamesState - pending is building', () => {
  assert.equal(deriveGamesState('pending', null, Date.now()), 'building')
})

test('deriveGamesState - building, no timestamp yet, is not stale', () => {
  assert.equal(deriveGamesState('building', null, Date.now()), 'building')
  assert.equal(deriveGamesState('building', undefined, Date.now()), 'building')
})

test('deriveGamesState - building < 10m', () => {
  const started = Date.now() - 9 * 60 * 1000
  assert.equal(deriveGamesState('building', new Date(started).toISOString(), Date.now()), 'building')
})

test('deriveGamesState - building >= 10m is games_stalled', () => {
  const started = Date.now() - 10 * 60 * 1000
  assert.equal(deriveGamesState('building', new Date(started).toISOString(), Date.now()), 'games_stalled')
})

test('deriveGamesState - building just under the 10m boundary', () => {
  // `now` is read ONCE and passed to both sides. It used to call Date.now()
  // twice -- once to build `started` at 1ms under the boundary, once as the
  // comparison instant -- so any millisecond of scheduling jitter between the
  // two pushed the elapsed time to exactly 10m and the assertion flipped to
  // 'games_stalled'. It passed in isolation and failed intermittently under the
  // full parallel suite, which is the worst possible failure mode: a red run
  // that looks like a real defect and vanishes on re-run. The 1ms boundary is
  // the point of the test, so the fix is to freeze the clock, not to widen it.
  const now = Date.now()
  const started = now - (10 * 60 * 1000 - 1)
  assert.equal(deriveGamesState('building', new Date(started).toISOString(), now), 'building')
})

// HIGH 1b (review fix): 'pending' must share 'building's staleness branch, or a dead self-trigger
// leaves the row at 'pending' forever -- never stalled, never terminal.
test('deriveGamesState - pending, no timestamp yet, is not stale', () => {
  assert.equal(deriveGamesState('pending', null, Date.now()), 'building')
  assert.equal(deriveGamesState('pending', undefined, Date.now()), 'building')
})

test('deriveGamesState - pending < 10m', () => {
  const started = Date.now() - 9 * 60 * 1000
  assert.equal(deriveGamesState('pending', new Date(started).toISOString(), Date.now()), 'building')
})

test('deriveGamesState - pending >= 10m is games_stalled', () => {
  const started = Date.now() - 10 * 60 * 1000
  assert.equal(deriveGamesState('pending', new Date(started).toISOString(), Date.now()), 'games_stalled')
})

test('deriveGamesState - ready', () => {
  const started = Date.now() - 20 * 60 * 1000
  assert.equal(deriveGamesState('ready', new Date(started).toISOString(), Date.now()), 'games_ready')
})

test('deriveGamesState - partial', () => {
  assert.equal(deriveGamesState('partial', new Date().toISOString(), Date.now()), 'games_partial')
})

test('deriveGamesState - failed', () => {
  assert.equal(deriveGamesState('failed', new Date().toISOString(), Date.now()), 'games_failed')
})

// --- getGamesMessage ----------------------------------------------------

test('getGamesMessage - covers every state with non-empty copy except not_attempted', () => {
  assert.equal(getGamesMessage('not_attempted'), '')
  assert.notEqual(getGamesMessage('building'), '')
  assert.notEqual(getGamesMessage('games_ready'), '')
  assert.notEqual(getGamesMessage('games_partial'), '')
  assert.notEqual(getGamesMessage('games_failed'), '')
  assert.notEqual(getGamesMessage('games_stalled'), '')
})

// MED :501-503 (review fix): 'games_ready' means the crossword committed -- Connections only ever
// proposes drafts, so the copy must say so and must never claim Connections itself is playable.
test('getGamesMessage - games_ready with no Connections groups drafted', () => {
  assert.equal(getGamesMessage('games_ready'), 'Crossword ready.')
  assert.equal(getGamesMessage('games_ready', 0), 'Crossword ready.')
})

test('getGamesMessage - games_ready with Connections groups drafted names the count and says not yet playable', () => {
  const msg = getGamesMessage('games_ready', 3)
  assert.match(msg, /3 Connections groups/)
  assert.match(msg, /not yet playable/)
})

test('getGamesMessage - games_ready singular group wording', () => {
  const msg = getGamesMessage('games_ready', 1)
  assert.match(msg, /1 Connections group /)
  assert.doesNotMatch(msg, /1 Connections groups/)
})

// --- isPipelineTerminal ---------------------------------------------------

test('isPipelineTerminal - not_attempted counts as terminal when job is terminal', () => {
  assert.equal(isPipelineTerminal('ready', 'not_attempted'), true)
  assert.equal(isPipelineTerminal('failed', 'not_attempted'), true)
  assert.equal(isPipelineTerminal('stalled', 'not_attempted'), true)
  assert.equal(isPipelineTerminal('queued_stale', 'not_attempted'), true)
})

test('isPipelineTerminal - job not yet terminal blocks overall terminal regardless of games state', () => {
  assert.equal(isPipelineTerminal('working', 'not_attempted'), false)
  assert.equal(isPipelineTerminal('working', 'games_ready'), false)
  assert.equal(isPipelineTerminal('queued', 'games_failed'), false)
})

test('isPipelineTerminal - job terminal but games stage still active blocks overall terminal', () => {
  assert.equal(isPipelineTerminal('ready', 'building'), false)
})

test('isPipelineTerminal - job terminal and games terminal (ready/partial/failed/stalled)', () => {
  assert.equal(isPipelineTerminal('ready', 'games_ready'), true)
  assert.equal(isPipelineTerminal('ready', 'games_partial'), true)
  assert.equal(isPipelineTerminal('ready', 'games_failed'), true)
  assert.equal(isPipelineTerminal('ready', 'games_stalled'), true)
})
