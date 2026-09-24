// Package A6: pure grid-grading + scoring logic for crossword. Framework-free
// and DB-free, same reason as lib/games/connections.ts and lib/games/match.ts
// -- testable in isolation and reusable by app/api/crossword/submit/route.ts.
//
// Scope note: pure logic ONLY. No routes, no React, no @neondatabase/serverless
// import. This file still never imports resolveLever()/reconstructLeverState
// or branches on config.lever directly -- but as of 8 Aug 2026 (the time-lever
// slice) it IS lever-aware in a narrow, one-directional sense: gridSucceeded
// and CROSSWORD_LEVER_LOOKBACK below exist specifically to feed
// lib/games/crossword-lever.ts (the DB-touching glue file that actually calls
// lib/game/engine.ts's reconstructLeverState/resolveLever, kept OUT of this
// file so this one stays unit-testable without a database). gradeEntry/
// gradeBoard/scoreBoard themselves remain fully lever-independent --
// scoreBoard below takes an already-computed `timeBonus` number, never a
// GameConfig/LeverState, and never resolves a window itself. crossword
// declares `lever: 'time'` in ./registry.ts (superseding the earlier,
// provisional `'both'`) -- difficulty stays structurally unconsumable (see
// that entry's comments); only the time half is real.
//
// A board is a fixed grid of entries (db/013_add_crossword.sql), each entry
// mapping to exactly one content_items row. Boards are authored offline and
// persisted, never built at request time -- this file only grades an
// already-filled grid against an already-constructed board.

import type { GridPoints } from './registry.ts'

export type Direction = 'H' | 'V'

/** One placed entry on the board, as the SERVER knows it -- includes the
 *  answer. Never serialise `answer` to the client before the entry grades
 *  correct, or before the board is solved/revealed -- same "no answer key in
 *  the client bundle" rule as every other game. */
export interface CrosswordEntry {
  contentItemId: string
  answer: string // the fragment, e.g. "EMPATHY" -- compared case-insensitively
  x: number
  y: number
  direction: Direction
}

export interface CrosswordBoard {
  boardId: string
  subject: string
  entries: readonly CrosswordEntry[]
}

/** The grid as the student has filled it so far: one letter per CELL, not
 *  per entry -- this is the real physical crossword, where two crossing
 *  entries share a single cell value (typing into one can fill a cell of the
 *  other). Keyed "x,y", matching scripts/spike-crossword-density.mjs's and
 *  db/013's coordinate convention. */
export type GridState = ReadonlyMap<string, string>

function cellKey(x: number, y: number): string {
  return `${x},${y}`
}

function entryCells(entry: CrosswordEntry): Array<{ x: number; y: number }> {
  const cells: Array<{ x: number; y: number }> = []
  for (let i = 0; i < entry.answer.length; i++) {
    cells.push(entry.direction === 'H' ? { x: entry.x + i, y: entry.y } : { x: entry.x, y: entry.y + i })
  }
  return cells
}

