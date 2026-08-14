// Server-authoritative lever/time_limit derivation for the three ROUND-based
// games (quiz, choose-the-right-word, match) -- HIGH 1 gap-closure (14 Aug
// 2026, second independent adversarial review of the experimental-arm
// package). app/api/answer/route.ts, app/api/word/answer/route.ts and
// app/api/match/submit/route.ts used to take `lever` and `time_limit` straight
// off the request body and write them into `events` -- a devtools-tampered
// sessionStorage GameConfig (lib/game/game-context.tsx; configBelongsTo only
// checks ownerGameId, never re-validates lever/timeDose against the
// student's actual arm) could set config.lever='time' and an inflated
// config.timeDose and have both logged as truth. This module is the one
// place all three routes now go through instead: `lever` is a pure function
// of the arm alone (resolveArmLever, lib/game/experimental-arm.ts);
// `time_limit` additionally needs THIS ROUND's own streak so far, which
// lives only in the answering student's browser (LeverState is initialised
// fresh at round start and never persisted server-side between questions --
// see app/quiz/page.tsx's own fetch-pool effect) -- reconstructed here by
// replaying this (student, session, round)'s own prior `events` rows,
// oldest-first, through reconstructLeverState/resolveLever, exactly the
// pattern lib/games/crossword-lever.ts already uses for crossword's rolling
// per-student (not per-round) history. That file is the reference
// implementation this one generalises: same fail-open contract (a lookup
// error or empty history folds to streak 0, i.e. the slower/more generous
// base -- never a tighter window the student didn't earn), same
// "history must be oldest-first" ordering requirement.
//
// Kept out of lib/game/engine.ts on purpose, same reasoning as
// lib/games/crossword-lever.ts's own header: engine.ts stays pure/DB-free;
// this file is Neon-only glue built on top of it.
//
// Relative imports throughout (not the "@/*" alias), same constraint
// crossword-lever.ts's header documents: node's native TS test runner
// doesn't resolve that tsconfig alias, so this stays importable under plain
// `node --test`.

import type { NeonQueryFunction } from '@neondatabase/serverless'
import {
  type GameConfig,
  type Lever,
  type TimingProfile,
  reconstructLeverState,
  resolveLever,
  FIXED_DIFFICULTY,
} from './engine.ts'

type Sql = NeonQueryFunction<false, false>

/** The base, server-only config every round-lever reconstruction resolves
 *  against. `mode`/`ownerGameId` are inert placeholders GameConfig requires
 *  but this module never reads back; `fixedDifficulty` only matters for
 *  'adaptive', which is not reachable from an experimental arm today (see
 *  lib/game/experimental-arm.ts's armToLever) -- carried anyway so the type
 *  is satisfied, same posture as crossword-lever.ts's CROSSWORD_LEVER_CONFIG. */
function baseConfig(lever: Lever, timeDose: number): GameConfig {
  return { mode: 'none', lever, fixedDifficulty: FIXED_DIFFICULTY, ownerGameId: 'round-lever', timeDose }
}

/** Pure fold: this student's actual lever/dose plus the ordered
 *  (oldest-first) correctness history of everything already scored in this
 *  round, folded into the time_limit (seconds) the NEXT question/board in
 *  this round should be logged with. Exported separately from the
 *  DB-touching resolver below so it is unit-testable with no database --
 *  the same split crossword-lever.ts's header describes between itself and
 *  lib/games/crossword.ts's pure grading helpers. */
export function resolveRoundTimeLimit(
  lever: Lever,
  timeDose: number,
  history: readonly boolean[],
  profile: TimingProfile
): number {
  const config = baseConfig(lever, timeDose)
  const state = reconstructLeverState(config, history)
  return resolveLever(config, state, profile).timeLimit
}

export interface RoundHistoryQuery {
  sql: Sql
  studentId: string
  sessionId: string
  round: number | null
  gameType: string
  eventType: 'question_answered' | 'board_complete'
}

/** DB glue: this (student, session, round, game_type, event_type)'s own
 *  prior rows, oldest-first (reconstructLeverState/advanceLeverState are
 *  order-sensitive -- lib/game/engine.ts). Fails open to an EMPTY history on
 *  any query error, exactly crossword-lever.ts's own contract: losing
 *  "reflect this round's streak so far" is a data-quality regression, never
 *  the scoring-integrity property this module protects -- a lost lookup
 *  only ever produces the SLOWER, streak-0 base window, never a tighter one
 *  the student couldn't have earned. */
async function loadRoundHistory(q: RoundHistoryQuery, logLabel: string): Promise<boolean[]> {
  try {
    const rows = (await q.sql`
      select is_correct
      from events
      where event_type = ${q.eventType}
        and game_type = ${q.gameType}
        and session_id = ${q.sessionId}
        and round is not distinct from ${q.round}
        and student_id = ${q.studentId}
      order by id asc
    `) as Array<{ is_correct: boolean | null }>
    return rows.map((r) => r.is_correct === true)
  } catch (err) {
    console.error(`${logLabel}: round lever-history lookup failed, falling back to streak 0`, err)
    return []
  }
}

/** The full server-authoritative resolution every scoring route calls for
 *  `time_limit`. `lever` is passed in already resolved (resolveArmLever(arm),
 *  no DB needed) -- this function's only job is `time_limit`, and it returns
 *  null whenever the lever is not 'time', matching the pre-existing CLIENT
 *  convention this replaces (see app/quiz/page.tsx's own comment: "time_limit
 *  is only meaningful (and only logged) for the time lever") rather than
 *  logging a pinned number nobody asked for.
 *
 *  Under a non-'time' lever ('none' -- the only other value an arm can
 *  resolve to today -- or, were it ever reachable, 'adaptive'), the history
 *  query is skipped outright: not just an optimisation, resolveLever's own
 *  non-'time' branches ignore `state` entirely, so an unassigned student's
 *  time_limit would be the pinned profile base regardless -- except this
 *  function returns null for that case per the paragraph above, so the
 *  query is simply dead weight avoided.
 *
 *  `historyQuery` is null whenever the caller has no authenticated student
 *  to scope the lookup to (no session) -- in practice this also always means
 *  `lever === 'none'` (resolveArmLever of a null arm requires a session), so
 *  the two guards overlap, but both are checked explicitly rather than
 *  assumed. */
export async function resolveRoundLeverTimeLimit(
  lever: Lever,
  timeDose: number,
  profile: TimingProfile,
  historyQuery: RoundHistoryQuery | null,
  logLabel: string
): Promise<number | null> {
  if (lever !== 'time') return null
  const history = historyQuery ? await loadRoundHistory(historyQuery, logLabel) : []
  return resolveRoundTimeLimit(lever, timeDose, history, profile)
}
