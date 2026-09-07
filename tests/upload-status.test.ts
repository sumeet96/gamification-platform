import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  deriveJobState,
  getJobMessage,
  isJobTerminal,
  deriveGamesState,
  getGamesMessage,
  getConnectionsIssueDetail,
  isPipelineTerminal,
} from '../lib/instructor/upload-status.ts'

test('deriveJobState - ready', () => {
  assert.equal(deriveJobState('ready', new Date().toISOString(), Date.now()), 'ready')
})

test('deriveJobState - failed', () => {
  assert.equal(deriveJobState('failed', new Date().toISOString(), Date.now()), 'failed')
})

test('deriveJobState - pending', () => {
  assert.equal(deriveJobState('pending', new Date().toISOString(), Date.now()), 'queued')
})

test('deriveJobState - processing', () => {
  assert.equal(deriveJobState('processing', new Date().toISOString(), Date.now()), 'working')
})

// --- batch_parked --------------------------------------------------------
// A source with an open ('submitted') generation_work_items row is parked in the
// provider's batch queue, not stalled -- same predicate reprocess-claim.ts's
// claimSource uses to refuse a restart (HANDOFF.md), so UI and server cannot drift.

test('deriveJobState - processing, stale, with submitted batch work is batch_parked, not stalled', () => {
  const staleUpdate = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  assert.equal(
    deriveJobState('processing', new Date().toISOString(), Date.now(), staleUpdate, true),
    'batch_parked'
  )
})

test('deriveJobState - processing, stale, without submitted batch work is still stalled', () => {
  const staleUpdate = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  assert.equal(
    deriveJobState('processing', new Date().toISOString(), Date.now(), staleUpdate, false),
    'stalled'
  )
})

test('deriveJobState - processing, fresh, with submitted batch work is batch_parked', () => {
  const freshUpdate = new Date().toISOString()
  assert.equal(
    deriveJobState('processing', new Date().toISOString(), Date.now(), freshUpdate, true),
    'batch_parked'
  )
})

test('deriveJobState - omitting hasSubmittedBatchWork reproduces old behaviour exactly', () => {
  const staleUpdate = new Date(Date.now() - 10 * 60 * 1000).toISOString()
  assert.equal(
    deriveJobState('processing', new Date().toISOString(), Date.now(), staleUpdate),
    'stalled'
  )
  const freshUpdate = new Date().toISOString()
  assert.equal(
    deriveJobState('processing', new Date().toISOString(), Date.now(), freshUpdate),
    'working'
  )
})

test('isJobTerminal - batch_parked is not terminal', () => {
  assert.equal(isJobTerminal('batch_parked'), false)
})

test('getJobMessage - ready', () => {
  assert.equal(getJobMessage('ready', 5), '5 questions ready.')
  assert.equal(getJobMessage('ready', 0), '0 questions generated — the deck may be mostly images.')
})

test('isJobTerminal', () => {
  assert.equal(isJobTerminal('ready'), true)
  assert.equal(isJobTerminal('failed'), true)
  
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

test('deriveGamesState - building is always building', () => {
  assert.equal(deriveGamesState('building', new Date().toISOString(), Date.now()), 'building')
})

test('deriveGamesState - pending is always building', () => {
  assert.equal(deriveGamesState('pending', new Date().toISOString(), Date.now()), 'building')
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

// Fix (7 Sep 2026 report follow-up): games_report.connections' snapshot-missing/draft-error detail
// was reaching sources.games_report but nothing rendered it -- the instructor saw only the generic
// message and went hunting their corpus for what was actually a missing S3 object.
test('getGamesMessage - appends a Connections issue detail when given one', () => {
  const msg = getGamesMessage('games_partial', 0, 'no vault snapshot found at DT-2026/src_x.zip (HTTP 404)')
  assert.match(msg, /Some game boards built/)
  assert.match(msg, /Connections: no vault snapshot found at DT-2026\/src_x\.zip \(HTTP 404\)/)
})

test('getGamesMessage - no detail appended when none is given, or state has no base message', () => {
  assert.equal(getGamesMessage('games_partial', 0, null), 'Some game boards built; others could not be generated from this material.')
  assert.equal(getGamesMessage('not_attempted', 0, 'should never show'), '')
})

// --- getConnectionsIssueDetail --------------------------------------------

test('getConnectionsIssueDetail - surfaces detail for snapshot-missing', () => {
  const report = { connections: { status: 'snapshot-missing', detail: 'no vault snapshot found at X (HTTP 404)' } }
  assert.equal(getConnectionsIssueDetail(report), 'no vault snapshot found at X (HTTP 404)')
})

test('getConnectionsIssueDetail - surfaces detail for draft-error', () => {
  const report = { connections: { status: 'draft-error', detail: 'graph-based drafting failed for X: zip central directory not found' } }
  assert.equal(getConnectionsIssueDetail(report), 'graph-based drafting failed for X: zip central directory not found')
})

test('getConnectionsIssueDetail - null for no-groups and committed (no detail field to show)', () => {
  assert.equal(getConnectionsIssueDetail({ connections: { status: 'no-groups' } }), null)
  assert.equal(getConnectionsIssueDetail({ connections: { status: 'committed', drafted: 3 } }), null)
})

// games_report is jsonb written by a separate process -- a missing/malformed report must never
// crash the page or render "undefined".
test('getConnectionsIssueDetail - null for missing/malformed report without throwing', () => {
  assert.equal(getConnectionsIssueDetail(null), null)
  assert.equal(getConnectionsIssueDetail(undefined), null)
  assert.equal(getConnectionsIssueDetail({}), null)
  assert.equal(getConnectionsIssueDetail({ connections: null }), null)
  assert.equal(getConnectionsIssueDetail({ connections: 'not an object' }), null)
  assert.equal(getConnectionsIssueDetail({ connections: { status: 'draft-error', detail: 42 } }), null)
  assert.equal(getConnectionsIssueDetail('not even an object'), null)
})

// --- isPipelineTerminal ---------------------------------------------------

test('isPipelineTerminal - not_attempted counts as terminal when job is terminal', () => {
  assert.equal(isPipelineTerminal('ready', 'not_attempted'), true)
  assert.equal(isPipelineTerminal('failed', 'not_attempted'), true)
})

test('isPipelineTerminal - job not yet terminal blocks overall terminal regardless of games state', () => {
  assert.equal(isPipelineTerminal('working', 'not_attempted'), false)
  assert.equal(isPipelineTerminal('working', 'games_ready'), false)
  assert.equal(isPipelineTerminal('queued', 'games_failed'), false)
})

test('isPipelineTerminal - job terminal but games stage still active blocks overall terminal', () => {
  assert.equal(isPipelineTerminal('ready', 'building'), false)
})

test('isPipelineTerminal - job terminal and games terminal', () => {
  assert.equal(isPipelineTerminal('ready', 'games_ready'), true)
  assert.equal(isPipelineTerminal('ready', 'games_partial'), true)
  assert.equal(isPipelineTerminal('ready', 'games_failed'), true)
})
