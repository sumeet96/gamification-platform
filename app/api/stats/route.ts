import { getSql } from '@/lib/db/client'
import { getCurrentStudent } from '@/lib/auth/current-student'
import { potentialForGame } from '@/lib/games/potential'
import { playSummaryForGame, pooledAccuracyPct } from '@/lib/games/play-summary'

// GET /api/stats — lifetime totals for the signed-in student, read straight from the
// events table. This is what makes the dashboard survive logout/login: session.ts state
// lives in sessionStorage and is wiped on every identity transition, but every event this
// student ever produced is already sitting in the DB. student_id is never accepted from
// the query string or body — identity comes from the session cookie only, exactly as in
// app/api/events/route.ts.
//
// potentialForGame lives in lib/games/potential.ts (moved out of this file so it's
// importable under `node --test` without dragging in getCurrentStudent's next/headers
// dependency) -- see that file for the per-points-shape formula.

export async function GET() {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // `gross` is the sum of positive points_delta only (points earned before negative
  // marking is subtracted); `net` (unchanged) is gross minus penalties. `byGame` groups
  // rows by the `game_type` column added in db/004_add_event_metrics.sql — rows written
  // before that migration have game_type = null and are bucketed under 'unknown' rather
  // than dropped, so lifetime totals still reconcile.
  //
  // Package A1 (match) split a board's payout across two row types: a `question_answered`
  // row per pair carrying only the per-pair accrual, and one `board_complete` row per
  // board carrying `bonus + floor`. Both are real, non-overlapping parts of the same
  // board's payout (see app/api/match/submit/route.ts), so `net`/`gross`/`by_game.net`
  // now sum points_delta over BOTH event types -- dropping board_complete was undercounting
  // every match board by its bonus/floor. `answered`/`correct`/`wrong` deliberately stay
  // scoped to `question_answered` only: a board_complete row is a payout receipt, not an
  // answered item, and counting it here would inflate "items answered" for match.
  //
  // `potential` is computed in TypeScript (see potentialForGame above), not SQL, because
  // it needs the registry's per-game points shape, not a single flat constant.
  //
  // Single round trip: one statement with CTEs (game_agg computed once, folded into the
  // final row as jsonb) rather than a second query per game, to avoid an N+1 over games.
  try {
    const rows = (await sql`
      with base as (
        select *
        from events
        where student_id = ${student.id}
      ),
      game_agg as (
        select
          coalesce(game_type, 'unknown') as game_id,
          -- Review fix: an abandoned match board is a research record, not a
          -- student-facing statistic -- it must not inflate answered/boards
          -- (which feed potentialForGame) or correct (which feeds
          -- pooledAccuracyPct via lib/games/play-summary.ts), all computed from
          -- these three counts. The "game_type is distinct from 'match'" half
          -- of each condition scopes the exclusion to match ONLY: Connections
          -- and Crossword already write terminal_reason = 'abandoned' on their
          -- OWN board_complete rows (db/011's CHECK predates match), and their
          -- existing contribution to boards must not change here -- only
          -- match newly writes terminal_reason on question_answered rows at
          -- all, so quiz's (always-null terminal_reason) answered/correct are
          -- unaffected either way.
          count(*) filter (
            where event_type = 'question_answered'
              and (game_type is distinct from 'match' or terminal_reason is distinct from 'abandoned')
          )::int as answered,
          count(*) filter (
            where event_type = 'question_answered' and is_correct
              and (game_type is distinct from 'match' or terminal_reason is distinct from 'abandoned')
          )::int as correct,
          count(*) filter (
            where event_type = 'board_complete'
              and (game_type is distinct from 'match' or terminal_reason is distinct from 'abandoned')
          )::int as boards,
          -- Connections and Crossword never write question_answered (see
          -- app/api/connections/submit/route.ts and
          -- app/api/crossword/submit/route.ts's headers) -- these four extra
          -- aggregates are what lib/games/play-summary.ts's playSummaryForGame
          -- needs to compute "played" and "% correct" from THEIR OWN event
          -- vocabulary instead of reading a permanently-zero answered/correct.
          -- guess_submitted/check_spent are genuine per-item play activity
          -- (unlike board_token_issued, which is mere serving); groups_solved/
          -- entries_* live only on board_complete rows (db/schema.sql, the
          -- events table's Connections/Crossword columns).
          count(*) filter (where event_type = 'guess_submitted')::int as guesses,
          count(*) filter (where event_type = 'check_spent')::int as checks,
          coalesce(sum(groups_solved) filter (where event_type = 'board_complete'), 0)::int as groups_solved_sum,
          coalesce(sum(entries_correct) filter (where event_type = 'board_complete'), 0)::int as entries_correct_sum,
          coalesce(sum(entries_wrong) filter (where event_type = 'board_complete'), 0)::int as entries_wrong_sum,
          coalesce(sum(entries_not_attempted) filter (where event_type = 'board_complete'), 0)::int as entries_not_attempted_sum,
          -- Package A5 FIX 3 (adversarial review, 7 Aug 2026): Connections'
          -- accrual (perGroup x groupsSolved) lives on group_solved, not on
          -- question_answered or board_complete -- see app/api/connections/
          -- submit/route.ts's header for the full split. Without
          -- 'group_solved' in both this filter and the one below, Connections
          -- points never reached this total at all (board_complete alone only
          -- ever carried mistakeCost+bonus+floor). Safe to widen: no other
          -- game ever writes a 'group_solved' row (an in-list value, not a
          -- backtick anywhere in here), so this cannot change what quiz's or
          -- match's net/gross already meant.
          coalesce(
            sum(points_delta) filter (where event_type in ('question_answered', 'board_complete', 'group_solved')),
            0
          )::int as net
        from base
        -- Widened to also admit guess_submitted/check_spent rows into this CTE
        -- so the two new count() aggregates above have something to count.
        -- Safe: every OTHER aggregate here (net, answered, correct, boards)
        -- already scopes itself with its own filter (where event_type = ...)
        -- clause, so admitting more event types into the FROM/WHERE cannot
        -- change any of their values -- it only adds rows those filters were
        -- already excluding anyway.
        where event_type in (
          'question_answered', 'board_complete', 'group_solved', 'guess_submitted', 'check_spent'
        )
        group by coalesce(game_type, 'unknown')
      )
      select
        coalesce(sum(points_delta) filter (where event_type in ('question_answered', 'board_complete', 'group_solved')), 0)::int as net,
        coalesce(
          sum(points_delta) filter (where event_type in ('question_answered', 'board_complete', 'group_solved') and points_delta > 0),
          0
        )::int as gross,
        count(*) filter (where event_type = 'question_answered')::int as answered,
        count(*) filter (where event_type = 'question_answered' and is_correct)::int as correct,
        count(*) filter (where event_type = 'question_answered' and is_correct = false)::int as wrong,
        -- Package A5 fix (7 Aug 2026): Connections never writes question_answered
        -- (it writes guess_submitted/group_solved/board_complete instead, see
        -- app/api/connections/submit/route.ts), so counting rounds off
        -- question_answered alone silently read zero for a Connections-only
        -- student. board_complete is a safe addition here, not a double-count:
        -- match already writes both a board_complete AND a question_answered
        -- per pair for the same (session_id, round) on every completed board
        -- (app/api/match/submit/route.ts writes all BOARD_SIZE pair rows
        -- unconditionally), so match's existing rounds_played figure is
        -- unchanged -- the round was already counted via question_answered.
        count(distinct (session_id, round)) filter (where event_type in ('question_answered', 'board_complete'))::int as rounds_played,
        count(*) filter (where event_type = 'round_continue')::int as continues,
        count(distinct session_id)::int as sessions,
        -- Same bug class as play-summary.ts's playSummaryForGame: this used to be
        -- max(created_at) over question_answered alone, so a student who only ever
        -- played Connections/Crossword (guess_submitted/check_spent/board_complete,
        -- never question_answered) showed a "last played" that never moved no matter
        -- how recently they played. Widened to the exact same event vocabulary
        -- playSummaryForGame treats as genuine play across every game -- NOT
        -- board_token_issued, which is serving, not play (a board issued but never
        -- submitted must not bump this).
        (select max(created_at) from base where event_type in (
          'question_answered', 'guess_submitted', 'check_spent', 'board_complete'
        ))::text as last_played_at,
        (select coalesce(jsonb_agg(game_agg), '[]'::jsonb) from game_agg) as by_game
      from base
    `) as Array<{
      net: number
      gross: number
      answered: number
      correct: number
      wrong: number
      rounds_played: number
      continues: number
      sessions: number
      last_played_at: string | null
      by_game: Array<{
        game_id: string
        answered: number
        correct: number
        boards: number
        guesses: number
        checks: number
        groups_solved_sum: number
        entries_correct_sum: number
        entries_wrong_sum: number
        entries_not_attempted_sum: number
        net: number
      }>
    }>

    const row = rows[0] ?? {
      net: 0, gross: 0, answered: 0, correct: 0, wrong: 0, rounds_played: 0, continues: 0, sessions: 0,
      last_played_at: null, by_game: [],
    }
    const { last_played_at, by_game, ...rest } = row
    const potential = by_game.reduce((sum, g) => sum + potentialForGame(g.game_id, g.answered, g.boards), 0)
    // One GameActivityCounts per game, built once and reused below by both
    // pooledAccuracyPct (the headline "Accuracy" stat) and playSummaryForGame (the
    // per-tile played/pctCorrect) -- same shape the db row already carries, just renamed
    // to the camelCase field names those two functions expect.
    const activity = by_game.map((g) => ({
      gameId: g.game_id,
      answered: g.answered,
      correct: g.correct,
      boards: g.boards,
      guesses: g.guesses,
      checks: g.checks,
      groupsSolvedSum: g.groups_solved_sum,
      entriesCorrectSum: g.entries_correct_sum,
      entriesWrongSum: g.entries_wrong_sum,
      entriesNotAttemptedSum: g.entries_not_attempted_sum,
    }))
    // Top-level "Accuracy" (app/dashboard/page.tsx) used to come from lifetime
    // question_answered/is_correct alone, which -- same bug as the per-game tiles above --
    // left Connections and Crossword activity out of the headline number entirely. It's now
    // lib/games/play-summary.ts's pooledAccuracyPct: one ratio across every game the
    // student has played, summing each game's own numerator/denominator
    // (correctRatioForGame -- the same definition the tiles use, not a second copy of it)
    // and dividing once. Deliberately NOT an average of per-game percentages, which would
    // weight a 4-item Connections board the same as a 100-question quiz. Null (never 0%)
    // when nothing is countable yet.
    const accuracyPct = pooledAccuracyPct(activity)
    return Response.json({
      ok: true,
      ...rest,
      potential,
      accuracyPct,
      lastPlayedAt: last_played_at,
      // played/pctCorrect come from lib/games/play-summary.ts's playSummaryForGame,
      // not from answered/correct directly -- Connections and Crossword never write
      // question_answered, so a naive `answered > 0` reads permanently unplayed for
      // both even after real play (see that module's header for the full bug).
      byGame: by_game.map((g, i) => {
        const summary = playSummaryForGame(g.game_id, activity[i])
        return {
          gameId: g.game_id,
          answered: g.answered,
          correct: g.correct,
          boards: g.boards,
          net: g.net,
          played: summary.played,
          pctCorrect: summary.pctCorrect,
        }
      }),
    })
  } catch (err) {
    console.error('stats: lifetime aggregate query failed', err)
    return Response.json({ ok: false, error: 'failed to load stats' }, { status: 500 })
  }
}
