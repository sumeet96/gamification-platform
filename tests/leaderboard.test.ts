import assert from 'node:assert/strict'
import test from 'node:test'
import { MATCH_ABANDON_LEADERBOARD_PENALTY, scoreLeaderboardEvents, topFiveWithTies, type LeaderboardScoreEvent } from '../lib/leaderboard/score.ts'
import { formatNextUpdate, leaderboardBoundary, nextLeaderboardBoundary } from '../lib/leaderboard/boundary.ts'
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

test('Crossword retains pointsDelta including time bonus on the leaderboard', () => {
  const scores = scoreLeaderboardEvents([event({ gameType: 'crossword', eventType: 'board_complete',
    pointsDelta: 40, entriesCorrect: 10, entriesWrong: 5, entriesNotAttempted: 5,
    timeLimit: 60, serverTimeTakenMs: 30_000, maxTimeBonus: 20 })])
  assert.equal(scores.get('s1'), 40)
})

test('Anti-farming: Connections contributes only the first solve of a board per student', () => {
  const scores = scoreLeaderboardEvents([
    // First solve of board 'b1': +80 accrual + 20 clean bonus = +100
    ...Array.from({ length: 4 }, () => event({ gameType: 'connections', eventType: 'group_solved',
      pointsDelta: 20, boardId: 'b1', boardAttemptId: 'att1' })),
    event({ gameType: 'connections', eventType: 'board_complete', pointsDelta: 20,
      boardId: 'b1', boardAttemptId: 'att1', terminalReason: 'solved' }),
    // Second solve of SAME board 'b1': should contribute 0 to leaderboard
    ...Array.from({ length: 4 }, () => event({ gameType: 'connections', eventType: 'group_solved',
      pointsDelta: 20, boardId: 'b1', boardAttemptId: 'att2' })),
    event({ gameType: 'connections', eventType: 'board_complete', pointsDelta: 20,
      boardId: 'b1', boardAttemptId: 'att2', terminalReason: 'solved' }),
    // First solve of a DIFFERENT board 'b2': should contribute +100
    ...Array.from({ length: 4 }, () => event({ gameType: 'connections', eventType: 'group_solved',
      pointsDelta: 20, boardId: 'b2', boardAttemptId: 'att3' })),
    event({ gameType: 'connections', eventType: 'board_complete', pointsDelta: 20,
      boardId: 'b2', boardAttemptId: 'att3', terminalReason: 'solved' }),
  ])
  assert.equal(scores.get('s1'), 200)
})

test('Anti-farming: Crossword contributes only the first completion of a grid per student', () => {
  const scores = scoreLeaderboardEvents([
    // First completion of 'cw1': +40 (keeps full pointsDelta)
    event({ gameType: 'crossword', eventType: 'board_complete', boardId: 'cw1',
      pointsDelta: 40, entriesCorrect: 10, entriesWrong: 5, entriesNotAttempted: 5,
      timeLimit: 60, serverTimeTakenMs: 30_000, maxTimeBonus: 20 }),
    // Second completion of SAME 'cw1': 0
    event({ gameType: 'crossword', eventType: 'board_complete', boardId: 'cw1',
      pointsDelta: 40, entriesCorrect: 10, entriesWrong: 5, entriesNotAttempted: 5,
      timeLimit: 60, serverTimeTakenMs: 30_000, maxTimeBonus: 20 }),
  ])
  assert.equal(scores.get('s1'), 40)
})

test('Anti-farming: Choose-Word contributes only the first answer per term', () => {
  const scores = scoreLeaderboardEvents([
    event({ gameType: 'choose-word', eventType: 'question_answered', contentItemId: 'term1', pointsDelta: 15 }),
    event({ gameType: 'choose-word', eventType: 'question_answered', contentItemId: 'term1', pointsDelta: 15 }),
    event({ gameType: 'choose-word', eventType: 'question_answered', contentItemId: 'term2', pointsDelta: 15 }),
  ])
  assert.equal(scores.get('s1'), 30)
})

test('Anti-farming: Match contributes each term pair and clean board only once', () => {
  const scores = scoreLeaderboardEvents([
    // First board: 2 pairs matched (+30) + bonus (+30) = 60
    event({ gameType: 'match', eventType: 'question_answered', contentItemId: 'm1', pointsDelta: 15, boardAttemptId: 'mb1' }),
    event({ gameType: 'match', eventType: 'question_answered', contentItemId: 'm2', pointsDelta: 15, boardAttemptId: 'mb1' }),
    event({ gameType: 'match', eventType: 'board_complete', pointsDelta: 30, boardAttemptId: 'mb1' }),
    // Second board with same terms: 0 pairs new, bonus 0
    event({ gameType: 'match', eventType: 'question_answered', contentItemId: 'm1', pointsDelta: 15, boardAttemptId: 'mb2' }),
    event({ gameType: 'match', eventType: 'question_answered', contentItemId: 'm2', pointsDelta: 15, boardAttemptId: 'mb2' }),
    event({ gameType: 'match', eventType: 'board_complete', pointsDelta: 30, boardAttemptId: 'mb2' }),
  ])
  assert.equal(scores.get('s1'), 60)
})

