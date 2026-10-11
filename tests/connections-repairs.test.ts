import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { isConnectionsServePayload } from '../lib/games/serve-payload.ts'

const submitSource = readFileSync(
  fileURLToPath(new URL('../app/api/connections/submit/route.ts', import.meta.url)),
  'utf8'
)
const boardSource = readFileSync(
  fileURLToPath(new URL('../app/api/connections/board/route.ts', import.meta.url)),
  'utf8'
)
const pageSource = readFileSync(
  fileURLToPath(new URL('../app/games/connections/page.tsx', import.meta.url)),
  'utf8'
)
const boardAttemptSource = readFileSync(
  fileURLToPath(new URL('../lib/games/board-attempt.ts', import.meta.url)),
  'utf8'
)

// Base valid payload fixture for isConnectionsServePayload tests
const validPayload = {
  ok: true,
  boardId: 'b-1',
  boardToken: 'bt-1',
  progressVersion: 0,
  mistakes: 0,
  attemptSessionId: 'sess-1',
  clientRound: 1,
  boardOrdinal: 1,
  createdByRequest: true,
  observationsComplete: true,
  lever: 'none',
  remainingTimeSeconds: null,
  deadlineAtEpochMs: null,
  measuredAtEpochMs: null,
  processingTimeMs: null,
  tiles: Array.from({ length: 16 }, (_, i) => ({
    contentItemId: `item-${i + 1}`,
    text: `Term ${i + 1}`,
  })),
  solvedGroups: [
    {
      groupId: 'g-1',
      groupOrdinal: 0,
      label: 'Group 1',
      tileIds: ['item-1', 'item-2', 'item-3', 'item-4'],
    },
  ],
}

test('F13: isConnectionsServePayload validates timer contract and lever vocabulary', () => {
  // Untimed valid
  assert.equal(isConnectionsServePayload(validPayload), true)
  assert.equal(isConnectionsServePayload({ ...validPayload, remainingTimeSeconds: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, lever: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, deadlineAtEpochMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, measuredAtEpochMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, processingTimeMs: undefined }), false)

  // Timed valid
  const timedPayload = {
    ...validPayload,
    lever: 'time',
    remainingTimeSeconds: 45,
    deadlineAtEpochMs: 190_000,
    measuredAtEpochMs: 145_000,
    processingTimeMs: 500,
  }
  assert.equal(isConnectionsServePayload(timedPayload), true)
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: 0, deadlineAtEpochMs: 145_000 }), true)

  // Timed invalid: negative, non-integer, or missing/null remaining time
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: -1 }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: 44.5 }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: null }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, deadlineAtEpochMs: Number.POSITIVE_INFINITY }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, measuredAtEpochMs: Number.NaN }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, processingTimeMs: Number.NaN }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, processingTimeMs: -1 }), false)
  assert.equal(isConnectionsServePayload({ ...timedPayload, remainingTimeSeconds: 1 }), false)

  // Untimed invalid: non-null remaining time
  assert.equal(isConnectionsServePayload({ ...validPayload, lever: 'none', remainingTimeSeconds: 45 }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, lever: undefined, remainingTimeSeconds: 45 }), false)

  // Invalid lever vocabulary
  assert.equal(isConnectionsServePayload({ ...validPayload, lever: 'adaptive' }), false)
  assert.equal(isConnectionsServePayload({ ...validPayload, lever: 'speed' }), false)
})