/**
 * Standard crossword clue numbering (FIX, 11 Aug 2026): a cell gets a number
 * if ANY entry -- Across, Down, or both -- starts there; numbers run 1, 2,
 * 3 ... in reading order (top-to-bottom, then left-to-right); the number is
 * SHARED between directions -- an Across and a Down entry that both start at
 * the same cell get the SAME number, never two different ones.
 *
 * ROOT CAUSE this replaces: scripts/lib/crossword-plan.mjs's authoring step
 * (via scripts/author-crossword-boards.mjs) sorts every placed entry -- both
 * directions together -- into reading order and assigns each one a UNIQUE,
 * 0-INDEXED sequential index (`resolvedEntries.forEach((e, i) => { e.ordinal
 * = i })`), stored as crossword_entries.ordinal. That column is really an
 * authoring-time entry key (it doubles as this table's primary key component
 * alongside board_id) that app/api/crossword/board/route.ts and
 * app/games/crossword/page.tsx were, until this fix, also displaying
 * VERBATIM as the clue number -- hence "0 Down" as the first Down clue
 * (0-indexed, never offset to 1) and, more seriously, hence no two entries
 * could ever show the same number even when they start at the same cell
 * (each gets its own index in the combined sequence, not a shared one) --
 * exactly backwards from the convention this function restores.
 *
 * Computed HERE, at serve time (board/route.ts), rather than by correcting
 * the stored column: this keeps crossword_entries.ordinal free to keep doing
 * its original authoring-key/primary-key job untouched, needs no migration
 * or data correction on the live board, and -- because both the grid's
 * corner numbers and the clue lists are derived from the SAME `ordinal`
 * field the server returns -- makes the two displays structurally unable to
 * drift apart, the same guarantee a stored-but-separately-computed column
 * could not offer without a lot more care.
 *
 * Pure and geometry-only, like entryCells above -- takes only x/y (direction
 * is irrelevant to which cell "starts" a number; a cell numbers itself once
 * no matter how many entries begin there). Ties in reading order do not
 * matter: two entries at the identical (x, y) always resolve to the same
 * bucket regardless of which one this function visits first.
 */
export interface ClueNumberable {
  contentItemId: string
  x: number
  y: number
}

export function computeClueNumbers(entries: readonly ClueNumberable[]): ReadonlyMap<string, number> {
  const numberByCell = new Map<string, number>()
  const numberByContentItemId = new Map<string, number>()
  const sorted = [...entries].sort((a, b) => a.y - b.y || a.x - b.x)
  let next = 1
  for (const e of sorted) {
    const key = cellKey(e.x, e.y)
    let n = numberByCell.get(key)
    if (n === undefined) {
      n = next++
      numberByCell.set(key, n)
    }
    numberByContentItemId.set(e.contentItemId, n)
  }
  return numberByContentItemId
}

export type EntryStatus = 'correct' | 'wrong' | 'not_attempted'

/**
 * Grade one entry against the current grid state. An entry counts as
 * ATTEMPTED only when every one of its cells is filled -- decided explicitly
 * (7 Aug 2026, user's design call) over grading a partial fill as wrong. A
 * down entry that is only partially filled as spillover from crossing across
 * answers stays 'not_attempted', never 'wrong': grading per fully-filled
 * entry, not per cell, means a stray incomplete crossing word is never
 * billed as a mistake it wasn't actually attempted.
 *
 * Residual coupling, ACCEPTED not fixed (7 Aug 2026): if two crossing entries
 * are BOTH fully filled and their shared cell disagrees, that cannot happen
 * for the correct answer pair -- db/013's canPlace()-derived invariant means
 * a correctly authored board's two correct strings always agree at every
 * shared cell -- but a student's WRONG letter at a shared cell can make BOTH
 * entries that cross there grade wrong off that one mistake. This is a real
 * double-bill, structurally different from the partial-fill case above, and
 * was deliberately left as-is rather than solved with a second rule.
 */
export function gradeEntry(entry: CrosswordEntry, grid: GridState): EntryStatus {
  const letters: string[] = []
  for (const { x, y } of entryCells(entry)) {
    const letter = grid.get(cellKey(x, y))
    if (letter === undefined) return 'not_attempted'
    letters.push(letter)
  }
  return letters.join('').toUpperCase() === entry.answer.toUpperCase() ? 'correct' : 'wrong'
}

export interface BoardGrading {
  correct: number
  wrong: number
  notAttempted: number
  statuses: ReadonlyMap<string, EntryStatus> // keyed by contentItemId
}

/** Only a fully correct board can be marked solved or receive the answer reveal. */
export function isFullySolved(correct: number, wrong: number, notAttempted: number, total: number): boolean {
  return total > 0 && correct === total && wrong === 0 && notAttempted === 0
}

