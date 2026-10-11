import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { classifyServeResponse } from '../lib/games/serve-response.ts'
import {
  isConnectionsServePayload,
  isCrosswordServePayload,
  isMatchServePayload,
  isQuizServePayload,
  isWordServePayload,
} from '../lib/games/serve-payload.ts'
import { SERVICE_UNAVAILABLE_ERROR, serviceUnavailable } from '../lib/http/service-unavailable.ts'

test('a 503 cannot masquerade as shortage even if its body uses shortage text', () => {
  assert.equal(
    classifyServeResponse(503, { ok: false, error: 'not enough boards' }, false, 'not enough boards'),
    'temporary',
  )
})

test('only the exact established 409 conditions are shortage or exhaustion', () => {
  assert.equal(classifyServeResponse(409, { error: 'not enough boards' }, false, 'not enough boards'), 'shortage')
  assert.equal(
    classifyServeResponse(409, { error: 'round exhausted' }, false, 'not enough term items', 'round exhausted'),
    'exhausted',
  )
  assert.equal(classifyServeResponse(409, { error: 'something else' }, false, 'not enough boards'), 'terminal')
})

test('malformed success is recoverable but auth and validation failures are terminal', () => {
  assert.equal(classifyServeResponse(200, { ok: true }, false, 'not enough boards'), 'temporary')
  assert.equal(classifyServeResponse(401, { ok: false, error: 'not signed in' }, false, 'not enough boards'), 'terminal')
  assert.equal(classifyServeResponse(400, { ok: false, error: 'missing round' }, false, 'not enough boards'), 'terminal')
  assert.equal(classifyServeResponse(401, { ok: false, retryable: true }, false, 'not enough boards'), 'terminal')
  assert.equal(classifyServeResponse(400, { ok: false, retryable: true }, false, 'not enough boards'), 'terminal')
})

test('quiz and word payloads reject unanswerable option sets', () => {
  const quiz = {
    source: 'db',
    questions: [{ id: 'q1', stem: 'Question?', options: ['A', 'B'], difficulty: null, topic: null }],
  }
  assert.equal(isQuizServePayload(quiz), true)
  assert.equal(isQuizServePayload({ ...quiz, questions: [{ ...quiz.questions[0], options: [] }] }), false)
  assert.equal(isQuizServePayload({ ...quiz, questions: [{ ...quiz.questions[0], options: ['A', 'A'] }] }), false)
  assert.equal(isQuizServePayload({ ...quiz, questions: [quiz.questions[0], { ...quiz.questions[0] }] }), false)

  const word = { ok: true, itemId: 'w1', clue: 'Clue', options: ['A', 'B', 'C', 'D'], token: 'signed' }
  assert.equal(isWordServePayload(word), true)
  assert.equal(isWordServePayload({ ...word, options: ['A'] }), false)
  assert.equal(isWordServePayload({ ...word, options: ['A', 'B', 'C', 'C'] }), false)
})

test('board payloads reject duplicate identities and incomplete crossword geometry', () => {
  const lifecycle = {
    attemptSessionId: 'sess_test',
    clientRound: 1,
    boardOrdinal: 1,
    createdByRequest: true,
  }

  const match = {
    ok: true,
    ...lifecycle,
    boardToken: 'signed',
    clues: Array.from({ length: 6 }, (_, index) => ({ itemId: `m${index}`, clue: `Clue ${index}` })),
    terms: Array.from({ length: 6 }, (_, index) => `Term ${index}`),
  }
  assert.equal(isMatchServePayload(match), true)
  assert.equal(isMatchServePayload({ ...match, terms: [...match.terms.slice(0, 5), match.terms[0]] }), true)
  assert.equal(isMatchServePayload({ ...match, terms: [...match.terms.slice(0, 5), ''] }), false)

  const connections = {
    ok: true,
    ...lifecycle,
    boardId: 'board',
    boardToken: 'signed',
    progressVersion: 0,
    mistakes: 0,
    observationsComplete: true,
    lever: 'none',
    remainingTimeSeconds: null,
    deadlineAtEpochMs: null,
    measuredAtEpochMs: null,
    processingTimeMs: null,
    solvedGroups: [],
    tiles: Array.from({ length: 16 }, (_, index) => ({ contentItemId: `c${index}`, text: `Tile ${index}` })),
  }
  assert.equal(isConnectionsServePayload(connections), true)
  const timedConnections = {
    ...connections,
    lever: 'time',
    remainingTimeSeconds: 45,
    deadlineAtEpochMs: 190_000,
    measuredAtEpochMs: 145_000,
    processingTimeMs: 500,
  }
  assert.equal(isConnectionsServePayload(timedConnections), true)
  assert.equal(isConnectionsServePayload({ ...connections, lever: 'time', remainingTimeSeconds: -1 }), false)
  assert.equal(isConnectionsServePayload({ ...connections, lever: 'time', remainingTimeSeconds: null }), false)
  assert.equal(isConnectionsServePayload({ ...connections, lever: 'none', remainingTimeSeconds: 45 }), false)
  assert.equal(isConnectionsServePayload({ ...connections, lever: 'invalid_lever' }), false)
  assert.equal(isConnectionsServePayload({ ...connections, lever: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...connections, remainingTimeSeconds: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...connections, deadlineAtEpochMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...connections, measuredAtEpochMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...connections, processingTimeMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, deadlineAtEpochMs: undefined }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, measuredAtEpochMs: Number.NaN }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, deadlineAtEpochMs: Number.POSITIVE_INFINITY }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, processingTimeMs: Number.NaN }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, processingTimeMs: -1 }), false)
  assert.equal(isConnectionsServePayload({ ...timedConnections, remainingTimeSeconds: 1 }), false)
  assert.equal(isConnectionsServePayload({ ...connections, observationsComplete: undefined }), false)
  assert.equal(isConnectionsServePayload({
    ...connections,
    tiles: [...connections.tiles.slice(0, 15), { contentItemId: 'c0', text: 'Duplicate id' }],
  }), false)

  const entry = { contentItemId: 'x1', clue: 'Across clue', x: 0, y: 0, direction: 'H', length: 3, ordinal: 1 }
  const crossword = {
    ok: true, ...lifecycle, boardId: 'crossword', boardToken: 'signed', width: 3, height: 3,
    timeLimitSeconds: 90, entries: [entry],
  }
  assert.equal(isCrosswordServePayload(crossword), true)
  assert.equal(isCrosswordServePayload({ ...crossword, timeLimitSeconds: null }), true)
  assert.equal(isCrosswordServePayload({ ...crossword, timeLimitSeconds: -1 }), false)
  assert.equal(isCrosswordServePayload({ ...crossword, timeLimitSeconds: '90' }), false)
  assert.equal(isCrosswordServePayload({ ...crossword, width: -1 }), false)
  assert.equal(isCrosswordServePayload({ ...crossword, width: 2.5 }), false)
  for (const missing of ['x', 'y', 'direction', 'ordinal'] as const) {
    const malformedEntry = { ...entry } as Record<string, unknown>
    delete malformedEntry[missing]
    assert.equal(isCrosswordServePayload({ ...crossword, entries: [malformedEntry] }), false, missing)
  }
  assert.equal(isCrosswordServePayload({ ...crossword, entries: [{ ...entry, x: 1 }] }), false)
})

