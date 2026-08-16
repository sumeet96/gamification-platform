import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deriveJobState, getJobMessage, isJobTerminal } from '../lib/instructor/upload-status.ts'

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
