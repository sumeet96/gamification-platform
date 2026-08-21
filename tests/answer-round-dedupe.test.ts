// Adversarial-review fix, 21 Aug 2026: since commit 4271ea9,
// app/api/word/answer/route.ts and app/api/answer/route.ts can legitimately
// write a `question_answered` row with student_id = null (course_id nulled
// alongside it, db/032's CHECK) when the authenticated student's course
// cannot be resolved -- "preserve anonymously" instead of dropping the row.
// That broke two things that both used to filter on student_id:
//
//   1. app/api/word/question/route.ts's per-round hard exclusion filtered on
//      `student_id = student.id`, so an anonymized row for item X silently
//      dropped out of the WHERE clause and X got re-served in the same round.
//   2. events_answer_commit_uidx (db/008) keys on student_id, so a null-
//      student row and a real-student row for the same (session, round, item)
//      are DIFFERENT keys to it, not duplicates -- re-answering X a second
//      time committed and scored again.
//
// Same testing constraint as tests/connections-tile-exclusion.test.ts and
// tests/item-retirement.test.ts: these route files transitively import
// next/headers (via lib/auth/current-student.ts) and cannot be imported under
// node's native test runner. What this file CAN and does prove without a
// live DB: the exclusion query text no longer keys on student_id, the
// answer-commit inserts carry an application-level NOT EXISTS guard scoped to
// (session_id, round, content_item_id) regardless of student_id, and
// lib/game/answer-commit.ts's findCommittedAnswer (which IS importable, and
// is covered directly in tests/answer-commit.test.ts) no longer requires a
// student_id match to find the winning row on a conflict.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

test('word/question: the per-round "already answered" exclusion no longer filters on student_id', () => {
  const src = read('app/api/word/question/route.ts')
  const start = src.indexOf('select distinct content_item_id')
  assert.ok(start !== -1, 'the per-round exclusion query must still exist')
  const end = src.indexOf('as Array<{ content_item_id: string }>', start)
  assert.ok(end !== -1)
  const block = src.slice(start, end)
  assert.equal(
    block.includes('student_id'),
    false,
    'the per-round exclusion must not key on student_id -- a preserve-anonymously row (student_id null) ' +
      'must still be excluded, and it cannot match a `student_id = student.id` filter'
  )
  assert.ok(block.includes('session_id = ${sessionId}'), 'must still scope to this playthrough')
  assert.ok(block.includes('round = ${round}'), 'must still scope to this round')
  assert.ok(block.includes("game_type = 'choose-word'"), 'must still scope to this game')
})

// The two answer-commit routes: each insert must carry a `where not exists`
// guard, scoped to (session_id, round, content_item_id) with no student_id
// component, so a prior commit under ANY student_id (including null) blocks
// a second commit for the same item in the same round -- defence in depth
// alongside (not a replacement for) db/034's draft index widening.
const ANSWER_COMMIT_ROUTES = [
  { rel: 'app/api/word/answer/route.ts', gameTypeLiteral: "'choose-word'" },
  { rel: 'app/api/answer/route.ts', gameTypeLiteral: '${gameId}' },
]

for (const { rel, gameTypeLiteral } of ANSWER_COMMIT_ROUTES) {
  test(`${rel}: the answer-commit insert carries a session+round+item NOT EXISTS guard with no student_id component`, () => {
    const src = read(rel)
    const start = src.indexOf('insert into events')
    assert.ok(start !== -1, 'the answer-commit insert must still exist')
    const end = src.indexOf('returning id', start)
    assert.ok(end !== -1)
    const block = src.slice(start, end)

    assert.ok(block.includes('where not exists'), 'must add a NOT EXISTS guard ahead of the on conflict arbiter')
    const guardStart = block.indexOf('where not exists')
    const guard = block.slice(guardStart)

    assert.ok(guard.includes("e2.event_type = 'question_answered'"), 'guard must scope to question_answered rows')
    assert.ok(guard.includes(`e2.game_type = ${gameTypeLiteral}`), 'guard must scope to this game type')
    assert.ok(guard.includes('e2.session_id = ${sessionId}'), 'guard must scope to this session')
    assert.ok(guard.includes('e2.round is not distinct from ${round}'), 'guard must scope to this round, null-safe')
    assert.ok(guard.includes('e2.content_item_id = ${itemId}'), 'guard must scope to this item')
    assert.equal(guard.includes('e2.student_id'), false, 'the guard must not filter on student_id -- that is exactly the hole it closes')

    // The existing atomic on-conflict arbiter (against the live
    // events_answer_commit_uidx) must remain untouched -- this guard is
    // additive, not a replacement, until db/034 is applied.
    assert.ok(
      block.includes('on conflict (session_id, round, content_item_id, student_id, boards_completed)'),
      'must keep targeting the LIVE index -- rewriting this before db/034 is applied would break every insert'
    )
  })
}

test('db/034 draft: adds an additive index dropping student_id from the key, does not touch the live index', () => {
  const src = read('db/034_add_answer_commit_session_uidx.sql')
  assert.ok(/NOT YET APPLIED/.test(src), 'must be marked as a draft, not applied')
  assert.ok(
    src.includes('create unique index if not exists events_answer_commit_session_uidx'),
    'must define the new, narrower index'
  )
  assert.ok(
    src.includes('on events (session_id, round, content_item_id, boards_completed)'),
    'the new index must drop student_id from the key'
  )
  assert.equal(
    /drop index/i.test(src),
    false,
    'must not drop the existing events_answer_commit_uidx -- additive only'
  )
})
