import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isAttemptExpired,
  isBoardOrdinal,
  readBoardAttemptProgressSnapshot,
  readBoardAttemptScoringSnapshot,
  isAttemptDeadlineExpired,
  isAttemptTerminalExpired,
  validateBoardAttemptBinding,
  validateBoardProgressAgainstAttempt,
  type BoardAttempt,
  type MatchAttemptScoringSnapshot,
} from '../lib/games/board-attempt.ts'

const matchSnapshot: MatchAttemptScoringSnapshot = {
  schemaVersion: 1,
  gameType: 'match',
  pairs: [
    { itemId: 'i1', clue: 'First clue', term: 'Alpha', variants: ['A'] },
    { itemId: 'i2', clue: 'Second clue', term: 'Beta', variants: [] },
  ],
  termOrder: ['Beta', 'Alpha'],
  points: { kind: 'board', perPair: 15, perfectBonus: 30, floorAtOrBelow: 2, floorPenalty: -20 },
}

const attempt: BoardAttempt = {
  id: 'attempt-1', studentId: 'student-1', courseId: '8', sessionId: 'session-1',
  gameType: 'match', clientRound: 1, boardOrdinal: 1, boardId: null,
  servedItemIds: ['i1', 'i2'], shuffleSeed: null, currentTokenNonce: 'nonce-1',
  anchorNonce: 'nonce-1', mode: null, lever: null, difficultyLevel: null, timeLimit: null,
  scoringSnapshot: matchSnapshot, snapshotVersion: 1, currentProgressVersion: 0,
  tokenEventId: '11', serveEventId: '12', openedAt: new Date('2026-09-17T00:00:00Z'),
  deadlineAt: null,
  expiresAt: new Date('2026-09-17T00:30:00Z'), lastActivityAt: new Date('2026-09-17T00:00:00Z'),
  state: 'open', terminalReason: null, terminalSource: null, terminalAt: null,
  completionEventId: null, roundStopEventId: null,
}

test('board ordinals reject zero, fractions, unsafe values and postgres int overflow', () => {
  assert.equal(isBoardOrdinal('1'), true)
  assert.equal(isBoardOrdinal('2147483647'), true)
  for (const value of [null, '', '0', '-1', '1.2', '01', '2147483648', '9007199254740993']) {
    assert.equal(isBoardOrdinal(value), false, String(value))
  }
})

test('scoring snapshots validate complete server-only answer material', () => {
  assert.deepEqual(readBoardAttemptScoringSnapshot(matchSnapshot), matchSnapshot)
  assert.equal(readBoardAttemptScoringSnapshot({ ...matchSnapshot, gameType: 'crossword' }), null)
  assert.equal(readBoardAttemptScoringSnapshot({ ...matchSnapshot, pairs: [{ itemId: 'i1' }] }), null)
  assert.equal(readBoardAttemptScoringSnapshot({ ...matchSnapshot, schemaVersion: 2 }), null)
})

test('crossword snapshots preserve a null timer window for timer-off attempts', () => {
  const crossword = {
    schemaVersion: 1, gameType: 'crossword', boardId: 'board-1', width: 3, height: 1,
    entries: [{ contentItemId: 'i1', clue: 'First', x: 0, y: 0, direction: 'H', answer: 'CAT', ordinal: 1 }],
    points: { kind: 'grid', perEntry: 10, perWrong: -5, perfectBonus: 10,
      softCheckBudget: 3, hardCheckBudget: 3, perUnusedCheck: 2, maxTimeBonus: 20 },
    timeWindowSeconds: null,
  }
  assert.deepEqual(readBoardAttemptScoringSnapshot(crossword), crossword)
  assert.deepEqual(readBoardAttemptScoringSnapshot({ ...crossword, timeWindowSeconds: 90 }),
    { ...crossword, timeWindowSeconds: 90 })
})

test('progress snapshots accept removals but reject malformed cells and versions', () => {
  assert.deepEqual(readBoardAttemptProgressSnapshot({
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'Alpha', i2: null },
  }), {
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'Alpha', i2: null },
  })
  assert.equal(readBoardAttemptProgressSnapshot({
    schemaVersion: 1,
    gameType: 'crossword',
    cells: { bad: 'A' },
    hardCheckedItemIds: [],
    checksUsed: 0,
  }), null)
  assert.equal(readBoardAttemptProgressSnapshot({
    schemaVersion: 2,
    gameType: 'connections',
    solvedGroupIds: [],
    mistakes: 0,
  }), null)
})

test('attempt binding uses server identity, nonce, board and item set, not session telemetry', () => {
  const valid = {
    attemptId: 'attempt-1', studentId: 'student-1', courseId: '8', gameType: 'match' as const,
    nonce: 'nonce-1', boardId: null, itemIds: ['i2', 'i1'],
  }
  assert.equal(validateBoardAttemptBinding(attempt, valid), true)
  assert.equal(validateBoardAttemptBinding(attempt, { ...valid, studentId: 'student-2' }), false)
  assert.equal(validateBoardAttemptBinding(attempt, { ...valid, courseId: '9' }), false)
  assert.equal(validateBoardAttemptBinding(attempt, { ...valid, nonce: 'forged' }), false)
  assert.equal(validateBoardAttemptBinding(attempt, { ...valid, itemIds: ['i1'] }), false)
})

test('fixed expiry uses the persisted deadline', () => {
  assert.equal(isAttemptExpired(attempt, new Date('2026-09-17T00:29:59Z')), false)
  assert.equal(isAttemptExpired(attempt, new Date('2026-09-17T00:30:00Z')), true)
  assert.equal(isAttemptExpired(attempt, new Date('2026-09-17T01:00:00Z')), true)
})

test('a timed attempt has an immutable scoring deadline before its stale lifecycle expiry', () => {
  const timed = { ...attempt, deadlineAt: new Date('2026-09-17T00:03:00Z') }
  assert.equal(isAttemptDeadlineExpired(timed, new Date('2026-09-17T00:02:59Z')), false)
  assert.equal(isAttemptDeadlineExpired(timed, new Date('2026-09-17T00:03:00Z')), true)
  assert.equal(isAttemptTerminalExpired(timed, new Date('2026-09-17T00:03:00Z')), true)
  assert.equal(isAttemptTerminalExpired(attempt, new Date('2026-09-17T00:03:00Z')), false, 'time-off keeps the 30-minute stale expiry')
})

test('match progress is constrained to the served items and term bag', () => {
  assert.equal(validateBoardProgressAgainstAttempt(attempt, {
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'Alpha', i2: null },
  }), true)
  assert.equal(validateBoardProgressAgainstAttempt(attempt, {
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'Alpha' },
  }), false)
  assert.equal(validateBoardProgressAgainstAttempt(attempt, {
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'forged', i2: null },
  }), false)
  assert.equal(validateBoardProgressAgainstAttempt(attempt, {
    schemaVersion: 1,
    gameType: 'match',
    placements: { i1: 'Alpha', i2: 'Alpha' },
  }), false)
})
