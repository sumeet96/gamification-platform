import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  QUIZ_SERVE_BUCKET_MS,
  QUIZ_SERVE_TTL_SECONDS,
  computeQuizServeBucket,
} from '../lib/quiz-serve-anchor.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

test('quiz answers require a server-issued serve nonce in database mode', () => {
  const source = read('app/api/answer/route.ts')
  assert.match(source, /serve_nonce/)
  assert.match(source, /resolveQuizServeAnchor/)
  assert.match(source, /commitQuizAnswer/)
})

test('quiz serve endpoint validates the active release and reports bucket conflicts', () => {
  const source = read('app/api/questions/serve/route.ts')
  assert.match(source, /issueQuizServeAnchor/)
  assert.match(source, /recently-served/)
  assert.match(source, /serveNonce/)
})

test('quiz markers live for 24 hours while repeat serves use five-minute buckets', () => {
  assert.equal(QUIZ_SERVE_TTL_SECONDS, 24 * 60 * 60)
  assert.equal(QUIZ_SERVE_BUCKET_MS, 5 * 60 * 1000)
  assert.equal(
    computeQuizServeBucket(Date.parse('2026-09-24T10:07:30.000Z')),
    '2026-09-24T10:05'
  )
})

test('migration serializes marker supply without client session or round authority', () => {
  const source = read('db/045_quiz_serve_anchor.sql')
  assert.match(
    source,
    /unique \(student_id, course_id, content_item_id, serve_bucket\)/
  )
  assert.match(source, /for update/)
  assert.match(source, /consumed_event_id/)
  assert.match(source, /quiz_serve_anchors_one_open_uidx/)
  assert.match(source, /where consumed_event_id is null and invalidated_at is null/)
})

test('quiz marker redemption is linked to one atomic database function', () => {
  const helper = read('lib/quiz-serve-anchor.ts')
  const migration = read('db/045_quiz_serve_anchor.sql')
  assert.match(helper, /commit_quiz_answer/)
  assert.match(migration, /unique \(student_id, course_id, content_item_id, serve_bucket\)/)
  assert.doesNotMatch(migration, /unique \([^)]*session_id|unique \([^)]*client_round/)
})

test('new serves require the current active release; redemption validates the pinned published release', () => {
  const helper = read('lib/quiz-serve-anchor.ts')
  const migration = read('db/045_quiz_serve_anchor.sql')
  assert.match(helper, /ci\.content_release_id = cr\.id/)
  assert.match(helper, /cr\.id = c\.active_content_release_id/)
  assert.match(helper, /cr\.published_at is not null/)
  assert.match(migration, /ci\.content_release_id = cr\.id/)
  assert.match(migration, /cr\.id = v_anchor\.content_release_id/)
  assert.doesNotMatch(migration, /join courses c/)
})

test('research fields are server-derived in the atomic commit', () => {
  const route = read('app/api/answer/route.ts')
  const serve = read('app/api/questions/serve/route.ts')
  const migration = read('db/045_quiz_serve_anchor.sql')
  assert.doesNotMatch(route, /body\.lever|body\.time_limit/)
  assert.match(serve, /getCurrentStudentArmResult/)
  assert.match(serve, /resolveRoundTimeLimit\(lever, timeDose, \[\], 'item'\)/)
  assert.doesNotMatch(serve, /resolveRoundLeverTimeLimit/)
  assert.match(migration, /v_lever := v_anchor\.lever/)
  assert.match(migration, /clock_timestamp\(\) - v_anchor\.served_at/)
  assert.match(migration, /sum\(e\.points_delta\)/)
  assert.doesNotMatch(migration, /p_lever|p_time_taken_ms|p_round_net_before/)
})

test('time-tight deadline is snapshotted at serve and enforced inside the commit transaction', () => {
  const helper = read('lib/quiz-serve-anchor.ts')
  const migration = read('db/045_quiz_serve_anchor.sql')
  assert.match(helper, /deadline_at, expires_at/)
  assert.match(helper, /now\(\) \+ make_interval\(secs => \$\{params\.timeLimit\}\)/)
  assert.match(migration, /v_anchor\.deadline_at is null or clock_timestamp\(\) <= v_anchor\.deadline_at/)
  assert.match(migration, /v_time_limit := v_anchor\.time_limit/)
})

test('serve snapshot uses the same content_items difficulty column as the question pool', () => {
  const helper = read('lib/quiz-serve-anchor.ts')
  const questions = read('app/api/questions/route.ts')
  const difficultyMigration = read('db/006_add_content_item_difficulty.sql')
  assert.match(helper, /ci\.difficulty/)
  assert.match(questions, /ci\.difficulty/)
  assert.match(difficultyMigration, /add column if not exists difficulty int/)
})
