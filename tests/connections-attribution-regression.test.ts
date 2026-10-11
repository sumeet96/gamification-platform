import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { issueBoardToken, readBoardToken } from '../lib/auth/board-token.ts'

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'connections-attribution-regression-secret'
const route = readFileSync(
  fileURLToPath(new URL('../app/api/connections/submit/route.ts', import.meta.url)),
  'utf8'
)
const boardRoute = readFileSync(
  fileURLToPath(new URL('../app/api/connections/board/route.ts', import.meta.url)),
  'utf8'
)

function guessMutation(): string {
  const start = route.indexOf('const insertGuessEvent =')
  const end = route.indexOf("if (commit === 'conflict')", start)
  assert.ok(start >= 0 && end > start, 'must isolate the real Connections guess mutation')
  return route.slice(start, end)
}

test('Connections guess/group_solved attribution comes from the locked attempt, never request telemetry', () => {
  const mutation = guessMutation()

  assert.match(mutation, /from board_attempts a[\s\S]*?for update/, 'the mutation must lock its authoritative attempt')
  assert.match(
    mutation,
    /select session_id,student_id,course_id,'guess_submitted','connections',mode,lever,time_limit,client_round,/,
    'a forged body.round must not alter persisted guess_submitted identity, course, or round'
  )
  assert.match(
    mutation,
    /returning id,session_id,student_id,course_id,mode,lever,time_limit,round,question_id,board_id,board_attempt_id/,
    'group_solved must inherit the guess row that was written from the locked attempt'
  )
  assert.doesNotMatch(
    mutation,
    /select session_id,\$5::text,\$6::bigint,'guess_submitted','connections',null,'none',\$7::int,/,
    'request-derived attribution parameters must never return to this mutation'
  )
  assert.doesNotMatch(
    route,
    /client_student_id/,
    'the cookie-and-token-bound attempt already establishes the actor; a client identity hint must not affect this write'
  )
})

test('Connections signed-course fallback is limited to a transient enrollment lookup failure', () => {
  assert.match(
    route,
    /if \(courseResult\.reason === 'error' && tokenPayload\.courseId\)/,
    'a signed serve-time course is a recovery path for transient lookup failure, not a no-enrollment claim'
  )
})

test('Connections fresh and replay tokens both stamp the signed serve-time course for fallback', () => {
  const issuers = [...boardRoute.matchAll(/const boardToken = issueBoardToken\(([^\n]+)\)/g)]
  assert.equal(issuers.length, 2, 'Connections has exactly one replay and one fresh token issuer')
  for (const issuer of issuers) {
    assert.match(
      issuer[1],
      /'connections',\s*Math\.floor\(.+?\),\s*courseId,\s*(?:openAttempt|attempt)\.id/,
      'each issuance path must bind the server-resolved course into the signed token'
    )
  }

  const issuedAt = Math.floor(Date.now() / 1000)
  const fresh = readBoardToken(issueBoardToken(
    ['item-a'], 'student-locked', false, 'board-locked', 'connections', issuedAt, '998002', 'attempt-locked', 'nonce-fresh'
  ))
  const replay = readBoardToken(issueBoardToken(
    ['item-a'], 'student-locked', false, 'board-locked', 'connections', issuedAt, '998002', 'attempt-locked', 'nonce-replay'
  ))
  assert.equal(fresh?.courseId, '998002')
  assert.equal(replay?.courseId, '998002')
  assert.equal(fresh?.attemptId, 'attempt-locked')
  assert.equal(replay?.attemptId, 'attempt-locked')
})