/** Per-cell detail for ONE entry, comparing the student's current grid fill
 *  against the answer letter-for-letter. `correctLetter` is present ONLY on a
 *  wrong cell AND only when the caller asked to reveal letters (the HARD
 *  tier -- see checkEntryCells below); a SOFT check never carries
 *  `correctLetter` at all, even on a wrong cell -- it is a right/wrong mask,
 *  nothing more (two-tier check-mechanic rework, 8 Aug 2026, explicit user
 *  design call restoring the learn-it-yourself path). A correct cell never
 *  carries a redundant answer letter alongside it either way. Grid geometry
 *  guarantees a checked entry's grid has exactly entry.answer.length cells
 *  (entryCells' own length), so this positional comparison is always
 *  well-defined -- never a diff/alignment problem. */
export interface CellCorrection {
  x: number
  y: number
  correct: boolean
  correctLetter?: string
}

/**
 * Per-cell check result for one entry -- app/api/crossword/submit/route.ts's
 * `check` handler powers its per-letter feedback response off this. Pure and
 * scope-free BY ITSELF: it says nothing about budget, completion state, tier,
 * or which entry is allowed to be checked -- the caller is responsible for
 * calling this ONLY for the single entry named in a check request, and ONLY
 * after that request has already passed every existing guard (not-attempted,
 * budget-exhausted, already-completed) and actually spent a budget unit. Do
 * not call this from anywhere that has not already enforced that scoping.
 *
 * `revealLetters` is the tier switch (two-tier check-mechanic rework, 8 Aug
 * 2026): `false` for a SOFT check (1st-3rd) -- every cell comes back as a
 * bare correct/incorrect mask, `correctLetter` omitted even when wrong.
 * `true` for a HARD check (4th-6th) -- the old always-auto-correct shape,
 * full per-letter reveal on every wrong cell. The caller (submit/route.ts)
 * derives which one applies from `checkTierForOrdinal`, server-side, off the
 * TTL-scoped committed check count -- never from anything client-supplied.
 */
export function checkEntryCells(entry: CrosswordEntry, grid: GridState, revealLetters: boolean): CellCorrection[] {
  return entryCells(entry).map(({ x, y }, i) => {
    const studentLetter = (grid.get(cellKey(x, y)) ?? '').toUpperCase()
    const correctLetter = entry.answer[i]!.toUpperCase()
    if (studentLetter === correctLetter) return { x, y, correct: true }
    return revealLetters ? { x, y, correct: false, correctLetter } : { x, y, correct: false }
  })
}

/**
 * Force any entry that was checked-and-found-wrong BY A HARD CHECK (a
 * committed check_spent row with is_correct = false AND check_tier = 'hard',
 * within the token TTL window -- see
 * lib/games/crossword-serve-anchor.ts's checkedWrongEntriesWithinTtl) to
 * grade 'wrong' at completion, permanently -- even though a hard check's full
 * auto-correction means that entry's cells now hold the right letters and
 * gradeBoard would otherwise call it 'correct'. Without this override a
 * student could hard-check an entry, receive the auto-corrected letters, and
 * legitimately score an answer they were handed rather than recalled.
 *
 * A SOFT check's wrong result must NEVER reach this function's input set --
 * that is the entire point of the soft tier (two-tier check-mechanic rework,
 * 8 Aug 2026, explicit user design call): it carries no penalty, so the
 * student can fix a soft-checked-wrong entry themselves and still score full
 * credit. checkedWrongEntriesWithinTtl enforces the tier filter; this
 * function only ever sees the ids it was handed, so it stays correct by
 * construction as long as callers keep passing a hard-only set.
 *
 * Only entries currently 'correct' or 'not_attempted' are flipped -- an
 * entry already 'wrong' is left alone (no double-count in the wrong tally).
 * 'not_attempted' should be structurally unreachable for a checked entry in
 * practice (the check handler rejects not_attempted before ever spending a
 * budget unit, so a checked-wrong entry is always fully filled at check
 * time), but handled anyway rather than assumed, same defence-in-depth
 * posture as this file's other guards.
 *
 * Pure: takes an already-computed BoardGrading and a set of contentItemIds,
 * returns a new BoardGrading with `correct`/`wrong`/`notAttempted` and
 * `statuses` all kept mutually consistent. Callers (submit/route.ts, both the
 * fresh-completion path and the idempotent-replay/conflict path) must run
 * this over gradeBoard's raw output before feeding it to scoreBoard or
 * exposing per-entry `status` in `reveal` -- otherwise scoring and the
 * displayed grade can disagree with what was actually logged.
 */
