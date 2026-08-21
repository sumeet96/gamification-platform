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

export function playSummaryForGame(gameId: string, c: GameActivityCounts): GamePlaySummary {
  switch (gameId) {
    case 'connections': {
      const played = c.guesses > 0 || c.boards > 0
      const denom = 4 * c.boards
      const pctCorrect = denom > 0 ? Math.round((c.groupsSolvedSum / denom) * 100) : null
      return { played, pctCorrect }
    }
    case 'crossword': {
      const played = c.checks > 0 || c.boards > 0
      const denom = c.entriesCorrectSum + c.entriesWrongSum + c.entriesNotAttemptedSum
      const pctCorrect = denom > 0 ? Math.round((c.entriesCorrectSum / denom) * 100) : null
      return { played, pctCorrect }
    }
    default: {
      // quiz-normal, quiz-rapid, choose-word, match, and the legacy 'unknown'
      // (pre-db/004) bucket all share the question_answered/is_correct vocabulary.
      const played = c.answered > 0
      const pctCorrect = c.answered > 0 ? Math.round((c.correct / c.answered) * 100) : null
      return { played, pctCorrect }
    }
  }
}
