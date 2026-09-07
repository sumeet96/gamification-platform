// lib/games/db-error-classification.ts -- confirmed live 7 Sep 2026: a transient Neon DNS
// failure (`NeonDbError: Error connecting to database: TypeError: fetch failed`) made
// app/api/questions/route.ts's content_items query throw, and the route reported the same 409
// "not enough mcq items" it uses for genuine pool exhaustion while 52 approved items sat unserved.
// These tests lock in the classification (connection-class vs a real SQL/constraint error) and
// the bounded retry built on top of it.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isConnectionClassError, withConnectionRetry } from '../lib/games/db-error-classification.ts'

function neonConnectionError(): Error {
  // Mirrors the real shape: NeonDbError has no SQLSTATE `.code` for a connection failure, and
  // wraps the underlying fetch TypeError in `.sourceError`.
  const err = new Error('Error connecting to database: TypeError: fetch failed') as Error & { sourceError?: Error }
  err.sourceError = new TypeError('fetch failed')
  return err
}

function neonSqlError(): Error {
  const err = new Error('syntax error at or near "selct"') as Error & { code?: string }
  err.code = '42601' // a real Postgres SQLSTATE -- present only on genuine SQL errors.
  return err
}

test('isConnectionClassError: true for a Neon connection failure with no SQLSTATE code', () => {
  assert.equal(isConnectionClassError(neonConnectionError()), true)
})

test('isConnectionClassError: true for a bare ECONNRESET-style error', () => {
  assert.equal(isConnectionClassError(new Error('read ECONNRESET')), true)
})

test('isConnectionClassError: false for a SQL error carrying a SQLSTATE code', () => {
  assert.equal(isConnectionClassError(neonSqlError()), false)
})

test('isConnectionClassError: false for an unrecognised error shape', () => {
  assert.equal(isConnectionClassError(new Error('something else entirely')), false)
})

test('isConnectionClassError: false for a non-Error throw', () => {
  assert.equal(isConnectionClassError('boom'), false)
  assert.equal(isConnectionClassError(null), false)
  assert.equal(isConnectionClassError(undefined), false)
})

test('withConnectionRetry: succeeds on the 2nd attempt for a connection-class error', async () => {
  let calls = 0
  const sleeps: number[] = []
  const result = await withConnectionRetry(
    async () => {
      calls++
      if (calls === 1) throw neonConnectionError()
      return 'ok'
    },
    { sleep: async (ms) => { sleeps.push(ms) } }
  )
  assert.equal(result, 'ok')
  assert.equal(calls, 2)
  assert.deepEqual(sleeps, [300])
})

test('withConnectionRetry: does not retry a SQL/constraint error -- throws on the first attempt', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      withConnectionRetry(
        async () => {
          calls++
          throw neonSqlError()
        },
        { sleep: async () => { throw new Error('must not sleep/retry a SQL error') } }
      ),
    /syntax error/
  )
  assert.equal(calls, 1)
})

test('withConnectionRetry: gives up after the configured attempts and throws the last error', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      withConnectionRetry(
        async () => {
          calls++
          throw neonConnectionError()
        },
        { attempts: 3, sleep: async () => {} }
      ),
    /fetch failed/
  )
  assert.equal(calls, 3)
})