export function applyCheckedWrongOverride(
  grading: BoardGrading,
  checkedWrongEntryIds: ReadonlySet<string>
): BoardGrading {
  if (checkedWrongEntryIds.size === 0) return grading
  const statuses = new Map(grading.statuses)
  let { correct, wrong, notAttempted } = grading
  for (const id of checkedWrongEntryIds) {
    const current = statuses.get(id)
    if (current === undefined || current === 'wrong') continue
    statuses.set(id, 'wrong')
    wrong++
    if (current === 'correct') correct--
    else notAttempted--
  }
  return { correct, wrong, notAttempted, statuses }
}

/** Grade every entry on a board against the current grid state. Pure --
 *  reads nothing but its arguments. */
export function gradeBoard(board: CrosswordBoard, grid: GridState): BoardGrading {
  const statuses = new Map<string, EntryStatus>()
  let correct = 0
  let wrong = 0
  let notAttempted = 0
  for (const entry of board.entries) {
    const status = gradeEntry(entry, grid)
    statuses.set(entry.contentItemId, status)
    if (status === 'correct') correct++
    else if (status === 'wrong') wrong++
    else notAttempted++
  }
  return { correct, wrong, notAttempted, statuses }
}

/** Which tier a check spends: 'soft' for the SOFT | 'hard' band. */
export type CheckTier = 'soft' | 'hard'

/**
 * The TOTAL check budget for a board: `softCheckBudget + hardCheckBudget`,
 * now FLAT (two-tier check-mechanic rework, 8 Aug 2026 -- supersedes the
 * earlier `floor(entryCount / checkBudgetDivisor)` shape, which scaled with
 * board size). `entryCount` is accepted but unused -- kept as a parameter
 * purely so existing call sites (app/games/crossword/page.tsx's initial
 * "checks left" display, out of scope for this server-side rework) keep
 * compiling unchanged; the budget itself no longer depends on it. Pulled out
 * as its own function so the route and the client's local "N checks left"
 * display can never drift (same reasoning as isMistakeBudgetExhausted in
 * lib/games/connections.ts).
 */
export function checkBudget(entryCount: number, points: GridPoints): number {
  void entryCount
  return points.softCheckBudget + points.hardCheckBudget
}

/**
 * Which tier the Nth check (1-indexed, `ordinal`) of a board falls into --
 * the 1st through `softCheckBudget`-th are 'soft', the next `hardCheckBudget`
 * are 'hard', and anything past the combined total is exhausted (`null`).
 * `ordinal` must be the check's position within the TTL-scoped budget window
 * (i.e. `checksUsedBefore + 1`, lib/games/crossword-serve-anchor.ts's
 * `checksUsed`), NOT the per-nonce `check_ordinal` (db/018) used purely as a
 * concurrency lock -- those are two different counters for two different
 * purposes; see app/api/crossword/submit/route.ts's `check` handler for both.
 * Pure and budget-gate-free: the caller is responsible for having already
 * rejected `ordinal > checkBudget(entryCount, points)` (the total) as
 * budget-exhausted before ever calling this for real (a null return here
 * should be structurally unreachable past that gate, handled anyway as
 * defence in depth).
 */
export function checkTierForOrdinal(ordinal: number, points: GridPoints): CheckTier | null {
  if (ordinal < 1) return null
  if (ordinal <= points.softCheckBudget) return 'soft'
  if (ordinal <= points.softCheckBudget + points.hardCheckBudget) return 'hard'
  return null
}

