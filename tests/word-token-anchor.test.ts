// Package 1, revision 3 of the answer-scoring anchor design (docs/architecture/
// answer-scoring-anchor-design.md, "Rule 1 -- the commit resolves its own
// nonce" and "Rule 1b -- constrain the SUPPLY of markers with an index").
// lib/games/word-token-anchor.ts's resolveWordTokenAnchor is the ONE query
// both app/api/word/answer/route.ts (fail-closed, the write-side rekey) and
// app/api/word/question/route.ts (fail-open, serve-side re-issue) run --
// covered here with a fake `sql` so the query's own shape (which params get
// interpolated, in what order) and the row-mapping/error-handling contract
// are pinned without a live DB, same pattern as tests/answer-commit.test.ts's
// fakeSql. computeServeBucket (pure) and insertServeMarker (resolve-or-insert,
// also fake-`sql`-driven) are revision 3's own additions, closing the
// "marker banking" hole revision 2 left open -- see this repo's
// docs/architecture/answer-scoring-anchor-design.md for the full argument.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  resolveWordTokenAnchor,
  insertServeMarker,
  loadPendingWordServeAnchor,
  expireElapsedWordAttempt,
  computeServeBucket,
  ITEM_TOKEN_TTL_SECONDS,
  SERVE_BUCKET_MS,
} from '../lib/games/word-token-anchor.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

function fakeSql(rows: unknown[], onCall?: (values: unknown[]) => void) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(values)
    return rows
  }) as unknown as Parameters<typeof resolveWordTokenAnchor>[0]
}

const params = { studentId: 's_1', itemId: 'item_1', gameType: 'choose-word' }

test('resolveWordTokenAnchor: a matching row maps id/nonce/createdAtIat', async () => {
  const sql = fakeSql([{
    id: 42, nonce: 'nonce-a', created_at_iat: 1700000000.4, lever: 'time', time_limit: 10,
    answer_deadline_at: '2026-09-24T10:00:10Z', answer_expires_at: '2026-09-24T10:05:00Z',
  }])
  const result = await resolveWordTokenAnchor(sql, params)
  assert.deepEqual(result, {
    id: '42', nonce: 'nonce-a', createdAtIat: 1700000000, lever: 'time', timeLimit: 10,
    deadlineAtMs: Date.parse('2026-09-24T10:00:10Z'), expiresAtMs: Date.parse('2026-09-24T10:05:00Z'),
  })
})

test('resolveWordTokenAnchor: no eligible marker -> null', async () => {
  const sql = fakeSql([])
  const result = await resolveWordTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveWordTokenAnchor: a null nonce on the returned row -> null, never a half-formed anchor', async () => {
  const sql = fakeSql([{ id: 42, nonce: null, created_at_iat: 1700000000 }])
  const result = await resolveWordTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveWordTokenAnchor: a query error -> null, never throws', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof resolveWordTokenAnchor>[0]
  const result = await resolveWordTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveWordTokenAnchor: interpolates gameType, studentId and itemId only', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{
    id: 1, nonce: 'n', created_at_iat: 1700000000, lever: 'none', time_limit: null,
    answer_deadline_at: null, answer_expires_at: '2026-09-25T10:00:00Z',
  }], (values) => {
    seenValues = values
  })
  await resolveWordTokenAnchor(sql, params)
  assert.deepEqual(seenValues, ['choose-word', 's_1', 'item_1'])
})

// Revision 3 (Rule 1b): the bucket width must equal the item token TTL, in
// the SAME unit -- ITEM_TOKEN_TTL_SECONDS is seconds, SERVE_BUCKET_MS is
// milliseconds. A mismatch here would silently reopen the "two live
// un-redeemed markers straddling a boundary" double-scoring hole the design
// doc's "Bucket width must be >= TTL" section warns about.
test('SERVE_BUCKET_MS equals ITEM_TOKEN_TTL_SECONDS converted to milliseconds', () => {
  assert.equal(SERVE_BUCKET_MS, ITEM_TOKEN_TTL_SECONDS * 1000)
})

// Pure bucket computation (design doc, "serve_bucket is computed in
// TypeScript, never SQL"): computeServeBucket must be deterministic given a
// fixed instant, and must floor to a SERVE_BUCKET_MS-wide slot aligned to the
// Unix epoch -- never call the real system clock inside a test.
test('computeServeBucket: floors to the start of its own bucket', () => {
  // 2026-08-22T10:07:30.000Z falls inside the [10:05, 10:10) bucket.
  const nowMs = Date.parse('2026-08-22T10:07:30.000Z')
  assert.equal(computeServeBucket(nowMs), '2026-08-22T10:05')
})

test('computeServeBucket: the exact boundary instant belongs to the bucket it starts', () => {
  const nowMs = Date.parse('2026-08-22T10:05:00.000Z')
  assert.equal(computeServeBucket(nowMs), '2026-08-22T10:05')
})

test('computeServeBucket: one millisecond before a boundary is still the PREVIOUS bucket', () => {
  const nowMs = Date.parse('2026-08-22T10:05:00.000Z') - 1
  assert.equal(computeServeBucket(nowMs), '2026-08-22T10:00')
})

