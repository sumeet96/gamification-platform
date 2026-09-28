import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  commitWordAnswer,
  resolveWordServeTiming,
} from '../lib/games/word-token-anchor.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

test('word serve timing is fixed from the enrolled arm, independent of round history', () => {
  assert.deepEqual(resolveWordServeTiming('time-tight'), { lever: 'time', timeLimit: 20 })
  assert.deepEqual(resolveWordServeTiming('time-generous'), { lever: 'time', timeLimit: 40 })
  assert.deepEqual(resolveWordServeTiming('time-off'), { lever: 'none', timeLimit: null })
  assert.deepEqual(resolveWordServeTiming(null), { lever: 'none', timeLimit: null })
})

test('word question returns the persisted server time limit and binds resumed tokens to the marker nonce', () => {
  const src = read('app/api/word/question/route.ts')
  assert.match(src, /const serveTiming = resolveWordServeTiming\(armResult\.arm\)/)
  assert.match(src, /timeLimit: chosenAnchor\.timeLimit/)
  assert.match(src, /anchor\.nonce,/)
  assert.match(src, /remainingTimeSeconds: anchor\.remainingTimeSeconds/)
})

test('word answer delegates the nonce-bound deadline decision to the atomic DB commit', () => {
  const src = read('app/api/word/answer/route.ts')
  assert.match(src, /commitWordAnswer\(sql, \{[\s\S]*nonce: tokenPayload\.nonce/)
  assert.doesNotMatch(src, /body\.time_limit|body\.time_taken_ms/)
  assert.doesNotMatch(src, /resolveRoundLeverTimeLimit/)
})

test('migration stores a marker deadline and checks replay before the clock cutoff under a row lock', () => {
  const src = read('db/047_word_timer_deadline.sql')
  assert.match(src, /add column if not exists answer_deadline_at timestamptz/i)
  assert.match(src, /from events s[\s\S]*for update/i)
  const replay = src.indexOf("'replay'::text")
  const expiry = src.indexOf('v_marker.answer_expires_at <= clock_timestamp()')
  const deadline = src.indexOf('v_marker.answer_deadline_at is null or clock_timestamp() <= v_marker.answer_deadline_at')
  assert.ok(replay !== -1 && expiry !== -1 && deadline !== -1)
  assert.ok(replay < expiry, 'a committed retry must return its stored result even after marker expiry')
  assert.match(src, /v_correct := p_answer_correct[\s\S]*v_marker\.answer_deadline_at/)
  assert.match(src, /v_time_taken_ms :=[\s\S]*clock_timestamp\(\) - v_marker\.created_at/)
})

test('time-off markers have a 24-hour lifecycle but cannot be selectively omitted', () => {
  const helper = read('lib/games/word-token-anchor.ts')
  const migration = read('db/047_word_timer_deadline.sql')
  const recovery = read('db/050_word_one_open_attempt.sql')
  const token = read('lib/auth/board-token.ts')
  assert.match(helper, /clock_timestamp\(\) \+ interval '24 hours'/)
  assert.match(migration, /events_word_one_open_marker_uidx/)
  assert.match(recovery, /on events \(student_id, course_id, game_type\)/)
  assert.match(recovery, /s\.lever in \('time', 'none'\)/)
  assert.match(recovery, /v_marker\.lever = 'none' and v_marker\.answer_expires_at > clock_timestamp\(\)/)
  assert.match(recovery, /never permits selective omission/)
  assert.match(migration, /answer_consumed_at is null[\s\S]*answer_invalidated_at is null/)
  assert.match(token, /const expiresAt = payload\.exp \?\? payload\.iat \+ BOARD_TOKEN_TTL_SECONDS/)
})

test('an elapsed pending timer is finalized under a marker lock before another item can issue', () => {
  const route = read('app/api/word/question/route.ts')
  const migration = read('db/050_word_one_open_attempt.sql')
  assert.match(route, /expireElapsedWordAttempt/)
  assert.match(route, /wrongPoints,/)
  assert.match(migration, /limit 1\s+for update/i)
  assert.match(migration, /v_marker\.answer_deadline_at > clock_timestamp\(\)/)
  assert.match(migration, /is_correct, points_delta[\s\S]*false, p_wrong_points/)
  assert.match(migration, /answer_consumed_at = clock_timestamp\(\)/)
})

test('word question sends an expired time-off attempt through the atomic finalizer, never invalidation', () => {
  const route = read('app/api/word/question/route.ts')
  const helper = read('lib/games/word-token-anchor.ts')
  assert.match(route, /if \(anchor\.expired \|\| \(anchor\.lever === 'time'/)
  assert.match(route, /expireElapsedWordAttempt/)
  assert.doesNotMatch(route, /invalidateExpiredWordServeAnchors/)
  assert.doesNotMatch(helper, /invalidateExpiredWordServeAnchors/)
})

test('mismatching client student identity is rejected, never anonymized', () => {
  const src = read('app/api/word/answer/route.ts')
  assert.match(src, /clientStudentId && clientStudentId !== student\.id[\s\S]*student session changed/)
  assert.doesNotMatch(src, /preserving the event anonymously|studentIdForInsert = null/)
})

test('commitWordAnswer maps inserted/replay/invalid function results', async () => {
  const params = {
    nonce: 'nonce-1', actorKey: 'student-1', courseId: '7',
    itemId: 'item-1', submittedText: 'term',
    mode: 'normal', difficultyLevel: null, answerCorrect: true,
    correctPoints: 10, wrongPoints: -5,
  }
  const fakeSql = (rows: unknown[]) => (async () => rows) as unknown as Parameters<typeof commitWordAnswer>[0]
  assert.deepEqual(await commitWordAnswer(fakeSql([{ outcome: 'inserted', is_correct: false, points_delta: -5, net_after: 7 }]), params), {
    outcome: 'inserted', isCorrect: false, pointsDelta: -5, netAfter: 7,
  })
  assert.deepEqual(await commitWordAnswer(fakeSql([{ outcome: 'replay', is_correct: true, points_delta: 10, net_after: 22 }]), params), {
    outcome: 'replay', isCorrect: true, pointsDelta: 10, netAfter: 22,
  })
  assert.deepEqual(await commitWordAnswer(fakeSql([{ outcome: 'invalid', is_correct: null, points_delta: null, net_after: null }]), params), {
    outcome: 'invalid', isCorrect: null, pointsDelta: null, netAfter: null,
  })
})