/** Did this GRID count as a success for the time lever? Mirrors
 *  lib/games/match.ts's `boardSucceeded` exactly (same "strictly more than
 *  half" threshold) -- the board-grained analogue of one correct answer,
 *  restated for crossword's entry-count grain instead of match's pair-count
 *  grain. Used only to fold a student's crossword history into a LeverState
 *  server-side (lib/games/crossword-lever.ts's resolveCrosswordTimeWindowSeconds)
 *  -- gradeEntry/gradeBoard/scoreBoard never call this; GRADING itself stays
 *  fully lever-independent. */
export function gridSucceeded(correct: number, total: number): boolean {
  return total > 0 && correct * 2 > total
}

/** Bounded lookback for server-side lever-state reconstruction
 *  (lib/games/crossword-lever.ts): the most recent N `board_complete` rows
 *  for a student, never their entire crossword history. 10 mirrors quiz's/
 *  match's own round lengths in order of magnitude -- enough boards to smooth
 *  single-board noise out of the streak (the same smoothing INTENT as
 *  adaptive difficulty's two-consecutive rule, lib/game/engine.ts's
 *  nextDifficulty, applied here to board count rather than answer count)
 *  without letting a whole pilot's worth of play permanently pin today's
 *  window, and it caps the lookback query to a small fixed row count no
 *  matter how long a student has been playing crossword. */
export const CROSSWORD_LEVER_LOOKBACK = 10

/**
 * The time-bonus component of a board's score (8 Aug 2026, time-lever
 * slice): full `maxBonus` while `elapsedMs` is within `windowMs` (the
 * resolved full-bonus window from lib/game/engine.ts's
 * `resolveLever(..., 'grid')`), decaying LINEARLY to zero over a FURTHER
 * window's worth of time, floored at zero -- same "never negative" posture
 * as `scoreBoard`'s `checkBonus` (an unused-check floor of 0, never a
 * punishment). `elapsedMs` must always be the SERVER-authoritative value
 * (derived from the `board_served` event's own timestamp,
 * app/api/crossword/submit/route.ts), never the client-reported
 * `time_taken_ms` -- see that route's header.
 *
 * Boundary, exact: `elapsedMs === windowMs` still pays the FULL bonus (`<=`,
 * not `<`); `elapsedMs === 2 * windowMs` pays exactly zero, not a rounding
 * sliver either side. `elapsedMs` past `2 * windowMs` also pays exactly
 * zero -- decay never goes negative and is never extrapolated past the floor.
 */
export function timeBonusFor(elapsedMs: number, windowMs: number, maxBonus: number): number {
  if (maxBonus <= 0 || windowMs <= 0) return 0
  if (elapsedMs <= windowMs) return maxBonus
  const over = elapsedMs - windowMs
  if (over >= windowMs) return 0
  return Math.max(0, Math.round(maxBonus * (1 - over / windowMs)))
}

export interface ScoredCrosswordBoard {
  accrual: number // perEntry x correct, PLUS perWrong x wrong (perWrong is <= 0)
  bonus: number // perfectBonus, or 0
  checkBonus: number // perUnusedCheck x unused checks -- always >= 0, spending a check costs nothing directly
  timeBonus: number // timeBonusFor's output -- always >= 0, see that function's docstring
  net: number
  potential: number // no-mistake-cost view: correct-only accrual + bonus + checkBonus + timeBonus, mirrors match's/Connections' `potential`
  perfect: boolean
}

