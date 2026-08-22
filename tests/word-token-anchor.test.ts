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

const params = { studentId: 's_1', itemId: 'item_1', gameType: 'choose-word', ttlSeconds: 1800 }

test('resolveWordTokenAnchor: a matching row maps id/nonce/createdAtIat', async () => {
  const sql = fakeSql([{ id: 42, nonce: 'nonce-a', created_at_iat: 1700000000.4 }])
  const result = await resolveWordTokenAnchor(sql, params)
  assert.deepEqual(result, { id: '42', nonce: 'nonce-a', createdAtIat: 1700000000 })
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

test('resolveWordTokenAnchor: interpolates gameType, studentId, itemId, ttlSeconds -- in that order', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ id: 1, nonce: 'n', created_at_iat: 1700000000 }], (values) => {
    seenValues = values
  })
  await resolveWordTokenAnchor(sql, params)
  assert.deepEqual(seenValues, ['choose-word', 's_1', 'item_1', 1800])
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
}

test('insertServeMarker: a returned row means this call won the supply race -- "inserted"', async () => {
  const sql = fakeSql([{ question_id: 'nonce-a' }])
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome, 'inserted')
})

// THE zero-rows path: ON CONFLICT DO NOTHING returns no rows when a
// concurrent GET already holds the supply for this (student, item, game
// type, bucket) key -- this is what tells the caller to re-read the anchor
// instead of trusting its own just-minted candidate nonce.
test('insertServeMarker: zero rows returned means a concurrent GET already won -- "conflict"', async () => {
  const sql = fakeSql([])
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome, 'conflict')
})

test('insertServeMarker: a query error is "error", never conflated with "conflict"', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof insertServeMarker>[0]
  const outcome = await insertServeMarker(sql, markerParams)
  assert.equal(outcome, 'error')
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
  ])
})

// insertServeMarker's ON CONFLICT target must name db/035's
// events_serve_bucket_uidx by the EXACT SAME predicate -- same discipline as
// tests/answer-round-dedupe.test.ts's identical check for word/answer's
// events_answer_nonce_uidx target: a mismatch here (a stray space, a
// reordered column, a missing NOT NULL clause) is exactly the class of bug
// that makes an app deploy 500 outright against a migration it doesn't
// actually match.
test("insertServeMarker: ON CONFLICT target matches db/035's events_serve_bucket_uidx predicate character-for-character", () => {
  const moduleSrc = read('lib/games/word-token-anchor.ts')
  const migrationSrc = read('db/035_add_answer_nonce.sql')

  const conflictMatch = moduleSrc.match(
    /on conflict \(student_id, content_item_id, game_type, serve_bucket\)\s*\n\s*where event_type = 'board_token_issued' and serve_bucket is not null/
  )
  assert.ok(conflictMatch, "insertServeMarker's ON CONFLICT clause must be present verbatim")

  const indexMatch = migrationSrc.match(
    /on events \(student_id, content_item_id, game_type, serve_bucket\)\s*\n\s*where event_type = 'board_token_issued' and serve_bucket is not null/
  )
  assert.ok(indexMatch, 'db/035 must define events_serve_bucket_uidx with this exact predicate')

  const conflictPredicate = conflictMatch[0].replace(/\s+/g, ' ').replace(/^on conflict/, '').trim()
  const indexPredicate = indexMatch[0].replace(/\s+/g, ' ').replace(/^on events/, '').trim()
  assert.equal(conflictPredicate, indexPredicate, 'the ON CONFLICT target and the index definition must be the same predicate')
})