test('computeServeBucket: two instants in the same bucket produce the same string', () => {
  const a = computeServeBucket(Date.parse('2026-08-22T10:05:00.001Z'))
  const b = computeServeBucket(Date.parse('2026-08-22T10:09:59.999Z'))
  assert.equal(a, b)
})

// insertServeMarker (Rule 1b's resolve-or-insert): fakeSql here returns rows
// (or throws) exactly like the anchor tests above, so the three-way outcome
// classification is pinned without a live DB.
const markerParams = {
  sessionId: 'sess_1',
  studentId: 's_1',
  courseId: 'course_1',
  itemId: 'item_1',
  gameType: 'choose-word',
  nonce: 'nonce-a',
  serveBucket: '2026-08-22T10:05',
  round: 2,
  lever: 'time' as const,
  timeLimit: 10,
}

test('insertServeMarker: a returned row means this call won the supply race -- "inserted"', async () => {
  const sql = fakeSql([{
    id: 42, nonce: 'nonce-a', created_at_iat: 1700000000, lever: 'time', time_limit: 10,
    answer_deadline_at: '2026-09-24T10:00:10Z', answer_expires_at: '2026-09-24T10:05:00Z',
  }])
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome.outcome, 'inserted')
})

// THE zero-rows path: ON CONFLICT DO NOTHING returns no rows when a
// concurrent GET already holds the supply for this (student, item, game
// type, bucket) key -- this is what tells the caller to re-read the anchor
// instead of trusting its own just-minted candidate nonce.
test('insertServeMarker: zero rows returned means a concurrent GET already won -- "conflict"', async () => {
  const sql = fakeSql([])
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome.outcome, 'conflict')
})

test('insertServeMarker: a query error is "error", never conflated with "conflict"', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof insertServeMarker>[0]
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome.outcome, 'error')
})

test('insertServeMarker: interpolates session/student/course/type/nonce/item/bucket in the insert order', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ question_id: 'nonce-a' }], (values) => {
    seenValues = values
  })
  await insertServeMarker(sql, markerParams)
  assert.deepEqual(seenValues, [
    markerParams.sessionId,
    markerParams.studentId,
    markerParams.courseId,
    'board_token_issued',
    markerParams.gameType,
    markerParams.nonce,
    markerParams.itemId,
    markerParams.serveBucket,
    markerParams.round,
    markerParams.lever,
    markerParams.timeLimit,
    markerParams.timeLimit,
    markerParams.timeLimit,
    markerParams.timeLimit,
  ])
})

test('loadPendingWordServeAnchor resumes a formerly active published-release item without returning its term', async () => {
  const sql = fakeSql([{
    id: 7, nonce: 'old-nonce', content_item_id: 'old-item', created_at_iat: 1700000000,
    lever: 'time', time_limit: 10, answer_deadline_at: '2026-09-24T10:00:10Z',
    answer_expires_at: '2026-09-24T10:05:00Z', expired: false, remaining_time_seconds: 4,
    clue: 'A definition from the formerly active release', term: 'answer',
    distractors: ['one', 'two', 'three'],
  }])
  const result = await loadPendingWordServeAnchor(sql, 's_1', '8')
  assert.equal(result.outcome, 'found')
  if (result.outcome !== 'found') return
  assert.equal(result.anchor.itemId, 'old-item')
  assert.equal(result.anchor.nonce, 'old-nonce')
  assert.equal(result.anchor.remainingTimeSeconds, 4)
  assert.deepEqual(new Set(result.anchor.question.options), new Set(['answer', 'one', 'two', 'three']))
  assert.equal(JSON.stringify(result).includes('"term"'), false)
})

test('pending recovery query binds only the authenticated enrollment', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([], (values) => { seenValues = values })
  await loadPendingWordServeAnchor(sql, 's_1', '8')
  assert.deepEqual(seenValues, ['s_1', '8'])
})

test('expireElapsedWordAttempt delegates the timeout transition to one database function', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ outcome: 'expired', points_delta: -5, net_after: 10 }], (values) => { seenValues = values })
  assert.deepEqual(await expireElapsedWordAttempt(sql, { studentId: 's_1', courseId: '8', wrongPoints: -5 }), {
    outcome: 'expired', pointsDelta: -5, netAfter: 10,
  })
  assert.deepEqual(seenValues, ['s_1', '8', -5])
})

// insertServeMarker's ON CONFLICT target must name db/035's
// events_serve_bucket_uidx by the EXACT SAME predicate -- same discipline as
// tests/answer-round-dedupe.test.ts's identical check for word/answer's
// events_answer_nonce_uidx target: a mismatch here (a stray space, a
// reordered column, a missing NOT NULL clause) is exactly the class of bug
// that makes an app deploy 500 outright against a migration it doesn't
// actually match.
test('insertServeMarker: conflict handling covers both the bucket and one-open supply indexes', () => {
  const moduleSrc = read('lib/games/word-token-anchor.ts')
  const foundation = read('db/035_add_answer_nonce.sql')
  const deadline = read('db/047_word_timer_deadline.sql')
  assert.match(moduleSrc, /on conflict do nothing/)
  assert.match(foundation, /create unique index[\s\S]*?events_serve_bucket_uidx/i)
  assert.match(deadline, /create unique index[\s\S]*?events_word_one_open_marker_uidx/i)
})
