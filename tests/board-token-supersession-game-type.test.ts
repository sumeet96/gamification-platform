// Attempt-backed game tokens are authorized by their server-owned immutable
// binding. A restored tab rotates its browser telemetry session id, so a
// per-session board_token_issued marker must not lock it out of the open
// attempt. These route files transitively import next/headers, so this is a
// source-level regression test under node's native test runner.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

const ROUTES = [
  { rel: 'app/api/connections/submit/route.ts', gameType: 'connections' },
  { rel: 'app/api/crossword/submit/route.ts', gameType: 'crossword' },
]

for (const { rel, gameType } of ROUTES) {
  test(`${rel}: restored attempts authorize by immutable binding, not a client-session marker`, () => {
    const src = read(rel)
    assert.match(src, /loadBoundBoardAttempt/)
    assert.match(src, new RegExp(`gameType: '${gameType}'`))
    assert.match(src, /attemptId: tokenPayload\.attemptId/)
    assert.doesNotMatch(src, /event_type = \$\{BOARD_TOKEN_ISSUED_EVENT_TYPE\}/)
  })
}

test('app/api/match/submit/route.ts binds scoring to the server-owned match attempt', () => {
  const src = read('app/api/match/submit/route.ts')
  assert.match(src, /loadBoundBoardAttempt/)
  assert.match(src, /attemptId/)
  assert.match(src, /gameType: 'match'/)
})

test('the restored-attempt bindings use different game types', () => {
  const literals = ROUTES.map((r) => r.gameType)
  assert.equal(new Set(literals).size, literals.length)
})
