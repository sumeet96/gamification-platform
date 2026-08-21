// Bug fix: app/api/stats/route.ts used to derive every game's "played"/"% correct"
// signal from question_answered/is_correct alone, which Connections and Crossword never
// write (see app/api/connections/submit/route.ts and app/api/crossword/submit/route.ts).
// playSummaryForGame (lib/games/play-summary.ts) is the pure function that replaced that
// -- this test exercises the real exported function directly, per stats-potential.test.ts's
// own precedent for why a hand-copied mirror of the logic would be worthless.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { playSummaryForGame, pooledAccuracyPct, lastPlayedAt, type GameActivityCounts } from '../lib/games/play-summary.ts'

const ZERO: GameActivityCounts = {
  answered: 0,
  correct: 0,
  boards: 0,
  guesses: 0,
  checks: 0,
  groupsSolvedSum: 0,
  entriesCorrectSum: 0,
  entriesWrongSum: 0,
  entriesNotAttemptedSum: 0,
}

test('quiz-normal/quiz-rapid/choose-word/match: unplayed with zero question_answered rows', () => {
  for (const gameId of ['quiz-normal', 'quiz-rapid', 'choose-word', 'match']) {
    const summary = playSummaryForGame(gameId, ZERO)
    assert.equal(summary.played, false)
    assert.equal(summary.pctCorrect, null)
  }
})

