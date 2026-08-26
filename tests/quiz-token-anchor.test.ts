// Package 2 of the answer-scoring anchor design (docs/architecture/
// answer-scoring-anchor-design.md, "Rule 1 -- the commit resolves its own
// nonce" and "Rule 1b -- constrain the SUPPLY of markers with an index").
//
// Tests for:
// - lib/games/quiz-token-anchor.ts (resolveQuizTokenAnchor, insertQuizServeMarker, computeServeBucket)
// - Token issuance and HMAC verification for quiz
// - Answer scoring write-side rekey and single-use nonce uniqueness
// - Static source-text checks on app/api/answer/route.ts and db/037

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-for-board-token-tests'

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  resolveQuizTokenAnchor,
  insertQuizServeMarker,
  computeServeBucket,
  ITEM_TOKEN_TTL_SECONDS,
  SERVE_BUCKET_MS,
} from '../lib/games/quiz-token-anchor.ts'
import { issueBoardToken, readBoardToken } from '../lib/auth/board-token.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8').replace(/\r\n/g, '\n')

function fakeSql(rows: unknown[], onCall?: (values: unknown[]) => void) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(values)
    return rows
  }) as unknown as Parameters<typeof resolveQuizTokenAnchor>[0]
}

const params = { studentId: 'student_123', itemId: 'mcq_456', gameType: 'quiz-normal', ttlSeconds: 300 }

// ---- resolveQuizTokenAnchor ------------------------------------------------

test('resolveQuizTokenAnchor: matching row maps id, nonce, createdAtIat', async () => {
  const sql = fakeSql([{ id: 101, nonce: 'nonce-quiz-1', created_at_iat: 1724500000.7 }])
  const result = await resolveQuizTokenAnchor(sql, params)
  assert.deepEqual(result, { id: '101', nonce: 'nonce-quiz-1', createdAtIat: 1724500000 })
})

test('resolveQuizTokenAnchor: no eligible marker returns null', async () => {
  const sql = fakeSql([])
  const result = await resolveQuizTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveQuizTokenAnchor: null nonce on returned row returns null', async () => {
  const sql = fakeSql([{ id: 101, nonce: null, created_at_iat: 1724500000 }])
  const result = await resolveQuizTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveQuizTokenAnchor: query error returns null, never throws', async () => {
  const sql = (async () => {
    throw new Error('database connection dropped')
  }) as unknown as Parameters<typeof resolveQuizTokenAnchor>[0]
  const result = await resolveQuizTokenAnchor(sql, params)
  assert.equal(result, null)
})

test('resolveQuizTokenAnchor: interpolates gameType, studentId, itemId, ttlSeconds in exact order', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ id: 1, nonce: 'n', created_at_iat: 1724500000 }], (values) => {
    seenValues = values
  })
  await resolveQuizTokenAnchor(sql, params)
  assert.deepEqual(seenValues, ['quiz-normal', 'student_123', 'mcq_456', 300])
})

// ---- SERVE_BUCKET_MS & computeServeBucket -----------------------------------

test('quiz: SERVE_BUCKET_MS equals ITEM_TOKEN_TTL_SECONDS * 1000', () => {
  assert.equal(SERVE_BUCKET_MS, ITEM_TOKEN_TTL_SECONDS * 1000)
  assert.equal(ITEM_TOKEN_TTL_SECONDS, 300)
})

test('quiz computeServeBucket: floors correctly to 5-minute epoch bucket', () => {
  const nowMs = Date.parse('2026-08-25T10:07:30.000Z')
  assert.equal(computeServeBucket(nowMs), '2026-08-25T10:05')
})

test('quiz computeServeBucket: exact bucket boundary is start of new bucket', () => {
  const nowMs = Date.parse('2026-08-25T10:05:00.000Z')
  assert.equal(computeServeBucket(nowMs), '2026-08-25T10:05')
})

test('quiz computeServeBucket: 1ms before boundary belongs to previous bucket', () => {
  const nowMs = Date.parse('2026-08-25T10:05:00.000Z') - 1
  assert.equal(computeServeBucket(nowMs), '2026-08-25T10:00')
})

// ---- insertQuizServeMarker -------------------------------------------------

const markerParams = {
  sessionId: 'session_abc',
  studentId: 'student_123',
  courseId: 'course_8',
  itemId: 'mcq_456',
  gameType: 'quiz-normal',
  nonce: 'nonce-quiz-1',
  serveBucket: '2026-08-25T10:05',
}

test('insertQuizServeMarker: winning insert returns "inserted"', async () => {
  const sql = fakeSql([{ question_id: 'nonce-quiz-1' }])
  const outcome = await insertQuizServeMarker(sql, markerParams)
  assert.equal(outcome, 'inserted')
})

test('insertQuizServeMarker: ON CONFLICT DO NOTHING returns 0 rows -> "conflict"', async () => {
  const sql = fakeSql([])
  const outcome = await insertQuizServeMarker(sql, markerParams)
  assert.equal(outcome, 'conflict')
})

test('insertQuizServeMarker: query error returns "error", never "conflict"', async () => {
  const sql = (async () => {
    throw new Error('connection timeout')
  }) as unknown as Parameters<typeof insertQuizServeMarker>[0]
  const outcome = await insertQuizServeMarker(sql, markerParams)
  assert.equal(outcome, 'error')
})

test('insertQuizServeMarker: interpolates session, student, course, type, gameType, nonce, item, bucket in order', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ question_id: 'nonce-quiz-1' }], (values) => {
    seenValues = values
  })
  await insertQuizServeMarker(sql, markerParams)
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

