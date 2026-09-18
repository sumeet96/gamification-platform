import { NeonDbError } from '@neondatabase/serverless'
import { randomUUID } from 'node:crypto'
import { getSql } from '@/lib/db/client'
import { isEventsStudentFkViolation } from '@/lib/db/fk-violation'
import { getCurrentStudent, getCurrentStudentArmResult, resolveActiveCourseIdUncached, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { resolveArmLever } from '@/lib/game/experimental-arm'
import type { EventLever } from '@/lib/game/engine'
import {
  readBoardToken, isTokenCurrent, BOARD_TOKEN_ISSUED_EVENT_TYPE, BOARD_TOKEN_TTL_SECONDS,
} from '@/lib/auth/board-token'
import { getGame } from '@/lib/games/registry'
import { attributeStudent, insertAnswerAtomic } from '@/lib/game/answer-commit'
import { parseSafeInt32 } from '@/lib/game/safe-int32'
import {
  gradeEntry, gradeBoard, checkBudget, checkTierForOrdinal, scoreBoard, timeBonusFor, checkEntryCells,
  applyCheckedWrongOverride,
  type CrosswordBoard, type Direction, type GridState, type BoardGrading,
} from '@/lib/games/crossword'
import { resolveCrosswordServeAnchor, claimCrosswordCheckSlot } from '@/lib/games/crossword-serve-anchor'
import { acknowledgeBoardProgress, isAttemptExpired, loadBoundBoardAttempt } from '@/lib/games/board-attempt'

// POST /api/crossword/submit -- scores crossword play (package A6).
// Mirrors app/api/connections/submit/route.ts's security shape (board-token
// verification, the latest-nonce supersession check, cookie-only student
// attribution, board reconstruction with a live-itemIds match against the
// token's claim) but, like that route, ONE handler covers TWO operations,
// distinguished by `body.kind`:
//
//   'check'    -- spend one budgeted hint on a single named entry. Fired
//                 repeatedly during a board.
//   'complete' -- the board ends (solved / abandoned). Fired once.
//
// Never trusts a client-supplied score, correct/wrong/not-attempted tally,
// or checks-used count (CLAUDE.md, stated explicitly for this class of
// change): `checksUsed` is always recomputed by COUNTING this board serve's
// own already-committed `check_spent` events, never read from the request
// body, in BOTH handlers. A 'complete' grades the FULL board server-side via
// gradeBoard() against crossword_entries' own answers, never anything the
// client asserts about which entries it filled correctly.
//
// THE ANSWER KEY (crossword_entries.fragment, as CrosswordEntry.answer) is
// reconstructed here from the DB and never leaves this route except inside
// `reveal` on an actual 'complete' response -- see that handler below.
//
// TIME LEVER (added 8 Aug 2026, server + pure-logic slice; HARDENED same day
// after two independent adversarial reviews -- HIGH 2 and MED 3 below):
// crossword declares `lever: 'time'` (lib/games/registry.ts) and this route
// is where it is actually consumed -- resolveLever() is the one chokepoint
// every game is supposed to read (AGENTS.md), and 'complete' below is the
// only place that happens for crossword. Several things follow, all
// load-bearing:
//   - `body.time_taken_ms` (the CLIENT's own clock, from page.tsx's
//     boardStartRef) is still logged, unchanged, into the existing
//     `time_taken_ms` column -- for research comparison ONLY, never for
//     scoring.
//   - The value that actually gates GridPoints.maxTimeBonus is a SEPARATE,
//     SERVER-authoritative elapsed time, computed entirely inside Postgres
//     (never via this app server's own clock, so app-server/DB clock skew
//     cannot leak in) and logged into `server_time_taken_ms`
//     (db/015_add_crossword_time_lever.sql).
//   - HIGH 2 FIX (original pass): that elapsed time, and the check budget,
//     are no longer scoped to THIS request's own token nonce. A GET mints a
//     fresh `board_served` row (and nonce) every time it is called; with one
//     live board, re-GETing after solving offline used to reset both the
//     clock and the check budget to zero, because the old code measured
//     elapsed off the CURRENT nonce's own `board_served` row and counted
//     checks by `question_id = nonce`. `lib/games/crossword-serve-anchor.ts`'s
//     `resolveCrosswordServeAnchor` anchors the elapsed clock to the OLDEST
//     un-completed `board_served` row for this (student, board) within the
//     board token's own TTL -- a re-GET can no longer farm a fresh clock --
//     and a genuine break longer than the TTL still starts a fresh cycle
//     rather than locking the student out of their own board (see that
//     module's docstring for the full exploit/innocent-reload trace). See
//     the SECOND PASS note below for why the check-budget half of this fix
//     needed revisiting.
//   - MED 3 FIX: the full-bonus WINDOW itself (seconds) is no longer
//     independently re-resolved here. board/route.ts now SNAPSHOTS the
//     window it showed the student onto that GET's own board_token_issued
//     row (`time_limit` column) at issue time; this route reads that
//     snapshot back (see the `latestTimeLimitSeconds` lookup below, folded
//     into the same query that already checks token supersession) instead
//     of calling resolveCrosswordTimeWindowSeconds a second time -- so the
//     window a student is scored against can never drift from the one they
//     were shown, even if another crossword board completes in between.
//
// PER-LETTER CHECK (added 8 Aug 2026, same day: `check` started returning
// checkEntryCells' full auto-correction -- every wrong cell's correct
// letter, not just right/wrong -- lib/games/crossword.ts). HARDENED the SAME
// day after TWO MORE independent adversarial reviews of THAT diff, which
// found the check budget had become an answer-key oracle bounded only by how
// many times the budget could be under-counted. Three fixes, findings
// renumbered fresh for this review (do not confuse with the TIME LEVER
// block's own HIGH 2 / MED 3 above, a different, earlier review):
//   - HIGH 1: an insert failure (e.g. a client-triggerable int4 overflow on
//     `round`/`time_taken_ms`, see parseSafeInt32 below) used to still let
//     the response carry `cells` and never counted against the budget --
//     unlimited free checks. Fixed two ways: `round`/`time_taken_ms` are now
//     validated as safe int32s and rejected at the door, and `cells` is now
//     emitted ONLY once the check_spent insert is CONFIRMED committed (see
//     insertBestEffort's docstring and the 'check' handler's fail-closed
//     rewrite below).
//   - HIGH 2 SECOND PASS: `checksUsed`/`checkedWrongEntries` were still
//     scoped to `resolveServeAnchor`'s own anchor (the oldest UN-COMPLETED
//     `board_served` row) -- so `complete`ing a board (even with an empty
//     grid, net 0 cost) and re-GETing dropped the just-completed anchor out
//     of eligibility and reset both to zero. `checksSpentWithinTtl`/
//     `checkedWrongEntriesWithinTtl` (lib/games/crossword-serve-anchor.ts)
//     replaced the anchor-relative cutoff with a plain token-TTL window,
//     irrespective of completion -- see that module's "SECOND FIX" header.
//     SUPERSEDED 9 Aug 2026 (four-finding adversarial review of the two-tier
//     diff, THIRD FIX): the TTL-wide window over-corrected -- it also
//     survived a GENUINE round boundary, so "keep going -> next round" on the
//     same board carried round 1's exhausted budget and hard-checked-wrong
//     flags into round 2. `checksSpentSinceAnchor`/
//     `checkedWrongEntriesSinceAnchor` (same file) restore the anchor-relative
//     cutoff -- now tier-aware -- which resets cleanly at a real
//     `board_complete` while still surviving a mid-cycle re-GET. See that
//     module's "THIRD FIX" header for why the two-tier mechanic makes this the
//     right trade now (a reset cycle is capped at 3 hard-checked entries and
//     costs a logged, negative-net completed round).
//   - MED 3: the pre-existing checksUsedBefore-then-insert race (documented
//     below, in the 'check' handler, as an accepted budget-count limitation
//     mirroring db/012) stopped being merely a budget nuisance once `check`
//     started returning letters -- N concurrent requests now leaked N
//     entries regardless of budget. `check_ordinal` (db/018) makes the
//     check_spent INSERT itself the lock, so a losing request gets a plain
//     insert failure (and, via the HIGH 1 fix, no `cells`) instead of a free
//     answer.
//     SUPERSEDED 9 Aug 2026 (SECOND-OPINION REVIEW FIX, HIGH finding on the
//     two-tier check diff): db/018's lock was keyed to `question_id =
//     tokenPayload.nonce` -- the REQUESTING call's own token nonce -- on the
//     stated reasoning that a nonce is "cryptographically random and never
//     reused" so a concurrent burst could only ever race under one live
//     nonce. That reasoning missed that `isTokenCurrent` only rejects STALE
//     nonces, not concurrently-ISSUED ones: a client can mint N fresh nonces
//     at will (N cheap, repeated board GETs) before any check commits, drive
//     `checksUsedBefore` to the hard-tier threshold, then fire N concurrent
//     hard-check POSTs, one per nonce. Every request read its OWN nonce's
//     zero pre-increment check_spent count, passed the budget gate, and
//     computed `check_ordinal = 1` under its own distinct nonce -- db/018's
//     index never collided, so every request won and returned real
//     `correctLetter` values, an oracle bounded only by how many connections
//     the attacker opened. Fixed by keying both the count and the lock to the
//     SERVE CYCLE's own anchor nonce (`resolveCrosswordServeAnchor`'s
//     `ServeAnchor.nonce` -- the same anchor the budget gate below already
//     reads) instead of the current request's token nonce: every concurrently
//     -minted nonce in one cycle still resolves to the SAME anchor, so a
//     burst now collides on ONE ordinal via db/020's `(check_anchor_nonce,
//     check_ordinal)` unique index. db/018's column/index are NOT dropped
//     (additive-only) but are no longer the operative lock -- see
//     lib/games/crossword-serve-anchor.ts's own header note for the full
//     writeup and `resolveCheckSpentOrdinal`'s docstring for the replacement.
//     SUPERSEDED 9 Aug 2026, same day (ESCALATED review, below): the
//     read-then-compare gate this whole block still relied on (checksUsedBefore
//     read, then compared, then an insert locked separately) turned out to be
//     the real hole -- see the FOURTH FIX block.
//
// FOURTH FIX (9 Aug 2026, ESCALATED review of the two-tier check diff, HIGH
// finding): every fix above made the check_spent INSERT a stronger and
// stronger lock, but never touched the GATE in front of it -- `checksUsedBefore`
// (read below) was still a bare SELECT, then compared to `budget`, then
// (several lines later) an insert happened. A unique index only rejects two
// requests computing the IDENTICAL ordinal, which needs near-simultaneous
// reads; the NORMAL case is a STAGGERED concurrent burst, where each request
// reads a slightly higher live count than the last (earlier requests in the
// burst have already committed) and each computes its OWN distinct ordinal --
// none collide, all commit, past whatever budget was stated. Worse, `tier`
// (derived a few lines below from `checksUsedBefore + 1`) was ALSO read off
// that same stale snapshot: a burst arriving right after the 3 soft checks
// were spent could have every request in the burst independently read
// `checksUsedBefore = 3` and compute `tier = 'hard'` for a different named
// entry each -- arbitrary answer-key extraction in one burst, uncapped by the
// stated 3-hard-check budget. THE FIX: `claimCrosswordCheckSlot`
// (lib/games/crossword-serve-anchor.ts) replaces the read-then-compare gate
// with ONE atomic UPDATE against the anchor's own `board_served` row
// (db/021's `checks_claimed` column), row-locked by Postgres for the
// statement's lifetime -- both `ordinal` and `tier` are now derived
// EXCLUSIVELY from what that single statement returns, never from a prior
// SELECT. See that function's own docstring for the full mechanism and why it
// is genuinely airtight, not another patch on the same read-then-write shape.
//
// FIFTH FIX, SAME REVIEW (HIGH finding #2): `board_complete` (the 'complete'
// branch below) used to be inserted keyed to `tokenPayload.nonce` -- THIS
// request's own current token -- while the budget/tier machinery above has,
// since the THIRD FIX, anchored a cycle to the OLDEST un-completed
// `board_served` row. An ordinary mid-board page refresh mints a fresh
// `board_served` row and nonce; `isTokenCurrent` then requires the eventual
// completion to be submitted under THAT fresher token -- so the completion
// wrote a board_complete row matching the REFRESHED nonce, never the
// anchor's own. The true anchor row stayed "oldest un-completed" forever and
// got re-selected as the NEXT round's anchor, carrying round 1's exhausted
// budget and permanent hard-wrong flags into round 2 -- no attacker required,
// just a reload. Fixed by keying `board_complete`'s `question_id` (both the
// fresh-completion insert and its idempotent-replay/conflict lookup) to
// `anchor.nonce` instead of `tokenPayload.nonce` -- consistent with how the
// check lock above was already re-keyed away from the request's own token,
// see the SECOND-OPINION REVIEW FIX block above. The 'check' handler's own
// already-completed guard is re-keyed the same way, for the same reason: it
// must ask "has THIS CYCLE completed", not "has THIS TOKEN completed".
//
// TWO-TIER CHECK MECHANIC (reworked 8 Aug 2026, same session, explicit user
// design call): the PER-LETTER CHECK block above shipped `check` as ALWAYS
// full-auto-correct -- every check, from the 1st, revealed every wrong
// letter and permanently flagged the entry wrong. That removed the
// learn-it-yourself path entirely: a student could never confirm an entry
// was wrong without the server fixing it for them and locking in the
// penalty. This rework splits the SAME flat total budget (now
// `points.softCheckBudget + points.hardCheckBudget`, no longer
// `floor(entryCount / checkBudgetDivisor)` -- see GridPoints' docstring,
// lib/games/registry.ts) into two ordinal-ordered tiers:
//   - SOFT (checks 1 through `softCheckBudget`): a bare per-cell
//     correct/incorrect mask, `correctLetter` never present even on a wrong
//     cell (`checkEntryCells(entry, grid, false)`), and NO penalty --
//     `applyCheckedWrongOverride` never sees a soft-checked-wrong entry (see
//     `checkedWrongEntriesWithinTtl`'s tier filter,
//     lib/games/crossword-serve-anchor.ts), so the student can fix it
//     themselves and still score full credit.
//   - HARD (checks `softCheckBudget + 1` through the total): the old
//     always-auto-correct shape, unchanged -- full per-letter reveal on every
//     wrong cell (`checkEntryCells(entry, grid, true)`) and a permanent
//     wrong-flag at completion.
// The tier is derived HERE, server-side, via `checkTierForOrdinal`, from the
// ordinal `claimCrosswordCheckSlot` (lib/games/crossword-serve-anchor.ts)
// actually claimed -- SUPERSEDED 9 Aug 2026 (FOURTH FIX, escalated review):
// this paragraph originally described deriving the tier from
// `checksUsedBefore + 1`, a plain read of the same TTL/anchor-scoped counter
// the budget gate compared against, and called the accompanying
// select-then-insert race "a budget-count nuisance only" -- that framing was
// wrong once tier depended on the same stale read: a staggered concurrent
// burst could make every request in it compute `tier = 'hard'` off its own
// distinct, uncollided ordinal, which is an answer-key leak, not a nuisance.
// The ordinal now comes from one atomic claim, never a separate read, so the
// tier boundary can no longer disagree with the budget that gate enforces --
// see the FOURTH FIX header block above and claimCrosswordCheckSlot's own
// docstring. `check_tier` ('soft' | 'hard', db/019) is
// persisted on the check_spent row as an EXPLICIT column, not re-derived
// later from whether `corrected_cells` is empty -- a soft check of an
// already-correct entry and a hard check of an already-correct entry both
// have zero corrected cells, so emptiness alone cannot recover which tier
// produced a given row.
//
// JUDGMENT CALL, stated explicitly per the build plan: repeat-checking the
// SAME entry twice within one board serve still consumes 2 units of the
// check budget. There is no dedupe/idempotency on repeat checks of one
// entry -- this is a stated, deliberate simplification, not an oversight.
//
// ASYMMETRY WITH CONNECTIONS, stated explicitly: `terminal_reason` is NOT
// re-derived server-side the way Connections' is. Connections can derive
// 'budget' objectively from a mistake count; crossword has no equivalent --
// 'solved' just means the student clicked the explicit solve action, and
// there is no server-computable basis to check that against. This is safe
// specifically because no scoring value in GridPoints (lib/games/registry.ts)
// is gated on terminal_reason -- see lib/games/crossword.ts's scoreBoard --
// it is pure telemetry here, never an input to accrual/bonus/checkBonus/net.
// Do not generalise this into "client-claimed terminal_reason is fine
// everywhere" -- Connections' own derivation exists for exactly the opposite
// reason.

/** Same small helper app/api/connections/submit/route.ts keeps locally (see
 *  that file's header on why lib/game/answer-commit.ts's insertAnswerAtomic
 *  isn't reused here): a best-effort insert with one retry under a null
 *  student_id on an FK violation (a stale session cookie pointing at a
 *  students row that's gone). Used only for check_spent below.
 *
 *  UPDATED (8 Aug 2026, HIGH 1 + MED 3, two independent adversarial reviews
 *  of the per-letter-check diff): the docstring here used to reason that a
 *  failed insert "only risks UNDER-counting checksUsed on the next lookup
 *  (one free check), never over-counting" -- that was true when `check`'s
 *  full auto-correction still just returned right/wrong, but it stopped
 *  being true the moment `check` started returning every wrong cell's
 *  correct letter (checkEntryCells): a failed insert that still let the
 *  response carry `cells` was not "one free check", it was an unbounded
 *  ANSWER-KEY ORACLE bounded only by the check budget, because the failure
 *  never counted against that budget. `round`/`time_taken_ms` int4-overflow
 *  (a client-triggerable 22003 from Postgres) was one concrete way to force
 *  that failure on demand. The caller now discards `cells` unless this
 *  function returns `true` -- i.e. unless the insert is CONFIRMED committed
 *  -- so a failed insert now correctly costs the student the whole check
 *  (no letters, no budget spent), never the reverse.
 *
 *  check_spent still has no ON CONFLICT dedupe target for the SAME reason as
 *  before -- repeat checks of one entry are deliberately allowed to
 *  double-spend (see the file header) -- except for this same review's
 *  MED 3 (the per-letter-check diff's MED 3, not the pre-existing time-lever
 *  MED 3 higher up this file): `check_ordinal` below, keyed to
 *  `check_anchor_nonce` (SECOND-OPINION REVIEW FIX, 9 Aug 2026 -- see this
 *  file header's block by that name, and
 *  lib/games/crossword-serve-anchor.ts's own header note, for why the lock is
 *  no longer keyed to the request's own token nonce), whose unique index
 *  (db/020, superseding db/018's wrong-keyed one) exists purely to make
 *  concurrent duplicate inserts within one serve cycle collide; a 23505 from
 *  that index lands here as an ordinary insert failure (logged, then
 *  `false`), never a special-cased success. SUPERSEDED-BUT-KEPT 9 Aug 2026
 *  (FOURTH FIX, escalated review): both `check_ordinal` and
 *  `check_anchor_nonce` are now written from `claimCrosswordCheckSlot`'s
 *  atomic result (lib/games/crossword-serve-anchor.ts) rather than a
 *  separately-counted value, so one anchor row can structurally never hand
 *  out the same ordinal twice -- this 23505 branch should be unreachable in
 *  normal operation now. Left in place as defence in depth (db/020's index
 *  still exists, additive-only, and a bug elsewhere should fail closed here
 *  rather than crash), not because the race it once guarded against is still
 *  live. */
async function insertBestEffort(
  insert: (studentId: string | null) => Promise<unknown>,
  studentId: string | null,
  label: string
): Promise<boolean> {
  try {
    await insert(studentId)
    return true
  } catch (err) {
    // events now carries a SECOND foreign key (course_id -> courses(id),
    // db/031-in-flight) alongside the pre-existing student_id -> students(id)
    // one, so a bare `err.code === '23503'` is no longer unambiguously a
    // student_id violation -- isEventsStudentFkViolation (lib/db/fk-violation.ts)
    // disambiguates by the violated constraint's own name so a courses FK
    // violation can never trigger this retry and misfile a real student's
    // row as anonymous.
    if (isEventsStudentFkViolation(err)) {
      console.error(`crossword/submit: student_id fk violation on ${label}, retrying with null student_id`, {
        student_id: studentId,
        message: err.message,
      })
      try {
        await insert(null)
        return true
      } catch (retryErr) {
        console.error(`crossword/submit: retry insert with null student_id also failed (${label})`, retryErr)
        return false
      }
    }
    if (err instanceof NeonDbError && err.code === '23505') {
      // Lost a concurrency race against db/020's (check_anchor_nonce,
      // check_ordinal) unique index (this review's MED 3, the per-letter-
      // check diff, hardened again 9 Aug 2026 by the SECOND-OPINION REVIEW
      // FIX -- see the docstring above) -- another request racing the SAME
      // serve cycle (whatever token nonce it happened to carry) already
      // claimed this ordinal. Expected, not a real error; logged distinctly
      // so it isn't confused with a genuine failure at analysis time. Still
      // returns `false`: the caller must treat this exactly like any other
      // failed insert (no cells).
      console.error(`crossword/submit: ${label} lost a concurrency race on check_ordinal (expected under contention)`, {
        student_id: studentId,
      })
      return false
    }
    console.error(`crossword/submit: ${label} insert failed`, err)
    return false
  }
}

type BoardRow = {
  content_item_id: string
  fragment: string
  x: number
  y: number
  direction: string
  subject: string
}

/** Reassemble the full CrosswordBoard (WITH answers -- server-side only,
 *  never sent back to the client except inside `reveal` on a genuine
 *  'complete') from the flat query result. */
function buildBoard(rows: readonly BoardRow[], boardId: string): CrosswordBoard {
  return {
    boardId,
    subject: rows[0]?.subject ?? '',
    entries: rows.map((r) => ({
      contentItemId: r.content_item_id,
      answer: r.fragment,
      x: r.x,
      y: r.y,
      direction: r.direction as Direction,
    })),
  }
}

/** Defensive parse of the client's cell-keyed fill state -- an object, never
 *  an array, every value a string. Returns null on any malformed shape so
 *  the caller can reject with 400 rather than let a bad value reach
 *  gradeEntry/gradeBoard.
 *
 *  CAUGHT IN REVIEW: an empty-string value is dropped, not stored. A
 *  controlled `<input>`'s natural default value is `''`, not `undefined` --
 *  a page that posts every rendered cell (touched or not) would otherwise
 *  make gradeEntry see every entry as "fully filled" (every cell present in
 *  the map, just empty), so a student who left an entry entirely untouched
 *  would be graded WRONG instead of not_attempted, taking perWrong's
 *  negative marking for never having attempted it at all -- silently
 *  breaking the one design property GridPoints' docstring calls out most
 *  explicitly (0 for not-attempted, strictly better than a wrong guess).
 *  Trimmed so whitespace-only input is treated the same as empty. */
function parseGrid(raw: unknown): GridState | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const map = new Map<string, string>()
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'string') return null
    if (value.trim() === '') continue
    map.set(key, value)
  }
  return map
}

