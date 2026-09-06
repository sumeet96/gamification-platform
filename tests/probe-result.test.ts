// Covers scripts/lib/probe-result.mjs -- the pure pass/fail and retry logic behind
// scripts/check-deployed-secrets.mjs. No network: this only checks the decision given a
// (simulated) probe outcome, never makes a real request.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_PROBE_ATTEMPTS, shouldRetry, probePassed, allProbesPassed } from '../scripts/lib/probe-result.mjs'

test('shouldRetry: retries when there was no response and attempts remain', () => {
  assert.equal(shouldRetry(1, false), true)
  assert.equal(shouldRetry(MAX_PROBE_ATTEMPTS - 1, false), true)
})

test('shouldRetry: stops once MAX_PROBE_ATTEMPTS is reached, even with no response', () => {
  assert.equal(shouldRetry(MAX_PROBE_ATTEMPTS, false), false)
})

test('shouldRetry: never retries a real response, even on the first attempt', () => {
  // A genuine HTTP status -- even one that turns out to mismatch the expectation -- is a real
  // result and must be reported immediately, not retried into hiding a real regression.
  assert.equal(shouldRetry(1, true), false)
})

test('probePassed: true when actual status matches expected', () => {
  assert.equal(probePassed(401, 401), true)
  assert.equal(probePassed(200, 200), true)
})

test('probePassed: false on any mismatch, including a plausible-looking one', () => {
  assert.equal(probePassed(401, 200), false)
  assert.equal(probePassed(404, 401), false)
})

test('probePassed: false when there was no status at all', () => {
  assert.equal(probePassed(200, null), false)
})

test('allProbesPassed: true only when every probe passed', () => {
  assert.equal(allProbesPassed([{ pass: true }, { pass: true }]), true)
})

test('allProbesPassed: false if any single probe failed', () => {
  assert.equal(allProbesPassed([{ pass: true }, { pass: false }, { pass: true }]), false)
})

test('allProbesPassed: false for an empty result set (nothing was actually checked)', () => {
  assert.equal(allProbesPassed([]), false)
})