test('the shared service-unavailable response has one stable retry contract', async () => {
  const response = serviceUnavailable()
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { ok: false, error: SERVICE_UNAVAILABLE_ERROR, retryable: true })
})

test('all five serving routes preserve typed course failures and explicit infrastructure responses', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const expectedCalls: Record<string, number> = {
    // The pool route now checks the pending serve anchor and active-release
    // manifest before a fresh pool query. Both infrastructure reads must stay
    // retryable 503 rather than being collapsed into the 409 availability
    // boundary, so this route has two additional explicit responses.
    'app/api/questions/route.ts': 4,
    // Its active-release manifest lookup is a separate retryable read after
    // pending-marker recovery and before a fresh Choose Word item is issued.
    'app/api/word/question/route.ts': 13,
    // Board routes replay/expire an attempt first; a subsequent fresh-board
    // availability read is separately retryable for each game.
    'app/api/match/board/route.ts': 8,
    // Replay/fresh timer measurement and closed-result reconstruction each
    // fail closed independently after the common attempt lookup.
    'app/api/connections/board/route.ts': 13,
    'app/api/crossword/board/route.ts': 11,
  }

  for (const [relativePath, expected] of Object.entries(expectedCalls)) {
    const source = readFileSync(root + relativePath, 'utf8')
    assert.match(source, /resolveCurrentStudentCourseId/)
    assert.doesNotMatch(source, /import .*\bgetCurrentStudentCourseId\b/)
    assert.equal(source.match(/serviceUnavailable\(\)/g)?.length, expected, relativePath)
    assert.match(source, /course\.reason === 'error'\) return serviceUnavailable\(\)/)
  }
})

test('word retry is same-round recovery and board games retain explicit abandonment', () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const word = readFileSync(root + 'app/games/word/page.tsx', 'utf8').replace(/\r\n/g, '\n')
  const temporaryBranch = word.slice(word.indexOf("if (responseKind === 'temporary')"), word.indexOf("setQuestionError(\n", word.indexOf("if (responseKind === 'temporary')") + 1))
  assert.match(temporaryBranch, /setPhase\('loadError'\)/)
  assert.doesNotMatch(temporaryBranch, /abandonRound|beginRound|registerContinue/)
  assert.match(word, /fetchQuestion\(pending\.cfg, pending\.state, pending\.round, pending\.answeredThisRound\)/)
  const loadingBranch = word.slice(word.indexOf("if (phase === 'loading')"), word.indexOf("if (!config || !question)"))
  assert.match(loadingBranch, /onClick=\{exitMidRound\}/)
  const exitBranch = word.slice(word.indexOf('function exitMidRound()'), word.indexOf('function finishRound()'))
  assert.match(exitBranch, /const pending = pendingServeRef\.current/)
  assert.match(exitBranch, /serveSeqRef\.current \+= 1/)
  assert.match(exitBranch, /abandonRound\(pending\.round,/)

  for (const relativePath of [
    'app/games/match/page.tsx',
    'app/games/connections/page.tsx',
    'app/games/crossword/page.tsx',
  ]) {
    const source = readFileSync(root + relativePath, 'utf8')
    assert.match(source, /classifyServeResponse/)
    assert.match(source, /abandonRound\(round,/)
  }
})