// checksUsed used to be counted per-nonce (`question_id = nonce`) here --
// replaced by lib/games/crossword-serve-anchor.ts's resolveCrosswordServeAnchor
// (HIGH 2 fix), which scopes it to the anchored "keep going -> next round"
// cycle (THIRD FIX, restored 9 Aug 2026 after a TTL-wide detour -- see that
// module's header): a re-GET before completing never resets the budget, but a
// genuine `board_complete` does.

const TERMINAL_REASONS = ['solved', 'abandoned'] as const

export async function finalizeCrosswordAttempt(sql: NonNullable<ReturnType<typeof getSql>>, input: {
  attemptId: string; studentId: string; courseId: string; nonce: string
  terminalReason: 'solved' | 'abandoned'; terminalSource: 'client' | 'pagehide' | 'expiry'
  checksUsed: number; correct: number; wrong: number; notAttempted: number
  timeLimit: number | null; clientElapsed: number | null; serverElapsed: number | null
  lever: EventLever; perfect: boolean; net: number; negativeApplied: boolean
}) {
  // Preallocate the event ids before closing. db/042's lifecycle CHECK then
  // sees a complete terminal shape in the one row update, while every event
  // insert remains dependent on the same winning `claimed` CTE.
  return sql.query(`
    with event_ids as (
      select nextval(pg_get_serial_sequence('events', 'id')) as completion_id,
             nextval(pg_get_serial_sequence('events', 'id')) as stop_id
    ), claimed as (
      update board_attempts set state='closed', finalization_id=$18,
        terminal_reason=$5, terminal_source=$6, terminal_at=case when $6='expiry' then expires_at else now() end,
        completion_event_id=(select completion_id from event_ids),
        round_stop_event_id=case when $5='abandoned' then (select stop_id from event_ids) else null end
      where id=$1 and student_id=$2 and course_id=$3 and game_type='crossword'
        and current_token_nonce=$4 and state='open' returning *
    ), completion as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,lever,round,question_id,board_id,adapt_granularity,checks_used,entries_correct,entries_wrong,entries_not_attempted,time_limit,time_taken_ms,server_time_taken_ms,terminal_reason,is_correct,points_delta,negative_applied,board_attempt_id,occurred_at)
      select completion_event_id,session_id,student_id,course_id,'board_complete','crossword',$14,client_round,current_token_nonce,board_id,'board',$7,$8,$9,$10,$11,$12,$13,$5,$15,$16,$17,id,terminal_at from claimed
      returning id,board_attempt_id
    ), stopped as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,round,terminal_reason,board_attempt_id,occurred_at)
      select c.round_stop_event_id,c.session_id,c.student_id,c.course_id,'round_stop','crossword',c.client_round,'abandoned',c.id,c.terminal_at from claimed c where $5='abandoned'
      returning id,board_attempt_id
    )
    select c.id from claimed c join completion x on x.board_attempt_id=c.id left join stopped s on s.board_attempt_id=c.id
  `, [input.attemptId,input.studentId,input.courseId,input.nonce,input.terminalReason,input.terminalSource,
    input.checksUsed,input.correct,input.wrong,input.notAttempted,input.timeLimit,input.clientElapsed,
    input.serverElapsed,input.lever,input.perfect,input.net,input.negativeApplied,randomUUID()])
}