test('quiz-normal: played and % correct come from answered/correct', () => {
  const summary = playSummaryForGame('quiz-normal', { ...ZERO, answered: 20, correct: 15 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, 75)
})

test('match: a board issued but never submitted (board_token_issued only) reads unplayed', () => {
  // board_token_issued never reaches this function at all (it isn't one of the counted
  // fields) -- this pins that issuance alone, with every real counter at 0, is unplayed.
  const summary = playSummaryForGame('match', ZERO)
  assert.equal(summary.played, false)
  assert.equal(summary.pctCorrect, null)
})

test('connections: unplayed with zero guesses and zero completed boards', () => {
  const summary = playSummaryForGame('connections', ZERO)
  assert.equal(summary.played, false)
  assert.equal(summary.pctCorrect, null)
})

test('connections: guesses without a completed board count as played, but % correct is null (denominator 0)', () => {
  const summary = playSummaryForGame('connections', { ...ZERO, guesses: 17 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, null)
})

test('connections: % correct is sum(groups_solved) / (4 * boards)', () => {
  // Mirrors the bug report's live numbers: board_complete n=7, group_solved n=16.
  const summary = playSummaryForGame('connections', { ...ZERO, guesses: 17, boards: 7, groupsSolvedSum: 16 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, Math.round((16 / (4 * 7)) * 100))
})

test('connections: an instant-abandon board_complete with zero guesses still counts as played', () => {
  const summary = playSummaryForGame('connections', { ...ZERO, boards: 1, groupsSolvedSum: 0 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, 0)
})

test('crossword: unplayed with zero checks and zero completed boards', () => {
  const summary = playSummaryForGame('crossword', ZERO)
  assert.equal(summary.played, false)
  assert.equal(summary.pctCorrect, null)
})

test('crossword: a check spent without a completed board counts as played, but % correct is null', () => {
  const summary = playSummaryForGame('crossword', { ...ZERO, checks: 1 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, null)
})

test('crossword: % correct is sum(entries_correct) / sum(entries_correct + entries_wrong + entries_not_attempted)', () => {
  const summary = playSummaryForGame('crossword', {
    ...ZERO,
    checks: 1,
    boards: 2,
    entriesCorrectSum: 30,
    entriesWrongSum: 6,
    entriesNotAttemptedSum: 8,
  })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, Math.round((30 / (30 + 6 + 8)) * 100))
})

test('crossword: a fully-not-attempted completed board does not divide by zero', () => {
  const summary = playSummaryForGame('crossword', { ...ZERO, boards: 1, entriesNotAttemptedSum: 22 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, 0)
})

test("unknown (legacy pre-game_type) bucket uses the question_answered vocabulary", () => {
  const summary = playSummaryForGame('unknown', { ...ZERO, answered: 4, correct: 2 })
  assert.equal(summary.played, true)
  assert.equal(summary.pctCorrect, 50)
})

// pooledAccuracyPct backs the dashboard's top-level "Accuracy" stat
// (app/dashboard/page.tsx) -- one ratio across every game the student has played,
// summing numerators and denominators (never averaging per-game percentages, which
// would weight a 4-item Connections board the same as a 100-question quiz).

test('pooledAccuracyPct: no activity at all returns null', () => {
  assert.equal(pooledAccuracyPct([]), null)
  assert.equal(pooledAccuracyPct([{ gameId: 'quiz-normal', ...ZERO }]), null)
})

test('pooledAccuracyPct: board-only student (connections + crossword) sums across both games', () => {
  const byGame = [
    { gameId: 'connections', ...ZERO, guesses: 17, boards: 7, groupsSolvedSum: 16 },
    {
      gameId: 'crossword',
      ...ZERO,
      checks: 1,
      boards: 2,
      entriesCorrectSum: 30,
      entriesWrongSum: 6,
      entriesNotAttemptedSum: 8,
    },
  ]
  // numerator 16 + 30 = 46, denominator (4*7=28) + (30+6+8=44) = 72
  assert.equal(pooledAccuracyPct(byGame), Math.round((46 / 72) * 100))
})

test('pooledAccuracyPct: question-only student (quiz + choose-word) sums across both games', () => {
  const byGame = [
    { gameId: 'quiz-normal', ...ZERO, answered: 20, correct: 6 },
    { gameId: 'choose-word', ...ZERO, answered: 20, correct: 7 },
  ]
  // numerator 6 + 7 = 13, denominator 20 + 20 = 40
  assert.equal(pooledAccuracyPct(byGame), Math.round((13 / 40) * 100))
})

// lastPlayedAt backs the dashboard's top-level "Last played" stat
// (app/api/stats/route.ts's last_played_at aggregate) -- pure mirror of that SQL's
// filter so the recency predicate is unit-testable without a DB.

test('lastPlayedAt: no activity at all returns null', () => {
  assert.equal(lastPlayedAt([]), null)
})

test('lastPlayedAt: match board issued but never submitted (board_token_issued only) returns null', () => {
  // board_token_issued is serving, not play -- same rule playSummaryForGame's played
  // predicate uses (see the "match: a board issued but never submitted" test above).
  const events = [{ eventType: 'board_token_issued', createdAt: '2026-08-21T12:00:00.000Z' }]
  assert.equal(lastPlayedAt(events), null)
})

test('lastPlayedAt: picks the most recent genuine-play event across mixed event types', () => {
  // Mirrors the bug report's live sequence for s_nRRI3O8-QB-xzxMc: an older
  // question_answered row, then more recent connections and crossword activity --
  // the max must be the latest one regardless of which game or event type wrote it.
  const events = [
    { eventType: 'question_answered', createdAt: '2026-08-20T09:00:00.000Z' },
    { eventType: 'board_complete', createdAt: '2026-08-21T14:19:55.000Z' }, // connections
    { eventType: 'check_spent', createdAt: '2026-08-21T14:20:30.000Z' }, // crossword
    { eventType: 'round_stop', createdAt: '2026-08-21T14:21:15.000Z' }, // decline-to-continue, not play
  ]
  assert.equal(lastPlayedAt(events), '2026-08-21T14:20:30.000Z')
})

test('pooledAccuracyPct: mixed student -- question-based and board-based games pool into one ratio', () => {
  // Mirrors the bug report's live numbers for s_nRRI3O8-QB-xzxMc: quiz-normal 6/20,
  // choose-word 7/20, connections 16/28, crossword 1/35 -- pooled numerator 30,
  // denominator 103, ~29%.
  const byGame = [
    { gameId: 'quiz-normal', ...ZERO, answered: 20, correct: 6 },
    { gameId: 'choose-word', ...ZERO, answered: 20, correct: 7 },
    { gameId: 'connections', ...ZERO, boards: 7, groupsSolvedSum: 16 },
    {
      gameId: 'crossword',
      ...ZERO,
      boards: 5,
      entriesCorrectSum: 1,
      entriesWrongSum: 0,
      entriesNotAttemptedSum: 34,
    },
  ]
  assert.equal(pooledAccuracyPct(byGame), Math.round((30 / 103) * 100))
})