test('Fifth-place ties remain visible while zero scores are excluded', () => {
  const students = [10, 9, 8, 7, 6, 6, 0].map((points, i) => ({
    studentId: `s${i}`, firstName: `Name${i}`, points,
  }))
  const ranked = topFiveWithTies(students)
  assert.deepEqual(ranked.map((row) => row.rank), [1, 2, 3, 4, 5, 5])
})

test('Negative scores are included and ranked on the board', () => {
  const students = [
    { studentId: 's1', firstName: 'Akanksha', points: -40 },
    { studentId: 's2', firstName: 'Rohan', points: -10 },
  ]
  const ranked = topFiveWithTies(students)
  assert.deepEqual(ranked, [
    { studentId: 's2', firstName: 'Rohan', points: -10, rank: 1 },
    { studentId: 's1', firstName: 'Akanksha', points: -40, rank: 2 },
  ])
})

test('Refresh boundaries use even-hour IST intervals with quiet period covering midnight to 7 am', () => {
  // At 07:59:59 IST (02:29:59 UTC), boundary is prior day's 22:00 IST (16:30 UTC)
  assert.equal(leaderboardBoundary(new Date('2026-09-23T02:29:59Z')).toISOString(), '2026-09-22T16:30:00.000Z')
  // At 08:00:00 IST (02:30:00 UTC), boundary is today's 08:00 IST
  assert.equal(leaderboardBoundary(new Date('2026-09-23T02:30:00Z')).toISOString(), '2026-09-23T02:30:00.000Z')
  // At 10:15:00 IST (04:45:00 UTC), boundary is today's 10:00 IST (04:30 UTC)
  assert.equal(leaderboardBoundary(new Date('2026-09-23T04:45:00Z')).toISOString(), '2026-09-23T04:30:00.000Z')
  // At 22:15:00 IST (16:45:00 UTC), boundary is today's 22:00 IST (16:30 UTC)
  assert.equal(leaderboardBoundary(new Date('2026-09-23T16:45:00Z')).toISOString(), '2026-09-23T16:30:00.000Z')
  // At 00:30:00 IST (19:00:00 UTC, quiet window after midnight), boundary is prior day's 22:00 IST
  assert.equal(leaderboardBoundary(new Date('2026-09-23T19:00:00Z')).toISOString(), '2026-09-23T16:30:00.000Z')
  // At 04:00:00 IST (22:30:00 UTC, quiet window), boundary is prior day's 22:00 IST
  assert.equal(leaderboardBoundary(new Date('2026-09-23T22:30:00Z')).toISOString(), '2026-09-23T16:30:00.000Z')
})

test('Open dashboards schedule their next even-hour or morning 08:00 IST boundary', () => {
  // Before 08:00 IST -> schedules 08:00 IST today
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T02:29:59Z')).toISOString(), '2026-09-23T02:30:00.000Z')
  // At 08:00:00 IST -> schedules 10:00 IST today
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T02:30:00Z')).toISOString(), '2026-09-23T04:30:00.000Z')
  // At 22:15:00 IST -> schedules tomorrow's 08:00 IST
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T16:45:00Z')).toISOString(), '2026-09-24T02:30:00.000Z')
  // At 00:30:00 IST (quiet window after midnight) -> schedules today's (the 24th) 08:00 IST
  assert.equal(nextLeaderboardBoundary(new Date('2026-09-23T19:00:00Z')).toISOString(), '2026-09-24T02:30:00.000Z')
})

test('formatNextUpdate formats scheduled time for student UI', () => {
  // Same day refresh: time only (e.g. "10:00 am IST")
  const daytimeNow = new Date('2026-09-23T04:00:00Z') // 09:30 IST
  const daytimeNext = new Date('2026-09-23T04:30:00Z') // 10:00 IST
  assert.equal(formatNextUpdate(daytimeNext, daytimeNow), '10:00 am IST')

  // Across calendar day (evening before midnight): includes "tomorrow"
  const nightNow = new Date('2026-09-23T17:00:00Z') // 22:30 IST
  const nightNext = new Date('2026-09-24T02:30:00Z') // 08:00 IST next day
  assert.equal(formatNextUpdate(nightNext, nightNow), '8:00 am IST tomorrow')

  // Early morning (after midnight, same calendar day in IST): time only
  const earlyMorningNow = new Date('2026-09-23T20:00:00Z') // 01:30 IST on 24th
  assert.equal(formatNextUpdate(nightNext, earlyMorningNow), '8:00 am IST')
})

