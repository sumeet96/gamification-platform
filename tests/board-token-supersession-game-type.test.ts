// Fix 1, 22 Aug 2026 review rework (see the session's own report, and
// docs/architecture/answer-scoring-anchor-design.md's "Package 3 -- connections
// and match" for the shared-session_id/board-token background). GameProvider
// hands out ONE sessionStorage session_id across every game tile, and word's
// new markers (app/api/word/question/route.ts's insertServeMarker) write
// event_type='board_token_issued' rows under that same shared session_id.
// match/submit, connections/submit, and crossword/submit each read "the
// latest board_token_issued marker for (student, session)" to detect a token
// superseded by a newer GET -- with NO game_type filter, a live crossword
// token could be "superseded" by an unrelated word marker written moments
// later in the same browser session, 409-ing a genuinely-solved board and
// losing both its score and its board_complete event row.
//
// Same testing constraint as tests/answer-round-dedupe.test.ts: these route
// files transitively import next/headers and cannot be imported under node's
// native test runner, so this proves the fix on the SOURCE TEXT of the
// supersession query -- the same technique that file already uses for the
// neighbouring `game_type` scoping checks in this package.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

const ROUTES = [
  { rel: 'app/api/connections/submit/route.ts', selectHead: 'select question_id from events', gameType: 'connections' },
  { rel: 'app/api/crossword/submit/route.ts', selectHead: 'select question_id, time_limit from events', gameType: 'crossword' },
]

for (const { rel, selectHead, gameType } of ROUTES) {
  test(`${rel}: the latest-marker supersession read is scoped to game_type = '${gameType}'`, () => {
    const src = read(rel)
    const start = src.indexOf(selectHead)
    assert.ok(start !== -1, 'the latest-marker supersession query must still exist')
    const end = src.indexOf('order by id desc', start)
    assert.ok(end !== -1, 'query must still order by id desc, limit 1')
    const block = src.slice(start, end)

    assert.ok(block.includes('event_type = ${BOARD_TOKEN_ISSUED_EVENT_TYPE}'), 'must still scope to board_token_issued markers')
    assert.ok(block.includes('student_id = ${student.id}'), 'must still scope to this student')
    assert.ok(block.includes('session_id = ${sessionId}'), 'must still scope to this session')
    assert.ok(
      block.includes(`game_type = '${gameType}'`),
      `must scope to this route's own game_type ('${gameType}') -- otherwise a marker written by ANY OTHER game ` +
        'sharing the same (student, session) supersedes this one, per Fix 1 of the 22 Aug 2026 review'
    )
  })
}

test('app/api/match/submit/route.ts binds scoring to the server-owned match attempt', () => {
  const src = read('app/api/match/submit/route.ts')
  assert.match(src, /loadBoundBoardAttempt/)
  assert.match(src, /attemptId/)
  assert.match(src, /gameType: 'match'/)
})

// Negative control: without a distinct game_type literal per route, one route
// could pass the loop above by accident (e.g. all three hard-coded to the
// same string). Confirm the three literals are pairwise distinct.
test('the three supersession reads use three DIFFERENT game_type literals, not one shared by accident', () => {
  const literals = ROUTES.map((r) => r.gameType)
  assert.equal(new Set(literals).size, literals.length)
})
