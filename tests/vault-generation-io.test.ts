import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizePage,
  insertClusterOutput,
  generateWithRetry,
} from '../lib/vault-generation-io.ts'

// ---------------------------------------------------------------------------------------------
// normalizePage
// ---------------------------------------------------------------------------------------------

test('normalizePage accepts a positive integer', () => {
  assert.equal(normalizePage(4), 4)
})

test('normalizePage accepts a numeric string', () => {
  assert.equal(normalizePage('4'), 4)
})

test('normalizePage rejects a non-numeric string', () => {
  assert.equal(normalizePage('Slide 4'), undefined)
})

test('normalizePage rejects a float, zero, and negatives', () => {
  assert.equal(normalizePage(4.5), undefined)
  assert.equal(normalizePage(0), undefined)
  assert.equal(normalizePage(-1), undefined)
})

test('normalizePage rejects a value too large for Postgres int4', () => {
  assert.equal(normalizePage(1e12), undefined)
  assert.equal(normalizePage(2147483647), 2147483647, 'the boundary itself is still valid')
})

test('normalizePage rejects non-numeric types outright', () => {
  assert.equal(normalizePage(null), undefined)
  assert.equal(normalizePage(undefined), undefined)
  assert.equal(normalizePage({}), undefined)
})

// ---------------------------------------------------------------------------------------------
// insertClusterOutput -- a hand-rolled fake DbClient, same style as tests/generation-store.test.ts,
// to exercise the real INSERT-shaped control flow without a database.
// ---------------------------------------------------------------------------------------------

function fakeClient() {
  const calls: { sql: string; params: unknown[] }[] = []
  return {
    calls,
    query: async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params })
      return { rows: [] }
    },
  }
}

const validQuestion = (overrides: Record<string, unknown> = {}) => ({
  prompt: 'What does gamification primarily apply to a task?',
  options: ['Game mechanics', 'Spreadsheet formulas', 'Legal contracts', 'Weather patterns'],
  answer: 0,
  difficulty: 3,
  locator: 'note/one',
  ...overrides,
})

test('insertClusterOutput inserts a passing MCQ with the given subject and returns its id', async () => {
  const client = fakeClient()
  const ids = await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion()],
    terms: [],
  }, 'gemini-3.7-flash')
  assert.equal(ids.length, 1)
  assert.equal(client.calls.length, 1)
  const [{ sql, params }] = client.calls
  assert.match(sql, /INSERT INTO content_items/)
  assert.match(sql, /kind, stem, options, answer, page, locator, source_excerpt/)
  assert.equal(params[1], 'src_1', 'source_id')
  assert.equal(params[2], 'DT2026', 'subject')
  assert.equal(params[3], 'mcq')
  assert.equal(params[0], ids[0], 'the returned id is the one actually inserted')
})

test('insertClusterOutput records the given generator model on both an MCQ and a term row', async () => {
  const client = fakeClient()
  await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion()],
    terms: [{ term: 'Gamification', clue: 'use of game mechanics', locator: 'note/one' }],
  }, 'gemini-3.5-flash-lite')
  assert.equal(client.calls.length, 2)
  for (const { sql, params } of client.calls) {
    assert.match(sql, /generator_model/, 'the column must be in the INSERT')
    assert.equal(params.at(-1), 'gemini-3.5-flash-lite', 'the model is the last bound param, right before created_at/NOW()')
  }
})

test('insertClusterOutput writes NULL, not a guess, when the caller passes no model', async () => {
  const client = fakeClient()
  await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion()],
    terms: [],
  }, null)
  const [{ params }] = client.calls
  assert.equal(params.at(-1), null)
})

test('insertClusterOutput drops an MCQ that fails validateQuestions and does not insert it', async () => {
  const client = fakeClient()
  // Self-containment leak ("the slide") is rejected by validateQuestions' checks.
  const ids = await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion({ prompt: 'What does the slide show about gamification?' })],
    terms: [],
  }, 'gemini-3.7-flash')
  assert.deepEqual(ids, [])
  assert.equal(client.calls.length, 0)
})

