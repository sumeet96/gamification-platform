import assert from 'node:assert/strict'
import test from 'node:test'
import { MATCH_ABANDON_LEADERBOARD_PENALTY, scoreLeaderboardEvents, topFiveWithTies, type LeaderboardScoreEvent } from '../lib/leaderboard/score.ts'
import { leaderboardBoundary, nextLeaderboardBoundary } from '../lib/leaderboard/boundary.ts'
import { getGame } from '../lib/games/registry.ts'

function event(overrides: Partial<LeaderboardScoreEvent>): LeaderboardScoreEvent {
  return { studentId: 's1', contentItemId: 'item1', gameType: 'quiz-normal', eventType: 'question_answered', pointsDelta: 0,
    boardAttemptId: null, terminalReason: null, entriesCorrect: null, entriesWrong: null,
    entriesNotAttempted: null, timeLimit: null, serverTimeTakenMs: null, maxTimeBonus: null,
    ...overrides }
}

test('Quiz standing counts only the first scored attempt per student and item', () => {
  const scores = scoreLeaderboardEvents([
    event({ contentItemId: 'item1', pointsDelta: -10 }),
    event({ contentItemId: 'item1', gameType: 'quiz-rapid', pointsDelta: 20 }),
    event({ contentItemId: 'item2', pointsDelta: 20 }),
  ])
  assert.equal(scores.get('s1'), 10)
})

test('Connections contributes only a fully solved board while preserving other game deltas', () => {
  const scores = scoreLeaderboardEvents([
    event({ pointsDelta: 20 }),
    event({ gameType: 'connections', eventType: 'group_solved', pointsDelta: 20, boardAttemptId: 'abandoned' }),
    event({ gameType: 'connections', eventType: 'board_complete', pointsDelta: -10,
      boardAttemptId: 'abandoned', terminalReason: 'abandoned' }),
    ...Array.from({ length: 4 }, () => event({ gameType: 'connections', eventType: 'group_solved',
      pointsDelta: 20, boardAttemptId: 'solved' })),
    event({ gameType: 'connections', eventType: 'board_complete', pointsDelta: -30,
      boardAttemptId: 'solved', terminalReason: 'solved' }),
  ])
  assert.equal(scores.get('s1'), 70)
})

test('Match quit and timer expiry each cost 20 standing points despite partial placements', () => {
  const scores = scoreLeaderboardEvents([
    event({ gameType: 'match', eventType: 'question_answered', pointsDelta: 0,
      boardAttemptId: 'quit', terminalReason: 'abandoned' }),
    event({ gameType: 'match', eventType: 'board_complete', pointsDelta: 0,
      boardAttemptId: 'quit', terminalReason: 'abandoned' }),
    event({ gameType: 'match', eventType: 'question_answered', pointsDelta: 0,
      boardAttemptId: 'timed-out' }),
    event({ gameType: 'match', eventType: 'board_complete', pointsDelta: -20,
      boardAttemptId: 'timed-out' }),
  ])
  assert.equal(MATCH_ABANDON_LEADERBOARD_PENALTY, -20)
  const matchPoints = getGame('match').points
  assert.equal(matchPoints.kind, 'board')
  if (matchPoints.kind === 'board') assert.equal(matchPoints.floorPenalty, MATCH_ABANDON_LEADERBOARD_PENALTY)
  assert.equal(scores.get('s1'), -40)
})

test('Crossword excludes only the fraction-scaled timer bonus', () => {
  const scores = scoreLeaderboardEvents([event({ gameType: 'crossword', eventType: 'board_complete',
    pointsDelta: 40, entriesCorrect: 10, entriesWrong: 5, entriesNotAttempted: 5,
    timeLimit: 60, serverTimeTakenMs: 30_000, maxTimeBonus: 20 })])
  assert.equal(scores.get('s1'), 30)
})

test('Fifth-place ties remain visible while zero and negative scores are excluded', () => {
  const students = [10, 9, 8, 7, 6, 6, 0, -1].map((points, i) => ({
    studentId: `s${i}`, firstName: `Name${i}`, points,
  }))
  const ranked = topFiveWithTies(students)
  assert.deepEqual(ranked.map((row) => row.rank), [1, 2, 3, 4, 5, 5])
})

test('Refresh boundaries use IST including the prior-day 20:00 boundary', () => {
  assert.equal(leaderboardBoundary(new Date('2026-09-23T03:29:59Z')).toISOString(), '2026-09-22T14:30:00.000Z')
  assert.equal(leaderboardBoundary(new Date('2026-09-23T03:30:00Z')).toISOString(), '2026-09-23T03:30:00.000Z')
  assert.equal(leaderboardBoundary(new Date('2026-09-23T08:30:00Z')).toISOString(), '2026-09-23T08:30:00.000Z')
})

test('Open dashboards schedule their next exact IST refresh boundary', () => {
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T03:29:59Z')).toISOString(), '2026-09-23T03:30:00.000Z')
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T03:30:00Z')).toISOString(), '2026-09-23T08:30:00.000Z')
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T14:30:00Z')).toISOString(), '2026-09-24T03:30:00.000Z')
})
