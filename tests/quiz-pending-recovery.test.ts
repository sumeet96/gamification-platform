import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { loadPendingQuizServeAnchor } from '../lib/quiz-serve-anchor.ts'

test('pending quiz recovery returns the anchored question without its answer', async () => {
  const sql = async () => [{
    nonce: 'old-nonce', content_item_id: 'old-item', game_type: 'quiz-normal',
    time_limit: 30, remaining_time_seconds: 9, expired: false,
    stem: 'Old release question?', options: ['A', 'B'], difficulty: null, topic: null,
    answer_index: 1,
  }]
  const result = await loadPendingQuizServeAnchor(sql, 'student-1', '8')
  assert.equal(result.outcome, 'found')
  if (result.outcome !== 'found') return
  assert.equal(result.anchor.nonce, 'old-nonce')
  assert.equal(result.anchor.remainingTimeSeconds, 9)
  assert.deepEqual(result.anchor.question.options, ['A', 'B'])
  assert.equal(JSON.stringify(result).includes('answer_index'), false)
})

test('a quiz enrollment has one open item and expired pending items score wrong', () => {
  const migration = readFileSync('db/049_quiz_pending_recovery.sql', 'utf8')
  const route = readFileSync('app/api/questions/serve/route.ts', 'utf8')
  assert.match(migration, /on quiz_serve_anchors \(student_id, course_id\)/)
  assert.match(migration, /consumed_event_id is null and invalidated_at is null/)
  assert.match(migration, /v_anchor\.expires_at <= clock_timestamp\(\) and p_selected is not null/)
  assert.match(route, /loadPendingQuizServeAnchor/)
  assert.match(route, /selected: null/)
  assert.ok(route.indexOf('const recovery = await resumeOrClosePending()') < route.indexOf('const issued = await issueQuizServeAnchor'))
})
