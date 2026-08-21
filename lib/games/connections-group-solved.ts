// DB-touching glue for Connections' group_solved event -- extracted out of
// app/api/connections/submit/route.ts (Finding 2 fix, GPT-5.6 Sol review, 21
// Aug 2026) purely so it is testable under node's native test runner without
// pulling in next/headers: route.ts imports lib/auth/current-student.ts at
// module scope, which imports next/headers, and that is unresolvable under
// `node --test` (see tests/answer-commit.test.ts's own header on why
// attributeStudent isn't covered there for the same reason). Same
// relationship lib/games/crossword-lever.ts and lib/game/round-lever.ts have
// to their route callers -- Neon-only glue kept out of the route file so the
// query itself can be exercised with a fake `sql` tag.
//
// Confirmed failure mode this closes: guess_submitted commits (its own ON
// CONFLICT (question_id, guess_hash) dedupe target), the following
// group_solved insert then fails and the request 500s; a client retry of the
// SAME guess hits guess_submitted's dedupe and returns the "already guessed"
// 409 straight off `evaluation` (a pure function) without ever reattempting
// group_solved -- since board_complete's groupsSolved/score are counted
// directly off group_solved rows (route.ts's boardProgress), the group is
// permanently undercounted.
//
// CORRECTED 21 Aug 2026: the first version of this fix (same day) shipped a
// `with lock as (select pg_advisory_xact_lock(hashtext(nonce),
// group_ordinal)), already as (...) insert ... where not exists (...)`
// statement and claimed the lock CTE serialized concurrent attempts for the
// same (nonce, group_ordinal). It did not. Postgres prunes an unreferenced,
// non-data-modifying CTE at plan time (SS_process_ctes:
// `cterefcount == 0 && CMD_SELECT`) -- `lock` was referenced nowhere, only
// `already` was -- so the advisory lock never executed. Confirmed against
// the live pilot DB: `EXPLAIN VERBOSE` on the exact insert shape showed
// `Insert on public.events -> InitPlan 1 -> Result + One-Time Filter`, no
// advisory-lock node in the plan, and a timed comparison (`with lock as
// (select pg_sleep(5)), already as (...) select 1 where not exists (...)`
// returned in 378ms vs 5741ms for a bare `select pg_sleep(5)`) proved the
// lock never blocked anything. What actually shipped was a bare
// `insert ... where not exists (...)`, which cannot close a read-then-write
// race on its own: two overlapping statements can each pass the not-exists
// check before either commits. A same-statement advisory lock would have
// been the wrong instrument even if it had executed -- under READ COMMITTED
// the statement's snapshot is taken before execution, so a waiter blocking
// mid-statement can never see the winner's just-committed row.
//
// The fix now is what events_guess_submitted_uidx (db/007) already does for
// the sibling guess_submitted dedupe on this same table: a real partial
// unique index -- events_group_solved_uidx on (question_id, group_ordinal)
// where event_type = 'group_solved', added by
// db/033_add_group_solved_unique_index.sql (DRAFT, not yet applied -- see
// that file) -- with `insert ... on conflict (...) do nothing` targeting it.
// The database now makes both concurrent writers idempotent by construction:
// whichever commits first wins the row, the loser's insert is a documented
// no-op, and there is no window for both to succeed. This requires
// db/033 to be applied BEFORE any deploy of this file -- an ON CONFLICT
// clause with no matching unique/exclusion constraint present fails outright
// at query time. See db/033's header for the full apply-order note.
//
// Called from BOTH the first correct-guess path and the retry-recovery path
// in route.ts, so group_solved is written from exactly one place.

import type { NeonQueryFunction } from '@neondatabase/serverless'

type Sql = NeonQueryFunction<false, false>

export interface GroupSolvedArgs {
  sessionId: string
  courseId: string | null
  nonce: string
  boardId: string
  round: number | null
  groupOrdinal: number
  forced: boolean
  pointsPerGroup: number
}

export function insertGroupSolvedIfMissing(sql: Sql, args: GroupSolvedArgs) {
  return (studentId: string | null) =>
    sql`
      insert into events
        (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
         question_id, board_id, group_ordinal, is_forced, points_delta, adapt_granularity)
      values
        (${args.sessionId}, ${studentId}, ${studentId === null ? null : args.courseId}, 'group_solved', 'connections', ${null}, 'none', ${args.round},
         ${args.nonce}, ${args.boardId}, ${args.groupOrdinal}, ${args.forced}, ${args.pointsPerGroup}, 'board')
      on conflict (question_id, group_ordinal) where event_type = 'group_solved'
      do nothing
    `
}
