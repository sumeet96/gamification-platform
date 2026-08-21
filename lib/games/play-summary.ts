// Extracted from app/api/stats/route.ts (same reasoning as lib/games/potential.ts's own
// header: importable under `node --test` without pulling in getCurrentStudent ->
// next/headers). Pure function: no DB, no session, no request.
//
// BUG: app/api/stats/route.ts used to compute every game's "played" and "% correct"
// signal from `question_answered`/`is_correct` alone. That is the right vocabulary for
// quiz-normal, quiz-rapid, choose-word and match (match's per-pair question_answered rows
// are only ever written once a board actually completes -- app/api/match/submit/route.ts
// -- so "answered > 0" already means "genuinely played" for match too). Connections and
// Crossword never write question_answered at all: Connections' play vocabulary is
// guess_submitted / group_solved / board_complete, Crossword's is check_spent /
// board_complete (see app/api/connections/submit/route.ts and
// app/api/crossword/submit/route.ts). Counting only question_answered left both of those
// games permanently reading 0 answered, so the dashboard (app/dashboard/page.tsx) showed
// "Not played yet" no matter how much a student actually played.
//
// "Played" per game, using each game's OWN vocabulary for genuine interaction (not mere
// board issuance -- a `board_token_issued` row is serving, not play, which is why match
// stays correctly unplayed on nothing but that event type):
//   - quiz-normal / quiz-rapid / choose-word / match: at least one question_answered row.
//   - connections: at least one guess_submitted (a real guess was made) OR at least one
//     board_complete (covers the edge case of an instant-abandon with zero guesses, which
//     is still a genuine terminal action on a served board).
//   - crossword: at least one check_spent (a real check was spent) OR at least one
//     board_complete (same edge-case reasoning as connections).
//
// "% correct" is a proportion of available items answered correctly, uniform in MEANING
// though the expression differs per game (columns live in different places -- see
// db/schema.sql's events table):
//   - quiz-normal / quiz-rapid / choose-word / match: correct / answered over
//     question_answered.
//   - connections: sum(groups_solved) / (4 * count(board_complete)) -- groups_solved is
//     0..4 per board, written on each board_complete row.
//   - crossword: sum(entries_correct) / sum(entries_correct + entries_wrong +
//     entries_not_attempted) -- all three columns live on board_complete rows.
// Returns null (never 0) when the relevant denominator is zero, so the caller can render
// nothing instead of a misleading "0% correct".

export interface GameActivityCounts {
  answered: number // question_answered count
  correct: number // question_answered count where is_correct
  boards: number // board_complete count
  guesses: number // guess_submitted count (connections)
  checks: number // check_spent count (crossword)
  groupsSolvedSum: number // sum(groups_solved) over this game's board_complete rows
  entriesCorrectSum: number // sum(entries_correct) over board_complete rows
  entriesWrongSum: number // sum(entries_wrong) over board_complete rows
  entriesNotAttemptedSum: number // sum(entries_not_attempted) over board_complete rows
}

export interface GamePlaySummary {
  played: boolean
  pctCorrect: number | null // 0-100, rounded; null when the denominator is zero
}

// The one definition of "correct" per game, as a raw (numerator, denominator) pair --
// not yet turned into a percentage. Added so the dashboard's top-level "Accuracy" stat
// (app/dashboard/page.tsx) can pool these across every game a student has played (sum
// numerators, sum denominators, divide once) instead of averaging per-game percentages,
// which would wrongly weight a 4-item Connections board the same as a 100-question quiz.
// playSummaryForGame below is now a thin wrapper: it calls this and turns the ratio into
// a rounded percentage. Do not reintroduce a second copy of these expressions anywhere
// else -- this function is the only place "correct" is defined.
export interface CorrectRatio {
  numerator: number
  denominator: number
}

export function correctRatioForGame(gameId: string, c: GameActivityCounts): CorrectRatio {
  switch (gameId) {
    case 'connections':
      return { numerator: c.groupsSolvedSum, denominator: 4 * c.boards }
    case 'crossword':
      return {
        numerator: c.entriesCorrectSum,
        denominator: c.entriesCorrectSum + c.entriesWrongSum + c.entriesNotAttemptedSum,
      }
    default:
      // quiz-normal, quiz-rapid, choose-word, match, and the legacy 'unknown'
      // (pre-db/004) bucket all share the question_answered/is_correct vocabulary.
      return { numerator: c.correct, denominator: c.answered }
  }
}

// The exact event vocabulary that counts as "genuine play" for a last-played
// timestamp -- app/api/stats/route.ts's `last_played_at` aggregate filters on this
// same list (kept in sync by eye, since the SQL can't import a TS array into an `in
// (...)` clause). It used to filter on `question_answered` alone, which left a
// student who only ever played Connections/Crossword (guess_submitted/check_spent/
// board_complete, never question_answered) with a "Last played" that never moved.
// `board_token_issued` is deliberately absent: a board served but never submitted is
// serving, not play, same rule playSummaryForGame's played predicate already uses.
export const PLAY_EVENT_TYPES = [
  'question_answered',
  'guess_submitted',
  'check_spent',
  'board_complete',
] as const

export function isPlayEvent(eventType: string): boolean {
  return (PLAY_EVENT_TYPES as readonly string[]).includes(eventType)
}

// Pure mirror of the `last_played_at` SQL aggregate, for unit testing without a DB
// (same reasoning as this file's other pure functions). Returns the ISO timestamp of
// the most recent genuine-play event, or null when there is none.
export function lastPlayedAt(events: Array<{ eventType: string; createdAt: string }>): string | null {
  let max: string | null = null
  for (const e of events) {
    if (!isPlayEvent(e.eventType)) continue
    if (max === null || new Date(e.createdAt).getTime() > new Date(max).getTime()) max = e.createdAt
  }
  return max
}

export function playSummaryForGame(gameId: string, c: GameActivityCounts): GamePlaySummary {
  const { numerator, denominator } = correctRatioForGame(gameId, c)
  const pctCorrect = denominator > 0 ? Math.round((numerator / denominator) * 100) : null
  switch (gameId) {
    case 'connections':
      return { played: c.guesses > 0 || c.boards > 0, pctCorrect }
    case 'crossword':
      return { played: c.checks > 0 || c.boards > 0, pctCorrect }
    default:
      return { played: c.answered > 0, pctCorrect }
  }
}

// The dashboard's top-level "Accuracy" stat (app/dashboard/page.tsx), pooled across every
// game the student has played. Sums each game's own numerator and denominator
// (correctRatioForGame above -- the SAME definition the per-game tiles use, never a second
// copy of it) and divides once, so a 4-item Connections board and a 100-question quiz
// contribute proportionally to their size instead of being averaged as equal percentages.
// Null (never 0) when nothing is countable yet, so the caller renders nothing rather than
// a misleading "0%".
export function pooledAccuracyPct(byGame: Array<{ gameId: string } & GameActivityCounts>): number | null {
  const totals = byGame.reduce(
    (acc, g) => {
      const { numerator, denominator } = correctRatioForGame(g.gameId, g)
      return { numerator: acc.numerator + numerator, denominator: acc.denominator + denominator }
    },
    { numerator: 0, denominator: 0 }
  )
  return totals.denominator > 0 ? Math.round((totals.numerator / totals.denominator) * 100) : null
}