export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const kind = body.kind
  if (kind !== 'check' && kind !== 'complete' && kind !== 'progress') {
    return Response.json({ ok: false, error: 'invalid kind' }, { status: 400 })
  }

  const game = getGame('crossword')
  if (game.points.kind !== 'grid') {
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }
  const points = game.points

  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const boardToken = typeof body.board_token === 'string' ? body.board_token : null
  if (!boardToken) return Response.json({ ok: false, error: 'missing board token' }, { status: 400 })
  const tokenPayload = readBoardToken(boardToken)
  if (!tokenPayload) {
    return Response.json({ ok: false, error: 'invalid or expired board token' }, { status: 400 })
  }
  if (tokenPayload.studentId !== student.id) {
    console.error('crossword/submit: board token student mismatch', {
      token_student_id: tokenPayload.studentId,
      cookie_student_id: student.id,
    })
    return Response.json({ ok: false, error: 'board token does not belong to this student' }, { status: 400 })
  }
  // Every crossword-issued token carries a boardId (see board/route.ts) --
  // its absence means this token was never actually issued by that route.
  if (!tokenPayload.boardId) {
    return Response.json({ ok: false, error: 'board token missing board id' }, { status: 400 })
  }

  const sessionId = typeof body.session_id === 'string' ? body.session_id : null
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })

  // Same supersession check connections/submit uses: a token that is no
  // longer the LATEST issued for this (student, session) is rejected, whether
  // or not the newer board was ever played. Also fetches `time_limit` off
  // that same row (MED 3 fix): once `isTokenCurrent` below confirms
  // `latestNonce === tokenPayload.nonce`, this row IS the board_token_issued
  // row for the token being redeemed, so its snapshotted `time_limit` is the
  // exact window this student was shown at GET time -- read here instead of
  // a second, independently-resolved query further down.
  let latestNonce: string | null = null
  let latestTimeLimitSeconds: number | null = null
  try {
    const latest = (await sql`
      select question_id, time_limit from events
      where event_type = ${BOARD_TOKEN_ISSUED_EVENT_TYPE}
        and student_id = ${student.id}
        and session_id = ${sessionId}
        and game_type = 'crossword'
      order by id desc
      limit 1
    `) as Array<{ question_id: string | null; time_limit: number | null }>
    latestNonce = latest.length > 0 ? latest[0].question_id : null
    latestTimeLimitSeconds = latest.length > 0 ? latest[0].time_limit : null
  } catch (err) {
    console.error('crossword/submit: latest-token lookup failed', err)
    return Response.json({ ok: false, error: 'failed to verify board token' }, { status: 500 })
  }
  if (!isTokenCurrent(latestNonce, tokenPayload.nonce)) {
    return Response.json({ ok: false, error: 'board token superseded', duplicate: true }, { status: 409 })
  }

  // HIGH 1 FIX (see parseSafeInt32's own header comment): reject an
  // out-of-int4-range or non-integer `round`/`time_taken_ms` at the door,
  // rather than let it reach the `int` columns those values are eventually
  // written into and throw a 22003 the route used to ignore. `time_taken_ms`
  // is hoisted here (both the 'check' and 'complete' branches below used to
  // re-parse it locally, unvalidated) so both share this one validated value.
  const roundParsed = parseSafeInt32(body.round)
  if (!roundParsed.ok) return Response.json({ ok: false, error: 'invalid round' }, { status: 400 })
  const round = roundParsed.value
  const timeTakenMsParsed = parseSafeInt32(body.time_taken_ms)
  if (!timeTakenMsParsed.ok) return Response.json({ ok: false, error: 'invalid time_taken_ms' }, { status: 400 })
  const timeTakenMs = timeTakenMsParsed.value

  const clientStudentId = typeof body.client_student_id === 'string' ? body.client_student_id : null
  // MED 4 FIX (8 Aug 2026 adversarial review): a client/cookie mismatch used
  // to fall through to attributeStudent, which downgrades studentIdForInsert
  // to null and still writes the row -- the events.student_id lookback that
  // reconstructs lever history filters on the cookie's student_id, so a
  // null-attributed board_complete becomes permanently invisible to that
  // student's own dataset (an orphaned row, not just an anonymous one).
  // Reject outright instead. Other games' submit routes call attributeStudent
  // the same permissive way and share this hole -- out of scope here, see the
  // build report.
  if (clientStudentId && clientStudentId !== student.id) {
    console.error('crossword/submit: client/cookie student_id mismatch, rejecting rather than orphaning the row', {
      cookie_student_id: student.id,
      client_student_id: clientStudentId,
      session_id: sessionId,
      board_id: tokenPayload.boardId,
    })
    return Response.json({ ok: false, error: 'client/session student mismatch' }, { status: 400 })
  }
  const attribution = await attributeStudent(clientStudentId, 'crossword/submit', {
    session_id: sessionId,
    board_id: tokenPayload.boardId,
  })
  let studentIdForInsert = attribution.studentIdForInsert

  // events.course_id: mostly the same resolution + preserve-anonymously
  // posture as app/api/answer/route.ts -- see that file's identical comment
  // for the full reasoning -- shared by both the 'check' and 'complete'
  // operations below. 'no-enrollment' still downgrades to null (course_id
  // null too) rather than rejecting the request, matching every other route;
  // 'no-session' is unchanged (hard 401, genuine auth).
  //
  // 'error' DIVERGES from answer/route.ts on purpose (HIGH finding, GPT-5.6
  // Sol review, 21 Aug 2026): anonymizing on a transient course-resolution
  // failure is fine for question_answered (nothing reads it back keyed on
  // student_id across a course boundary), but crossword's OWN board_complete
  // rows are read back filtered on student_id by
  // resolveCrosswordTimeWindowSeconds (lib/games/crossword-lever.ts) to
  // reconstruct this student's rolling time-dose history, and check_spent /
  // board_served rows are read back the same way by
  // lib/games/crossword-serve-anchor.ts to gate the check budget and
  // forced-wrong grading for THIS anchored cycle. A null-attributed row is
  // permanently invisible to both lookups -- for crossword that corrupts the
  // experimental time-dose record and the check-budget gate, not merely an
  // unattributable log row. So 'error' here fails loud (503, retryable)
  // instead of anonymizing: preserving the student_id linkage outranks
  // preserving a row for this game specifically. Other games sharing this
  // same student_id-keyed read-back shape (round-lever.ts's loadRoundHistory,
  // used by quiz/word/match's 'time' lever; match/board.ts's and
  // word/question/route.ts's least-recently-served lookups) were NOT changed
  // here -- flagged in the build report, out of scope for this fix.
  //
  // ABANDON-PATH CARVE-OUT (21 Aug 2026, targeted fix to a MED finding on the
  // 503 above): the 503 is correct for an INTERACTIVE completion --
  // completeBoard('solved') (app/games/crossword/page.tsx) awaits the
  // response and retryComplete() lets the student re-fire the exact same
  // request. It is wrong for the ABANDON path: exitMidRound() fires
  // completeBoard('abandoned', { keepalive: true }) and returns WITHOUT ever
  // reading the response -- the page is unloading, there is no retry. A 503
  // there means no `board_complete` row is EVER written, and for a
  // student_id-filtered read-back a missing row is exactly as invisible as a
  // null-attributed one -- so the 503 buys nothing on this path while costing
  // the row outright.
  //
  // `isAbandonComplete` is the only signal available to tell the two apart:
  // there is no server-visible keepalive marker (fetch's `keepalive` option
  // is browser-request-lifetime plumbing, never forwarded to the server) and
  // no other flag the client sends. AGENTS.md's "never trust a client-
  // supplied ... terminal state" is a SCORING rule -- it stops a client
  // inflating credit it did not earn. This use cannot do that: terminal_reason
  // is already accepted unconditionally and stored as-is a few hundred lines
  // below (see "ASYMMETRY WITH CONNECTIONS" above) precisely because nothing
  // in GridPoints reads it, and gating THIS choice on it is strictly weaker
  // than that -- a false 'abandoned' claim can only ever DOWNGRADE this row's
  // own attribution (to null/null, never to a student_id it would not
  // otherwise get) on top of an already-rare transient failure. It cannot
  // inflate a score, fabricate correctness, or grant anything, so it is
  // trustworthy for this narrow purpose specifically.
  //
  // The retry below does NOT call resolveCurrentStudentCourseId() again --
  // that function is wrapped in React's cache() (lib/auth/current-student.ts,
  // not touched here), which memoizes per request: a second call in the same
  // request returns the SAME cached rejection instantly, never re-hits Neon.
  // A genuine retry needs an independent query, done inline below with the
  // exact same select that function runs internally.
  const isAbandonComplete = kind === 'complete' && body.terminal_reason === 'abandoned'
  let courseId: string | null = null
  if (studentIdForInsert) {
    const courseResult = await resolveCurrentStudentCourseId()
    if (!courseResult.ok) {
      if (courseResult.reason === 'no-session') {
        console.error('crossword/submit: could not resolve a course for this student, refusing to score an unattributable event', {
          student_id: studentIdForInsert,
          reason: courseResult.reason,
          session_id: sessionId,
          board_id: tokenPayload.boardId,
        })
        return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
      }
      if (courseResult.reason === 'error' && !isAbandonComplete) {
        // One genuine retry before giving up. resolveCurrentStudentCourseId()
        // is wrapped in React's cache() (lib/auth/current-student.ts), so a
        // second call in this same request would return the SAME memoized
        // rejection instantly -- the interactive path would get exactly one
        // attempt no matter how many times it "retried". An independent,
        // uncached query is the only way to actually try again.
        //
        // This must NEVER fall back to nulling studentIdForInsert the way the
        // abandon branch below does. This board_complete row is read back
        // student_id-filtered by resolveCrosswordTimeWindowSeconds
        // (lib/games/crossword-lever.ts) and by check_spent/board_served in
        // lib/games/crossword-serve-anchor.ts -- a null-attributed row is
        // invisible to both and corrupts the time-dose record and the
        // check-budget gate. If the retry also fails, drop the row (503, the
        // client retries) exactly as before rather than writing a corrupting
        // anonymous one.
        console.warn('crossword/submit: transient course-resolution failure, retrying once before refusing to orphan a student_id-keyed crossword event', {
          student_id: studentIdForInsert,
          session_id: sessionId,
          board_id: tokenPayload.boardId,
        })
        const retryCourseId = await resolveActiveCourseIdUncached(studentIdForInsert)
        if (retryCourseId) {
          courseId = retryCourseId
        } else if (tokenPayload.courseId) {
          // LAST RESORT, reached only after BOTH database attempts failed: the
          // course this board was actually SERVED under, snapshotted into the
          // signed token at issue time (app/api/crossword/board/route.ts). The
          // payload is HMAC-verified, so this is this server's own earlier
          // assertion, not a client claim. It keeps FULL attribution --
          // student_id and course_id both set -- where the only alternative
          // left is dropping the row. Absent on tokens issued before 2 Sep
          // 2026, which still fall through to the 503 below.
          courseId = tokenPayload.courseId
        } else {
          console.error('crossword/submit: transient course-resolution failure, refusing to orphan a student_id-keyed crossword event', {
            student_id: studentIdForInsert,
            reason: courseResult.reason,
            session_id: sessionId,
            board_id: tokenPayload.boardId,
          })
          return Response.json({ ok: false, error: 'failed to resolve course, please retry', reason: courseResult.reason }, { status: 503 })
        }
      } else if (courseResult.reason === 'error' && isAbandonComplete) {
        console.warn('crossword/submit: transient course-resolution failure on the abandon (fire-and-forget) path, retrying once before falling back to an anonymous write', {
          student_id: studentIdForInsert,
          session_id: sessionId,
          board_id: tokenPayload.boardId,
        })
        // Was an inlined copy of the resolver's own SELECT. It is now a call
        // into the same module, because the ordering that picks a student's
        // ACTIVE course (rather than their oldest) must have exactly one
        // definition -- a second copy drifts silently and attributes the event
        // to a course the student was not playing.
        const retryCourseId = await resolveActiveCourseIdUncached(studentIdForInsert)
        if (retryCourseId) {
          courseId = retryCourseId
        } else if (tokenPayload.courseId) {
          // Same last-resort as the interactive branch above, and it matters
          // more here: this branch's alternative is an ANONYMOUS row, which
          // for crossword is not merely unattributed but invisible to
          // resolveCrosswordTimeWindowSeconds and crossword-serve-anchor.ts
          // (both read these rows back student_id-filtered), corrupting the
          // time-dose record and the check-budget gate. A verified serve-time
          // course beats anonymising.
          courseId = tokenPayload.courseId
        } else {
          // Still unresolved (no enrollment row, or the retry query itself
          // failed) -- null BOTH student_id and course_id together, never
          // one without the other (db/032's CHECK forbids student_id set with
          // course_id null). A row with lost attribution beats no row at all.
          console.warn('crossword/submit: abandon-path course resolution still unavailable after retry, preserving the board_complete row anonymously (student_id=null, course_id=null) rather than losing it', {
            student_id: studentIdForInsert,
            session_id: sessionId,
            board_id: tokenPayload.boardId,
          })
          studentIdForInsert = null
        }
        // Falls through to the insert below with either a resolved courseId
        // or a nulled-out studentIdForInsert -- never returns early here.
      } else {
        console.warn('crossword/submit: could not resolve a course for this student, preserving the event anonymously', {
          student_id: studentIdForInsert,
          reason: courseResult.reason,
          session_id: sessionId,
          board_id: tokenPayload.boardId,
        })
        studentIdForInsert = null
      }
    } else {
      courseId = courseResult.courseId
    }
  }

  const attemptCourseId = courseId ?? tokenPayload.courseId
  if (!attemptCourseId || !tokenPayload.attemptId || tokenPayload.gameType !== 'crossword') {
    return Response.json({ ok: false, error: 'board attempt cannot be verified' }, { status: 409 })
  }
  const attempt = await loadBoundBoardAttempt(sql, {
    attemptId: tokenPayload.attemptId, studentId: student.id, courseId: attemptCourseId,
    gameType: 'crossword', nonce: tokenPayload.nonce, boardId: tokenPayload.boardId,
    itemIds: tokenPayload.itemIds,
  })
  if (!attempt || attempt.scoringSnapshot.gameType !== 'crossword' || attempt.state !== 'open') {
    return Response.json({ ok: false, error: 'board attempt already finalised', duplicate: true }, { status: 409 })
  }
  if (isAttemptExpired(attempt)) return Response.json({ ok: false, error: 'board attempt expired', expired: true }, { status: 409 })

  // The board, reconstructed server-side WITH answers -- never trusted from
  // anything the client sent, and never returned to the client wholesale
  // (only the reveal array below, and only once the board is genuinely being
  // completed).
  let boardRows: BoardRow[]
  try {
    boardRows = (await sql`
      select
        ce.content_item_id,
        ce.fragment,
        ce.x,
        ce.y,
        ce.direction,
        cb.subject as subject
      from crossword_entries ce
      join content_items ci on ci.id = ce.content_item_id
      join crossword_boards cb on cb.id = ce.board_id
      where ce.board_id = ${tokenPayload.boardId}
        and ci.retired_at is null
        -- Must match the serve route's predicate exactly. If serve and grade
        -- disagree, a board served a second before an item was un-approved
        -- grades against a different row set -- a correctness bug, not a policy
        -- gap. See DECISIONS.md "Serving is gated on approval, 17 Aug 2026".
        and ci.reviewed_at is not null
      order by ce.ordinal
    `) as BoardRow[]
  } catch (err) {
    console.error('crossword/submit: board reconstruction query failed', err)
    return Response.json({ ok: false, error: 'lookup failed' }, { status: 500 })
  }
  if (boardRows.length === 0) {
    console.error('crossword/submit: reconstructed board has no live entries', { board_id: tokenPayload.boardId })
    return Response.json({ ok: false, error: 'unknown or changed board' }, { status: 404 })
  }
  // Defence in depth: the token's itemIds claim must still be exactly this
  // board's live entry set. A mismatch would mean the board changed between
  // issue and redeem (a retirement mid-flight) -- reject rather than score
  // against a board the student was never actually shown.
  const liveItemIds = boardRows.map((r) => r.content_item_id).sort()
  if (JSON.stringify(liveItemIds) !== JSON.stringify([...tokenPayload.itemIds].sort())) {
    console.error('crossword/submit: token itemIds no longer match the live board', {
      board_id: tokenPayload.boardId,
    })
    return Response.json({ ok: false, error: 'board changed since it was served' }, { status: 409 })
  }
  const board = buildBoard(boardRows, tokenPayload.boardId)
  const entryCount = board.entries.length

  const grid = parseGrid(body.grid)
  if (!grid) return Response.json({ ok: false, error: 'invalid grid' }, { status: 400 })

  if (kind === 'progress') {
    const version = parseSafeInt32(body.progress_version)
    if (!version.ok || version.value === null || version.value < 1) {
      return Response.json({ ok: false, error: 'invalid progress_version' }, { status: 400 })
    }
    const acknowledged = await acknowledgeBoardProgress(sql, {
      attemptId: attempt.id, studentId: student.id, courseId: attemptCourseId,
      gameType: 'crossword', nonce: tokenPayload.nonce, boardId: tokenPayload.boardId,
      itemIds: tokenPayload.itemIds, version: version.value,
      snapshot: { schemaVersion: 1, gameType: 'crossword', cells: Object.fromEntries(grid), hardCheckedItemIds: [], checksUsed: 0 },
    })
    if (!acknowledged) return Response.json({ ok: false, error: 'progress rejected' }, { status: 409 })
    return Response.json({ ok: true, progressVersion: acknowledged.version })
  }

  if (kind === 'check') {
    const contentItemId = typeof body.content_item_id === 'string' ? body.content_item_id : null
    if (!contentItemId) return Response.json({ ok: false, error: 'missing content_item_id' }, { status: 400 })
    const entry = board.entries.find((e) => e.contentItemId === contentItemId)
    if (!entry) return Response.json({ ok: false, error: 'unknown content_item_id for this board' }, { status: 400 })

    // Resolved FIRST now (FOURTH/FIFTH FIX, escalated review) -- both the
    // already-completed guard just below and the atomic budget claim further
    // down need the CYCLE's own anchor, not this request's own token, so
    // there is no longer a reason to defer this past either of them.
    const anchor = await resolveCrosswordServeAnchor(sql, student.id, tokenPayload.boardId, BOARD_TOKEN_TTL_SECONDS)
    if (!anchor) {
      console.error('crossword/submit: no eligible board_served anchor for this serve', {
        nonce: tokenPayload.nonce,
        board_id: tokenPayload.boardId,
      })
      return Response.json({ ok: false, error: 'failed to compute check budget' }, { status: 500 })
    }

    // CAUGHT IN REVIEW, RE-KEYED 9 Aug 2026 (FIFTH FIX): a check_spent
    // request racing after (or arriving late relative to) a board_complete
    // row used to be accepted unconditionally -- corrupting checks_used's
    // documented correspondence to real events (db/014) and letting a stray
    // check spend budget against a board whose answers were already
    // revealed. The token stays "current" after completion (completing a
    // board does not supersede its own token), so this must be checked
    // explicitly, not inferred from isTokenCurrent above. Originally keyed to
    // `tokenPayload.nonce` (this request's own token) -- now keyed to
    // `anchor.nonce`, the same identity 'complete' below actually writes
    // board_complete under (see the FIFTH FIX header block): the question is
    // "has THIS CYCLE completed", which a request carrying a post-refresh
    // token must still answer correctly.
    let alreadyCompleted: boolean
    try {
      const done = (await sql`
        select 1 from events
        where question_id = ${anchor.nonce} and event_type = 'board_complete'
        limit 1
      `) as unknown[]
      alreadyCompleted = done.length > 0
    } catch (err) {
      console.error('crossword/submit: completed-board lookup failed', err)
      return Response.json({ ok: false, error: 'failed to verify board state' }, { status: 500 })
    }
    if (alreadyCompleted) {
      return Response.json({ ok: false, error: 'board already completed' }, { status: 409 })
    }

    const status = gradeEntry(entry, grid)
    // CAUGHT IN REVIEW: refuse to spend a check on an entry with no attempt
    // to check at all -- a not_attempted entry always reads as `correct:
    // false` (gradeEntry never returns 'correct' with missing cells), which
    // both wastes a budget unit on a result that carries no information
    // (the student already knows an empty entry isn't right) and writes a
    // check_spent row indistinguishable from a genuine wrong-guess check,
    // corrupting is_correct's usefulness as a behavioural signal. Checked
    // BEFORE the atomic claim below (not after, the old ordering) so an
    // invalid check request never burns a budget slot it will never use.
    if (status === 'not_attempted') {
      return Response.json({ ok: false, error: 'entry not filled in -- nothing to check' }, { status: 400 })
    }
    const correct = status === 'correct'

    // FOURTH FIX (escalated review, HIGH finding): the budget gate and the
    // tier boundary are no longer two separate reads (`checksUsedBefore`
    // compared to `budget`, then `checksUsedBefore + 1` fed to
    // checkTierForOrdinal) -- see this file's "FOURTH FIX" header block for
    // why a staggered concurrent burst could walk straight through that
    // shape regardless of how tightly the eventual INSERT was locked.
    // `claimCrosswordCheckSlot` (lib/games/crossword-serve-anchor.ts) does
    // both in ONE atomic statement against the anchor's own board_served row
    // (db/021's `checks_claimed`): Postgres's row lock on that single UPDATE
    // means the increment and the `< budget` cap-check can never be split
    // apart by a race, so `ordinal` below is guaranteed unique per anchor and
    // guaranteed within `[1, budget]` -- both the budget gate AND the tier
    // boundary are now the SAME claim, not two things that could drift apart
    // under contention.
    const budget = checkBudget(entryCount, points)
    const claim = await claimCrosswordCheckSlot(sql, anchor.id, budget)
    if (claim.outcome === 'error') {
      return Response.json({ ok: false, error: 'failed to claim check budget' }, { status: 500 })
    }
    if (claim.outcome === 'exhausted') {
      return Response.json(
        { ok: false, error: 'check budget exhausted', duplicate: false, budgetExhausted: true },
        { status: 409 }
      )
    }
    const checkOrdinal = claim.ordinal

    // `tier` is derived EXCLUSIVELY from the ordinal the atomic claim just
    // returned, never from a separate read. Structurally non-null here:
    // claimCrosswordCheckSlot's own `checks_claimed < budget` guard already
    // confirmed `checkOrdinal` falls within `[1, budget]`, and
    // checkTierForOrdinal only returns null outside that range. Handled
    // anyway, fail-closed, as defence in depth rather than assumed.
    const tier = checkTierForOrdinal(checkOrdinal, points)
    if (!tier) {
      console.error('crossword/submit: claimed check ordinal resolved to no tier despite passing the budget claim', {
        nonce: tokenPayload.nonce,
        checkOrdinal,
        budget,
      })
      return Response.json({ ok: false, error: 'failed to resolve check tier' }, { status: 500 })
    }

    // Per-cell detail, tier-gated (two-tier check-mechanic rework -- see this
    // file's header). Computed ONLY here, for ONLY the single entry named by
    // `contentItemId` above -- never for any other entry or the board at
    // large -- and only after every guard above (not-attempted, budget-
    // exhausted, already-completed, tier-resolved) has already passed.
    // `revealLetters` is `true` only for a HARD check -- a SOFT check's
    // `cells` never carry a `correctLetter`, even on a wrong cell.
    const cells = checkEntryCells(entry, grid, tier === 'hard')
    // `correctedCells` (positions only, no letters) is check_spent's own
    // research-dataset record of what was actually SERVER-CORRECTED -- a soft
    // check corrects nothing (no letters are ever substituted), so this is
    // always empty on a soft check regardless of how many cells were wrong,
    // matching corrected_cell_count/corrected_cells' (db/017) documented
    // "server-corrected" semantics. A hard check keeps the pre-existing
    // behaviour: every wrong cell's position.
    const correctedCells = tier === 'hard' ? cells.filter((c) => !c.correct).map((c) => ({ x: c.x, y: c.y })) : []

    // lever is written 'none' here, not the registry's declared 'time' --
    // this row records what actually happened for THIS event: spending a
    // check never touches GridPoints.maxTimeBonus or any other time-lever
    // math (see this file's 'complete' branch below, the ONE place the time
    // lever is actually resolved and applied), so 'none' stays accurate for
    // check_spent even though board_complete now genuinely writes 'time'.
    // Pulled into a typed const (not inlined in the insert below) so the
    // literal is checked against EventLever rather than inferred as `string`.
    const checkSpentLever: EventLever = 'none'
    //
    // `corrected_cell_count`/`corrected_cells` (db/017) record how much and
    // where a HARD check's auto-correction actually revealed (always 0/[] on
    // a soft check, see correctedCells above). This matters for the research
    // dataset specifically because corrected letters sit in SHARED cells --
    // a crossing entry inherits them and can grade 'correct' for free, a hole
    // the user accepted knowingly but that must stay detectable at analysis
    // time rather than silently overstating recall. `check_tier` (db/019) is
    // the explicit tier marker this session's rework adds -- see this file's
    // header for why it is a persisted column, not re-derived later.
    //
    // `question_id` still carries THIS request's own token nonce, unchanged
    // -- an audit trail of which specific token redeemed this check.
    // `check_ordinal`/`check_anchor_nonce` (db/018/db/020) now carry the
    // atomic claim's own ordinal and the anchor's own nonce -- kept as an
    // audit trail and as defence-in-depth against their unique index, even
    // though `checks_claimed` (db/021) is what actually enforced uniqueness
    // for this ordinal (see the FOURTH FIX header block).
    const insertCheckSpent = (studentId: string | null) =>
      sql`
        insert into events
          (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
           question_id, board_id, content_item_id, is_correct, adapt_granularity, time_taken_ms,
           corrected_cell_count, corrected_cells, check_ordinal, check_tier, check_anchor_nonce)
        values
          (${sessionId}, ${studentId}, ${studentId === null ? null : courseId}, 'check_spent', 'crossword', ${null}, ${checkSpentLever}, ${round},
           ${tokenPayload.nonce}, ${tokenPayload.boardId}, ${contentItemId}, ${correct}, 'board', ${timeTakenMs},
           ${correctedCells.length}, ${JSON.stringify(correctedCells)}::jsonb, ${checkOrdinal}, ${tier},
           ${anchor.nonce})
      `
    // HIGH 1 FIX (per-letter-check diff, unchanged by this pass): `cells`
    // (the per-letter answer key for this entry, on a HARD check) is emitted
    // ONLY once the insert above is CONFIRMED committed. A failure here --
    // for any reason -- costs the student the whole check: no letters (soft
    // or hard). NOTE (FOURTH FIX): unlike before, the budget slot itself was
    // already atomically claimed above, BEFORE this insert -- so a failed
    // insert after a successful claim now costs that one budget unit without
    // recording anything, an accepted trade for making the claim genuinely
    // atomic (see claimCrosswordCheckSlot's own docstring). It is still never
    // a lockout: the total budget is a small flat constant, and a genuine
    // round boundary resets it regardless of how many claims a prior cycle
    // lost to transient insert failures.
    const committed = await insertBestEffort(insertCheckSpent, studentIdForInsert, 'check_spent')
    if (!committed) {
      return Response.json({ ok: false, error: 'failed to record check' }, { status: 500 })
    }

    // A hard check mutates the factual grid (revealed letters) and its forced-
    // wrong state. Acknowledge that state before returning any letters; a
    // killed request can then be expired from the same committed snapshot.
    const progressVersion = parseSafeInt32(body.progress_version)
    if (!progressVersion.ok || progressVersion.value === null || progressVersion.value < 1) {
      return Response.json({ ok: false, error: 'invalid progress_version' }, { status: 400 })
    }
    const progressedGrid = Object.fromEntries(grid)
    if (tier === 'hard') {
      for (const cell of cells) if (!cell.correct && cell.correctLetter) progressedGrid[`${cell.x},${cell.y}`] = cell.correctLetter
    }
    const progress = await acknowledgeBoardProgress(sql, {
      attemptId: attempt.id, studentId: student.id, courseId: attemptCourseId,
      gameType: 'crossword', nonce: tokenPayload.nonce, boardId: tokenPayload.boardId,
      itemIds: tokenPayload.itemIds, version: progressVersion.value,
      snapshot: { schemaVersion: 1, gameType: 'crossword', cells: progressedGrid,
        hardCheckedItemIds: tier === 'hard' && !correct ? [contentItemId] : [], checksUsed: checkOrdinal },
    })
    if (!progress) return Response.json({ ok: false, error: 'failed to acknowledge checked grid' }, { status: 409 })

    return Response.json({
      ok: true,
      contentItemId,
      correct,
      tier,
      checksRemaining: Math.max(0, budget - checkOrdinal),
      cells,
      progressVersion: progress.version,
    })
  }

  // kind === 'complete' -----------------------------------------------------
  const terminalReasonClaimed = typeof body.terminal_reason === 'string' ? body.terminal_reason : null
  if (!terminalReasonClaimed || !(TERMINAL_REASONS as readonly string[]).includes(terminalReasonClaimed)) {
    return Response.json({ ok: false, error: 'invalid terminal_reason' }, { status: 400 })
  }
  // NOT re-derived -- trusted as-is from the client. See the route header's
  // "ASYMMETRY WITH CONNECTIONS" note for why that is safe here specifically.
  const terminalReason = terminalReasonClaimed as (typeof TERMINAL_REASONS)[number]

  // Never trust a client-supplied grading: the FULL board is graded fresh,
  // server-side, against the answers reconstructed above. `rawGrading` is
  // overridden below (once `anchor.checkedWrongEntries` is available) to
  // force any checked-and-found-wrong entry to 'wrong' permanently -- see
  // lib/games/crossword.ts's applyCheckedWrongOverride for why gradeBoard
  // alone is no longer trustworthy here: full auto-correction on `check`
  // means a checked-wrong entry's cells now hold the CORRECT letters, so
  // gradeBoard would otherwise score it 'correct'.
  const rawGrading = gradeBoard(board, grid)

  // Never trust a client-supplied checks-used count OR elapsed time: both are
  // recomputed fresh, together, from the ANCHORED serve cycle for this
  // (student, board) pair (HIGH 2 fix, THIRD FIX) -- see
  // lib/games/crossword-serve-anchor.ts's header for why this replaced the
  // old per-nonce lookups (a re-GET could otherwise reset both to zero, but a
  // genuine round boundary correctly still does) and for the "computed
  // entirely inside Postgres" clock-skew guarantee, which this keeps. A null
  // anchor is the same "should not happen" case the check path above fails
  // closed on -- 500, never a guessed budget or elapsed.
  const anchor = await resolveCrosswordServeAnchor(sql, student.id, tokenPayload.boardId, BOARD_TOKEN_TTL_SECONDS)
  if (!anchor) {
    console.error('crossword/submit: no eligible board_served anchor for this serve', {
      nonce: tokenPayload.nonce,
      board_id: tokenPayload.boardId,
    })
    return Response.json({ ok: false, error: 'failed to compute check budget' }, { status: 500 })
  }
  const checksUsed = anchor.checksUsed
  const serverElapsedMs: number | null = anchor.elapsedMs

  // FORCED-WRONG GRADING: any entry with a committed, HARD-tier check_spent
  // row whose is_correct = false, within the ANCHORED cycle (HIGH 2 fix,
  // THIRD FIX), grades 'wrong' here regardless of what gradeBoard just said
  // above -- derived entirely from committed DB rows
  // (lib/games/crossword-serve-anchor.ts's checkedWrongEntriesSinceAnchor),
  // never from anything the client claims. Scoped to the SAME cycle
  // `checksUsed` above is scoped to, so a round-1 hard check never bleeds
  // into round 2's grading.
  const grading = applyCheckedWrongOverride(rawGrading, anchor.checkedWrongEntries)

  // The full-bonus window (seconds) -- read back from the SNAPSHOT
  // board/route.ts wrote onto this token's own board_token_issued row at
  // issue time (MED 3 fix, `latestTimeLimitSeconds` above), never
  // independently re-resolved here and never trusted from anything the
  // client sent. A null snapshot (a token issued before this fix shipped, or
  // a write that failed at GET time -- both "should not happen" for a live
  // token) falls through to `timeBonusFor`'s own windowMs<=0 guard, which
  // pays zero bonus rather than fabricate a window.
  const timeLimitSeconds = latestTimeLimitSeconds
  const timeBonus = timeBonusFor(
    serverElapsedMs ?? Number.POSITIVE_INFINITY,
    (timeLimitSeconds ?? 0) * 1000,
    points.maxTimeBonus
  )

  const scored = scoreBoard(grading, checksUsed, entryCount, points, timeBonus)
  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  const netAfter = netBefore + scored.net

  // Dedupe on the nonce via the SAME generic index match's/Connections'
  // board_complete rows use (db/007's events_board_nonce_uidx, on
  // question_id where event_type = 'board_complete') -- not scoped to
  // game_type, so no new index is needed here either, per the plan this
  // route was built against.
  //
  // `lever` is resolved from the student's server-authoritative ARM, not
  // hardcoded (14 Aug 2026, second independent adversarial review). It used to
  // be the literal 'time', which meant a student with no arm -- every account
  // predating randomisation carries experimental_arm='none' -- logged
  // lever:'time' here while the SAME student's quiz/word/match rows logged
  // lever:'none'. One student, contradictory rows, and an analyst joining
  // events to course_enrollments could not reconcile them. Unlike check_spent
  // below (which writes 'none' because that row never touches the lever at
  // all), this row is where crossword's time lever is actually applied, so it
  // must report what the student was actually assigned.
  //
  // `time_limit` still carries the resolved window even when lever is 'none'.
  // That is deliberate and NOT the contradiction above: for crossword the
  // window is a bonus-DECAY reference, never a deadline (the grid counts up
  // and cannot time out -- DECISIONS.md forbids a 'timeout' terminal_reason),
  // so it is the value the board was actually scored against regardless of
  // arm. Dropping it to null for unassigned students would stop their bonus
  // decaying at all and hand them a scoring advantage.
  //
  // `server_time_taken_ms` (db/015) carries the server-authoritative elapsed
  // this board was actually scored against; `time_taken_ms` keeps carrying the
  // client's own clock, unmodified.
  // P4 fix (1 Sep 2026, DECISIONS.md "events.lever is a three-value
  // vocabulary"): same collapsed-null bug as the other four writers --
  // getCurrentStudentArm's null made a lookup ERROR indistinguishable from
  // "never assigned", both writing 'none'. getCurrentStudentArmResult keeps
  // them apart; on a genuine failure (already retried once inside
  // resolveActiveEnrollment) this writes the literal 'unresolved' instead.
  // UNLIKE the other four writers, `time_limit` on THIS row is deliberately
  // NOT nulled when the lever is unresolved -- see the comment a few lines
  // above ("`time_limit` still carries the resolved window even when lever
  // is 'none'"): `timeLimitSeconds` is the GET-time snapshot the grid was
  // actually scored against regardless of arm, and nulling it here would
  // stop the bonus decaying at all, a scoring ADVANTAGE, not a safe default.
  // Only the lever LABEL is uncertain on a lookup failure.
  const boardCompleteArmResult = await getCurrentStudentArmResult()
  const boardCompleteLever: EventLever = boardCompleteArmResult.ok ? resolveArmLever(boardCompleteArmResult.arm) : 'unresolved'
  //
  // FIFTH FIX (9 Aug 2026, escalated review, HIGH finding): `question_id`
  // below is `anchor.nonce`, NOT `tokenPayload.nonce` -- this used to key
  // completion to THIS request's own current token, which a mid-board page
  // refresh (a fresh `board_served` row/nonce, `isTokenCurrent` then forcing
  // the completion to redeem under it) could leave disagreeing with the
  // anchor `resolveCrosswordServeAnchor` actually scored against. The true
  // anchor row never got a matching board_complete, stayed "oldest
  // un-completed" forever, and was re-selected as the NEXT round's anchor --
  // carrying round 1's exhausted budget and permanent hard-wrong flags into
  // round 2, with no attacker required. Keying to `anchor.nonce` makes this
  // insert retire the SAME row `checksUsed`/`checkedWrongEntries` above were
  // just computed against, so `resolveServeAnchor`'s "oldest un-completed"
  // rule genuinely drops it from round 2's eligible set. See this file's
  // "FIFTH FIX" header block and lib/games/crossword-serve-anchor.ts's own
  // header note for the full trace.
  let commit: { outcome: 'inserted' | 'conflict' | 'error' }
  try {
    const finalized = await finalizeCrosswordAttempt(sql, {
      attemptId: attempt.id, studentId: student.id, courseId: attemptCourseId,
      nonce: tokenPayload.nonce, terminalReason, terminalSource: 'client', checksUsed,
      correct: grading.correct, wrong: grading.wrong, notAttempted: grading.notAttempted,
      timeLimit: timeLimitSeconds, clientElapsed: timeTakenMs, serverElapsed: serverElapsedMs,
      lever: boardCompleteLever, perfect: scored.perfect, net: scored.net,
      negativeApplied: grading.wrong > 0,
    })
    commit = { outcome: finalized.length > 0 ? 'inserted' : 'conflict' }
  } catch (err) {
    console.error('crossword/submit: attempt finalization failed', err)
    commit = { outcome: 'error' }
  }

  if (commit.outcome === 'conflict') {
    // A lost response to the FIRST 'complete' (network drop, tab suspend) --
    // read back what the winning attempt actually recorded and recompute its
    // full breakdown (scoreBoard is pure, so this reproduces the original
    // response exactly), same idempotent-replay shape connections/submit's
    // board_complete conflict branch uses.
    //
    // CONFIRMED IN REVIEW, ACCEPTED AS A KNOWN LOW-SEVERITY LIMITATION, NOT
    // FIXED HERE: `reveal.status` below is recomputed from the RESUBMITTED
    // `grid` on this retry request, not from whatever grid produced the
    // ORIGINAL, now-stored score. `storedScored`'s numeric tallies are
    // always correct (read from the committed row, never re-derived) and
    // scoreBoard() never reads `statuses` as a scoring input -- so this
    // cannot affect points, `checks_used`, or any committed DB row. The
    // narrow risk is purely a DISPLAY one: if a client left the grid
    // editable while a 'complete' response was in flight and the student
    // changed a cell before the retry landed, the per-entry green/red
    // highlighting on this specific replayed response could describe a
    // different grid than the one that was actually scored. Properly fixing
    // this needs persisting the original per-entry statuses at completion
    // time (e.g. into the free `submitted_text` column) and reading them
    // back here instead of re-grading -- out of scope for this pass; the
    // page (app/games/crossword/page.tsx) should lock the grid once a
    // 'complete' request is in flight to make this practically unreachable
    // even though the route itself does not guarantee it.
    try {
      // The attempt nonce is the terminal identity. A refreshed legacy
      // anchor cannot redirect an attempt-owned completion or its replay.
      const stored = (await sql`
        select checks_used, entries_correct, entries_wrong, entries_not_attempted, terminal_reason,
               points_delta, time_limit, server_time_taken_ms
        from events
        where question_id = ${tokenPayload.nonce} and event_type = 'board_complete'
        limit 1
      `) as Array<{
        checks_used: number | null
        entries_correct: number | null
        entries_wrong: number | null
        entries_not_attempted: number | null
        terminal_reason: string | null
        points_delta: number | null
        time_limit: number | null
        server_time_taken_ms: number | null
      }>
      if (stored.length > 0 && stored[0].terminal_reason) {
        // Same forced-wrong override applied to the ORIGINAL completion above
        // -- reused here so a replayed `reveal.status` cannot disagree with
        // what points_delta (read back from the stored row below) already
        // reflects for a checked-and-wrong entry.
        const freshGrading = applyCheckedWrongOverride(gradeBoard(board, grid), anchor.checkedWrongEntries)
        const storedGrading: BoardGrading = {
          correct: stored[0].entries_correct ?? 0,
          wrong: stored[0].entries_wrong ?? 0,
          notAttempted: stored[0].entries_not_attempted ?? 0,
          statuses: freshGrading.statuses,
        }
        const storedChecksUsed = stored[0].checks_used ?? 0
        // FIXED (8 Aug 2026, client slice review): timeBonus IS reproducible
        // on a replay after all -- db/015's `time_limit` and
        // `server_time_taken_ms` columns are both persisted on the original
        // board_complete row (see insertBoardComplete above), so the exact
        // window and server-authoritative elapsed the ORIGINAL request scored
        // against can be read back and re-fed through the same pure
        // timeBonusFor -> scoreBoard pipeline, rather than defaulting to 0 the
        // way this branch used to. That earlier default-0 left `potential`
        // (which never got timeBonus) short of `net` (force-overridden to the
        // real committed `points_delta`, which DID include timeBonus) --
        // inverting potential>=net, an invariant finishRound's RoundSummary
        // relies on. Recomputing timeBonus properly here makes storedScored's
        // OWN net agree with points_delta by construction (same pure inputs,
        // same pure functions), so the `net: exactNet` override below is now
        // purely defensive, not compensating for a real mismatch.
        const storedTimeBonus = timeBonusFor(
          stored[0].server_time_taken_ms ?? Number.POSITIVE_INFINITY,
          (stored[0].time_limit ?? 0) * 1000,
          points.maxTimeBonus
        )
        const storedScored = scoreBoard(storedGrading, storedChecksUsed, entryCount, points, storedTimeBonus)
        const exactNet = stored[0].points_delta ?? storedScored.net
        const reveal = board.entries.map((e) => ({
          contentItemId: e.contentItemId,
          answer: e.answer,
          status: freshGrading.statuses.get(e.contentItemId)!,
        }))
        return Response.json(
          {
            ok: false,
            error: 'already completed',
            duplicate: true,
            checksUsed: storedChecksUsed,
            ...storedScored,
            net: exactNet,
            reveal,
          },
          { status: 409 }
        )
      }
    } catch (err) {
      console.error('crossword/submit: stored-completion lookup failed', err)
    }
    // Lookup failed or found nothing (should not happen given the conflict
    // this branch is inside) -- fall back to the bare rejection rather than
    // fabricate a result.
    return Response.json({ ok: false, error: 'already completed', duplicate: true }, { status: 409 })
  }
  if (commit.outcome === 'error') {
    return Response.json({ ok: false, error: 'failed to record board completion' }, { status: 500 })
  }

  // 'inserted': the board is genuinely being completed for the first time.
  // Only now does the answer key reach the client, entry by entry, alongside
  // each entry's graded status.
  const reveal = board.entries.map((e) => ({
    contentItemId: e.contentItemId,
    answer: e.answer,
    status: grading.statuses.get(e.contentItemId)!,
  }))

  return Response.json({ ok: true, checksUsed, ...scored, reveal })
}