test('insertQuizServeMarker: ON CONFLICT target matches db/035 events_serve_bucket_uidx predicate', () => {
  const moduleSrc = read('lib/games/quiz-token-anchor.ts')
  const migrationSrc = read('db/035_add_answer_nonce.sql')

  const conflictMatch = moduleSrc.match(
    /on conflict \(student_id, content_item_id, game_type, serve_bucket\)\s*\n\s*where event_type = 'board_token_issued' and serve_bucket is not null/
  )
  assert.ok(conflictMatch, "insertQuizServeMarker's ON CONFLICT clause must be present verbatim")

  const indexMatch = migrationSrc.match(
    /on events \(student_id, content_item_id, game_type, serve_bucket\)\s*\n\s*where event_type = 'board_token_issued' and serve_bucket is not null/
  )
  assert.ok(indexMatch, 'db/035 must define events_serve_bucket_uidx with this exact predicate')

  const conflictPredicate = conflictMatch[0].replace(/\s+/g, ' ').replace(/^on conflict/, '').trim()
  const indexPredicate = indexMatch[0].replace(/\s+/g, ' ').replace(/^on events/, '').trim()
  assert.equal(conflictPredicate, indexPredicate, 'ON CONFLICT target and index definition must match')
})

// ---- Quiz Token Issuance & Verification -------------------------------------

test('quiz tokens: issueBoardToken creates valid token verifiable by readBoardToken with gameType', () => {
  const token = issueBoardToken(['mcq_456'], 'student_123', true, undefined, 'quiz-normal')
  const payload = readBoardToken(token)
  assert.ok(payload)
  assert.deepEqual(payload!.itemIds, ['mcq_456'])
  assert.equal(payload!.studentId, 'student_123')
  assert.equal(payload!.gameType, 'quiz-normal')
  assert.equal(payload!.difficultyHonored, true)
})

test('quiz tokens: readBoardToken rejects expired token', () => {
  const pastIat = Math.floor(Date.now() / 1000) - 3600 // 1 hour ago (TTL is 30 min)
  const token = issueBoardToken(['mcq_456'], 'student_123', true, undefined, 'quiz-normal', pastIat)
  const payload = readBoardToken(token)
  assert.equal(payload, null)
})

test('quiz tokens: readBoardToken rejects tampered token', () => {
  const token = issueBoardToken(['mcq_456'], 'student_123', true, undefined, 'quiz-normal')
  const tampered = token.slice(0, -4) + 'abcd'
  const payload = readBoardToken(tampered)
  assert.equal(payload, null)
})

// ---- app/api/answer/route.ts Verification ----------------------------------

test('app/api/answer/route.ts: ON CONFLICT target matches db/035 events_answer_nonce_uidx predicate', () => {
  const routeSrc = read('app/api/answer/route.ts')
  const migrationSrc = read('db/035_add_answer_nonce.sql')

  const conflictMatch = routeSrc.match(
    /on conflict \(answer_nonce\) where event_type = 'question_answered' and answer_nonce is not null/
  )
  assert.ok(conflictMatch, "quiz answer insert's ON CONFLICT clause must be present verbatim")

  const indexMatch = migrationSrc.match(
    /on events \(answer_nonce\)\s*\n\s*where event_type = 'question_answered' and answer_nonce is not null/
  )
  assert.ok(indexMatch, 'db/035 must define events_answer_nonce_uidx with this exact predicate')

  const conflictPredicate = conflictMatch[0].replace(/\s+/g, ' ').replace(/^on conflict/, '').trim()
  const indexPredicate = indexMatch[0].replace(/\s+/g, ' ').replace(/^on events/, '').trim()
  assert.equal(conflictPredicate, indexPredicate, 'ON CONFLICT target and index definition must match')
})

test('app/api/answer/route.ts: item id is derived only from verified token payload, never body.item_id', () => {
  const src = read('app/api/answer/route.ts')
  const code = src
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n')
  assert.equal(code.includes('body.item_id'), false, 'body.item_id must never be read in code')
  assert.ok(src.includes('tokenPayload.itemIds'), 'item id must come from verified token payload')
})

test('app/api/answer/route.ts: writes actor_key and answer_nonce without a NOT EXISTS sliding window', () => {
  const src = read('app/api/answer/route.ts')
  const start = src.indexOf('insert into events')
  assert.ok(start !== -1)
  const end = src.indexOf('returning id', start)
  assert.ok(end !== -1)
  const block = src.slice(start, end)
  assert.equal(block.includes('where not exists'), false, 'single-use nonce requires no NOT EXISTS sliding window')
  assert.ok(block.includes('actor_key'), 'must write actor_key on row')
  assert.ok(block.includes('answer_nonce'), 'must write answer_nonce on row')
})

test('app/api/answer/route.ts: conflict resolution uses findCommittedAnswer with anchor.nonce', () => {
  const src = read('app/api/answer/route.ts')
  assert.ok(src.includes("findCommittedAnswer(sql, anchor.nonce, actorKey, 'answer')"))
})

// ---- db/037 Migration Verification -----------------------------------------

test('db/037: drops events_answer_commit_v2_uidx concurrently and is marked as DRAFT', () => {
  const src = read('db/037_drop_events_answer_commit_v2_uidx.sql')
  assert.ok(/NOT YET APPLIED/.test(src), 'must be marked as draft')
  assert.ok(
    /drop index concurrently if exists events_answer_commit_v2_uidx;/i.test(src),
    'must drop events_answer_commit_v2_uidx concurrently'
  )
})