test('insertClusterOutput normalises a malformed page rather than dropping the item', async () => {
  const client = fakeClient()
  await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion({ page: 'Slide 4' })],
    terms: [],
  }, 'gemini-3.7-flash')
  const [{ params }] = client.calls
  // page is param index 7 in the MCQ insert's column list (id, source_id, subject, kind, stem,
  // options, answer, page, ...).
  assert.equal(params[7], null, 'an unusable page degrades to NULL, the insert still happens')
})

test('insertClusterOutput inserts a term, mapping gloss to clue when clue is absent', async () => {
  const client = fakeClient()
  const ids = await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [],
    terms: [{ term: 'Gamification', gloss: 'use of game mechanics', locator: 'note/one' }],
  }, 'gemini-3.7-flash')
  assert.equal(ids.length, 1)
  const [{ sql, params }] = client.calls
  assert.match(sql, /kind, term, clue, example_sentence/)
  assert.equal(params[3], 'term_definition')
  assert.equal(params[4], 'Gamification')
  assert.equal(params[5], 'use of game mechanics', 'gloss falls back into the clue column')
})

test('insertClusterOutput inserts both questions and terms and returns every id inserted', async () => {
  const client = fakeClient()
  const ids = await insertClusterOutput(client, 'src_1', 'DT2026', {
    questions: [validQuestion()],
    terms: [{ term: 'T', clue: 'a definition', locator: 'note/one' }],
  }, 'gemini-3.7-flash')
  assert.equal(ids.length, 2)
  assert.equal(client.calls.length, 2)
  assert.deepEqual(new Set(ids), new Set([client.calls[0].params[0], client.calls[1].params[0]]))
})

// ---------------------------------------------------------------------------------------------
// generateWithRetry -- sleep is injected so the retry loop runs instantly under test.
// ---------------------------------------------------------------------------------------------

test('generateWithRetry returns the call result immediately on success, no retry', async () => {
  let calls = 0
  const result = await generateWithRetry(async () => { calls++; return 'ok' })
  assert.equal(result, 'ok')
  assert.equal(calls, 1)
})

test('generateWithRetry retries a transient error and succeeds on a later attempt', async () => {
  let calls = 0
  const sleeps: number[] = []
  const result = await generateWithRetry(
    async () => {
      calls++
      if (calls < 3) throw new Error('503 Service Unavailable')
      return 'recovered'
    },
    { sleep: async (ms) => { sleeps.push(ms) } }
  )
  assert.equal(result, 'recovered')
  assert.equal(calls, 3)
  assert.equal(sleeps.length, 2, 'one sleep between each failed attempt and the next')
})

test('generateWithRetry recognises 429/5xx and the transient-keyword messages as retryable', async () => {
  for (const msg of ['429 Too Many Requests', '500 Internal Server Error', '502 Bad Gateway',
                      '503 high demand', '504 Gateway Timeout', 'fetch failed', 'ECONNRESET',
                      'request timeout', 'aborted', 'model is overloaded']) {
    let calls = 0
    const result = await generateWithRetry(
      async () => { calls++; if (calls === 1) throw new Error(msg); return 'ok' },
      { sleep: async () => {} }
    )
    assert.equal(result, 'ok', `expected "${msg}" to be treated as transient`)
    assert.equal(calls, 2)
  }
})

test('generateWithRetry does not retry a non-transient error', async () => {
  let calls = 0
  await assert.rejects(
    generateWithRetry(
      async () => { calls++; throw new Error('400 Bad Request: malformed prompt') },
      { sleep: async () => { throw new Error('must not sleep/retry a non-transient error') } }
    ),
    /400 Bad Request/
  )
  assert.equal(calls, 1)
})

test('generateWithRetry gives up after maxAttempts and throws the last error', async () => {
  let calls = 0
  await assert.rejects(
    generateWithRetry(
      async () => { calls++; throw new Error('503 overloaded') },
      { maxAttempts: 3, sleep: async () => {} }
    ),
    /503 overloaded/
  )
  assert.equal(calls, 3)
})

test('generateWithRetry logs a retry via the injected log function, including the label', async () => {
  const logs: string[] = []
  let calls = 0
  await generateWithRetry(
    async () => { calls++; if (calls === 1) throw new Error('503 busy'); return 'ok' },
    { label: 'Cluster hub/1', sleep: async () => {}, log: (m) => logs.push(m) }
  )
  assert.equal(logs.length, 1)
  assert.match(logs[0], /^Cluster hub\/1: attempt 1 failed/)
})