test('F3: Connections guess_submitted and group_solved inherit attempt treatment and record timestamp', () => {
  assert.match(
    submitSource,
    /insert into events\s*\(\s*session_id,\s*student_id,\s*course_id,\s*event_type,\s*game_type,\s*mode,\s*lever,\s*time_limit,\s*round/,
    'guess_submitted must declare mode, lever, time_limit columns'
  )
  assert.match(
    submitSource,
    /select session_id,student_id,course_id,'guess_submitted','connections',mode,lever,time_limit,client_round,[\s\S]*?now\(\)/,
    'guess_submitted must select mode, lever, time_limit from eligible attempt and record now()'
  )
  assert.match(
    submitSource,
    /select e\.session_id,e\.student_id,e\.course_id,'group_solved','connections',e\.mode,e\.lever,e\.time_limit,e\.round,[\s\S]*?now\(\)/,
    'group_solved must inherit mode, lever, time_limit from guessed row and record now()'
  )
})

test('F3: board_token_issued and abandoned round_stop retain attempt mode and lever', () => {
  assert.match(
    boardAttemptSource,
    /insert into events\s*\(\s*id,\s*session_id,\s*student_id,\s*course_id,\s*event_type,\s*game_type,\s*mode,\s*lever,\s*round/,
    'board_token_issued must declare mode, lever columns'
  )
  assert.match(
    boardAttemptSource,
    /select token_event_id, session_id, student_id, course_id, 'board_token_issued', game_type, mode, lever, client_round/,
    'board_token_issued must select mode and lever from inserted attempt'
  )
  assert.match(
    submitSource,
    /insert into events \(id,session_id,student_id,course_id,event_type,game_type,mode,lever,time_limit,round,terminal_reason,board_attempt_id,occurred_at\)\s*select p\.round_stop_event_id,p\.session_id,p\.student_id,p\.course_id,'round_stop','connections',p\.mode,p\.lever,p\.time_limit,p\.client_round,'abandoned'/,
    'stopped CTE must retain mode, lever, time_limit on abandoned round_stop'
  )
})

test('F11: Connections submit route contains NO "update events" statements', () => {
  assert.doesNotMatch(
    submitSource,
    /update\s+events/i,
    'events table must be append-only; in-place scoring updates are eliminated'
  )
  assert.match(
    submitSource,
    /case when \$11::boolean or exists \(/,
    'finalizeConnectionsAttempt must set terminal_delta to 0 at birth when previouslySolved is true'
  )
})

test('F4: Timeout racing a guess does not return bare duplicate without persisted complete row', () => {
  assert.doesNotMatch(
    submitSource,
    /\/\/ Lookup failed or found nothing[\s\S]*?return Response\.json\(\{ ok: false, error: 'already completed', duplicate: true \}, \{ status: 409 \}\)/,
    'must not return bare duplicate: true when no board_complete row was read back'
  )
  assert.match(
    submitSource,
    /reloaded\.currentProgressVersion > attempt\.currentProgressVersion/,
    'must detect when concurrent guess incremented progressVersion and retry finalization'
  )
  assert.match(
    submitSource,
    /return Response\.json\(\{ ok: false, error: 'attempt state changed concurrently; please retry', stale: true \}, \{ status: 409 \}\)/,
    'must return stale: true instead of fake duplicate'
  )
  assert.match(
    pageSource,
    /if \(data\?\.duplicate && completeResult\)/,
    'page must require complete result shape before reconciling a duplicate completion'
  )
})

test('F5: Expired reload re-serves closed attempt outcome and avoids duplicate lifecycle events', () => {
  assert.match(
    boardSource,
    /select id, session_id, client_round, board_ordinal, scoring_snapshot[\s\S]*?from board_attempts[\s\S]*?state='closed'/,
    'board route must check for existing closed attempt on the same identity'
  )
  assert.match(
    boardSource,
    /return Response\.json\(\{\s*ok: true, closed: true,/,
    'board route must return ok: true, closed: true when requested attempt was closed'
  )
  assert.match(
    pageSource,
    /if \(res\.ok && data\?\.ok === true && data\.closed === true\) \{[\s\S]*?noteServerOwnedRoundTerminal\(data\.clientRound as number\)/,
    'page must advance cursor via noteServerOwnedRoundTerminal without calling abandonFailedServe'
  )
})

test('F10: Monotonic client countdown and visibility/pageshow resume listeners', () => {
  assert.match(
    pageSource,
    /clientDeadlineRef\.current = connectionsClientDeadline\(/,
    'must convert the server epoch deadline to a monotonic client deadline once'
  )
  assert.match(
    pageSource,
    /connectionsSecondsRemaining\(clientDeadlineRef\.current, performance\.now\(\)\)/,
    'must calculate remaining time from monotonic client deadline on ticks'
  )
  const timerBlock = pageSource.slice(pageSource.indexOf('// Timer (time-pressure arm only)'), pageSource.indexOf('// Auto-finish the board'))
  assert.doesNotMatch(timerBlock, /Date\.now\(\)/, 'running countdown must not consult the adjustable wall clock')
  assert.match(
    pageSource,
    /document\.addEventListener\('visibilitychange', onVisibilityOrPageshow\)/,
    'must register visibilitychange listener to catch wakeups from suspended tabs'
  )
  assert.match(
    pageSource,
    /window\.addEventListener\('pageshow', onVisibilityOrPageshow\)/,
    'must register pageshow listener'
  )
  assert.match(
    pageSource,
    /if \(\(data as \{ expired\?: unknown \}\)\?\.expired\) \{[\s\S]*?completeBoardRef\.current\('abandoned', \{ timedOut: true \}\)/,
    'guess response rejection with expired: true must trigger immediate authoritative abandonment'
  )
})

test('F12: Fresh serve calculates remainingTimeSeconds from database deadline at response time', () => {
  assert.match(
    boardSource,
    /readConnectionsServeClock\(sql, attempt\.id, attempt\.lever, requestStartedAt\)/,
    'fresh serve must measure the saved deadline near response generation'
  )
  assert.match(
    boardSource,
    /remainingTimeSeconds: serveClock\.remainingTimeSeconds,[\s\S]*?deadlineAtEpochMs: serveClock\.deadlineAtEpochMs,[\s\S]*?measuredAtEpochMs: serveClock\.measuredAtEpochMs,[\s\S]*?processingTimeMs: serveClock\.processingTimeMs,/,
    'fresh serve response must return the precise measured timer contract'
  )
  assert.doesNotMatch(pageSource, /visibleSecondsAfterServe/, 'Connections must not subtract the full request duration')
})