/**
 * Score a board given its grading and how many checks were spent.
 * `entryCount` is the board's total entry count -- pass board.entries.length;
 * kept as a separate argument so this function only needs the grading
 * result, not the full board (also still used for `fractionCorrect` below).
 *
 * `perfect` (the clean bonus) requires zero wrong AND zero not-attempted --
 * a board with unattempted entries never qualifies even with nothing wrong
 * submitted (7 Aug 2026, explicit user call: the bonus is for a FULLY solved
 * board, not merely a mistake-free partial one).
 *
 * Spending a check costs nothing directly -- it does not touch `accrual` or
 * any entry's own grade. The entire cost of using checks is the forgone
 * `checkBonus` on whatever was spent.
 *
 * `checksUsed` is the TOTAL check count (soft + hard combined, same value
 * logged into events.checks_used and returned to the client) -- two-tier
 * check-mechanic rework, 8 Aug 2026: `checkBonus` below now counts only
 * UNUSED SOFT checks, derived from this total by capping it at
 * `points.softCheckBudget` (`softChecksUsed = min(checksUsed,
 * softCheckBudget)`) rather than needing a second, separately-counted
 * parameter -- correct because tier is purely a function of a check's
 * ordinal position (checkTierForOrdinal above): the 1st through
 * softCheckBudget-th checks spent on a board are ALWAYS the soft ones,
 * whichever specific entries they happened to check, so the total alone is
 * enough to recover how many of those were used. A hard check already pays
 * for itself via the permanent wrong-flag (applyCheckedWrongOverride), so it
 * never also costs checkBonus.
 *
 * `timeBonus` (added 8 Aug 2026, time-lever slice) is the ONE component this
 * function does not compute itself -- it is handed in already-resolved
 * (`timeBonusFor` above, fed by lib/games/crossword-lever.ts's server-side
 * window resolution), because computing it here would require this file to
 * import lib/game/engine.ts and take a GameConfig/LeverState, breaking the
 * DB-free-pure-logic contract this file's header describes. Defaults to 0 so
 * every pre-existing call site (and every pre-existing test) is unaffected.
 * Floored defensively at 0 here too, even though `timeBonusFor` already
 * guarantees that -- same belt-and-braces posture as `unused` above.
 *
 * FIXED 8 Aug 2026 (HIGH 1, adversarial review): `checkBonus` and `timeBonus`
 * are now both scaled by `fractionCorrect` (`correct / entryCount`) before
 * being added to `net`. Before this fix, neither bonus had any dependency on
 * how much of the board was actually attempted -- an empty (0 correct / all
 * not-attempted) board still paid the FULL checkBonus (every check unused)
 * and the FULL timeBonus (submitted in a couple of seconds), because
 * `checkBonus` only ever looked at `checksUsed` and `timeBonus` only ever
 * looked at elapsed time -- neither read `grading.correct` at all. A student
 * could click Solve immediately, submit nothing, and farm
 * `floor(entryCount/3) x perUnusedCheck + maxTimeBonus` points every few
 * seconds. Scaling by `fractionCorrect` is smooth, not a cliff: a
 * nearly-complete fast board still earns nearly all of both bonuses, an
 * empty one earns none of either, and a fully-correct board (fraction 1) is
 * numerically unaffected -- every pre-existing test that scores a 100%-
 * correct board still gets the same numbers. `entryCount` is always > 0 for
 * a real board (crossword_entries has at least one row per board, enforced
 * at authoring time) but guarded anyway rather than asserted, same posture
 * as this file's other divisions.
 */
export function scoreBoard(
  grading: BoardGrading,
  checksUsed: number,
  entryCount: number,
  points: GridPoints,
  timeBonus: number = 0
): ScoredCrosswordBoard {
  const perfect = grading.wrong === 0 && grading.notAttempted === 0
  const accrual = grading.correct * points.perEntry + grading.wrong * points.perWrong
  const bonus = perfect ? points.perfectBonus : 0
  const softChecksUsed = Math.min(checksUsed, points.softCheckBudget)
  const unused = Math.max(0, points.softCheckBudget - softChecksUsed)
  const fractionCorrect = entryCount > 0 ? grading.correct / entryCount : 0
  const checkBonus = Math.round(unused * points.perUnusedCheck * fractionCorrect)
  const safeTimeBonus = Math.round(Math.max(0, timeBonus) * fractionCorrect)

  return {
    accrual,
    bonus,
    checkBonus,
    timeBonus: safeTimeBonus,
    net: accrual + bonus + checkBonus + safeTimeBonus,
    potential: grading.correct * points.perEntry + bonus + checkBonus + safeTimeBonus,
    perfect,
  }
}
