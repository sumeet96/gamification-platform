// Package A6: pure logic tests for crossword (lib/games/crossword.ts). Same
// style as tests/connections.test.ts — node --test, no external framework.
// Covers entry grading (including the partial-fill-is-not-attempted rule and
// the accepted double-bill edge case), board grading aggregation, the check
// budget, and board scoring (perfect-bonus gating, check-bonus linearity, the
// no-floor-needed negative-EV property, and the potential view). Routes, the
// API, and UI are a separate task and are not exercised here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  gradeEntry,
  gradeBoard,
  checkBudget,
  checkTierForOrdinal,
  scoreBoard,
  timeBonusFor,
  gridSucceeded,
  checkEntryCells,
  applyCheckedWrongOverride,
  computeClueNumbers,
  CROSSWORD_LEVER_LOOKBACK,
  type CrosswordBoard,
  type CrosswordEntry,
  type GridState,
  type ClueNumberable,
} from '../lib/games/crossword.ts'
import { getGame, type GridPoints } from '../lib/games/registry.ts'

const POINTS = getGame('crossword').points as GridPoints

/** A tiny two-entry crossing board: ACROSS "CAT" at (0,0)-(2,0), DOWN "COG"
 *  at (0,0)-(0,2) — they share the 'C' at (0,0). */
const across: CrosswordEntry = { contentItemId: 'across-1', answer: 'CAT', x: 0, y: 0, direction: 'H' }
const down: CrosswordEntry = { contentItemId: 'down-1', answer: 'COG', x: 0, y: 0, direction: 'V' }
const board: CrosswordBoard = { boardId: 'b1', subject: 'Test', entries: [across, down] }

function grid(cells: Record<string, string>): GridState {
  return new Map(Object.entries(cells))
}

test('gradeEntry: fully and correctly filled is correct', () => {
  assert.equal(gradeEntry(across, grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' })), 'correct')
})

test('gradeEntry: fully filled but wrong letters is wrong', () => {
  assert.equal(gradeEntry(across, grid({ '0,0': 'C', '1,0': 'O', '2,0': 'W' })), 'wrong')
})

test('gradeEntry: an entirely empty entry is not_attempted', () => {
  assert.equal(gradeEntry(across, grid({})), 'not_attempted')
})

test('gradeEntry: comparison is case-insensitive', () => {
  assert.equal(gradeEntry(across, grid({ '0,0': 'c', '1,0': 'a', '2,0': 't' })), 'correct')
})

test('gradeEntry: a down entry only partially filled by crossing across answers is not_attempted, never wrong', () => {
  // Only the shared cell (0,0) is filled, via typing ACROSS's "CAT" -- DOWN's
  // own (0,1) and (0,2) were never touched. This is the exact case the user
  // asked to be excluded from grading: incidental spillover must not cost a
  // mistake the student never actually attempted.
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' })
  assert.equal(gradeEntry(down, g), 'not_attempted')
})

test('gradeEntry: two crossing entries both fully filled with a bad shared letter can BOTH grade wrong -- accepted, not fixed', () => {
  // ACROSS filled wrong at the shared cell; DOWN filled fully (all 3 cells,
  // including its own copy of the same shared cell). One mistake, two wrongs
  // -- documented in crossword.ts's gradeEntry as a deliberate, accepted
  // double-bill, distinct from the partial-fill case above.
  const g = grid({ '0,0': 'X', '1,0': 'A', '2,0': 'T', '0,1': 'O', '0,2': 'G' })
  assert.equal(gradeEntry(across, g), 'wrong')
  assert.equal(gradeEntry(down, g), 'wrong')
})

test('gradeBoard: aggregates correct/wrong/not_attempted counts and per-entry statuses', () => {
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' }) // across correct, down not attempted
  const result = gradeBoard(board, g)
  assert.equal(result.correct, 1)
  assert.equal(result.wrong, 0)
  assert.equal(result.notAttempted, 1)
  assert.equal(result.statuses.get('across-1'), 'correct')
  assert.equal(result.statuses.get('down-1'), 'not_attempted')
})

// ---------------------------------------------------------------------------
// checkBudget / checkTierForOrdinal: two-tier check-mechanic rework (8 Aug
// 2026) -- the budget is now FLAT (softCheckBudget + hardCheckBudget), no
// longer derived from entry count, and split into an ordinal-ordered soft
// band then a hard band.
// ---------------------------------------------------------------------------

test('checkBudget: flat total (softCheckBudget + hardCheckBudget), independent of entry count', () => {
  assert.equal(checkBudget(10, POINTS), POINTS.softCheckBudget + POINTS.hardCheckBudget)
  assert.equal(checkBudget(9, POINTS), POINTS.softCheckBudget + POINTS.hardCheckBudget)
  assert.equal(checkBudget(22, POINTS), POINTS.softCheckBudget + POINTS.hardCheckBudget)
  assert.equal(checkBudget(2, POINTS), POINTS.softCheckBudget + POINTS.hardCheckBudget, 'flat, not floor(entryCount/divisor) -- unaffected by a tiny board')
})

test('checkTierForOrdinal: the 1st through softCheckBudget-th checks are soft', () => {
  for (let ordinal = 1; ordinal <= POINTS.softCheckBudget; ordinal++) {
    assert.equal(checkTierForOrdinal(ordinal, POINTS), 'soft', `check ${ordinal} should be soft`)
  }
})

test('checkTierForOrdinal: the 4th through 6th checks (softCheckBudget+1 .. total) are hard, matching the live 3/3 split', () => {
  const total = POINTS.softCheckBudget + POINTS.hardCheckBudget
  for (let ordinal = POINTS.softCheckBudget + 1; ordinal <= total; ordinal++) {
    assert.equal(checkTierForOrdinal(ordinal, POINTS), 'hard', `check ${ordinal} should be hard`)
  }
  // Concrete worked example matching the live board's 3 soft + 3 hard split.
  assert.equal(checkTierForOrdinal(4, POINTS), 'hard', 'the 4th check is the first hard one')
})

test('checkTierForOrdinal: the 7th check (past the combined total) is exhausted -- null, not a tier', () => {
  const total = POINTS.softCheckBudget + POINTS.hardCheckBudget
  assert.equal(checkTierForOrdinal(total + 1, POINTS), null)
  assert.equal(checkTierForOrdinal(7, POINTS), null, 'concrete: the 7th check on the live 3+3 board is exhausted')
})

test('checkTierForOrdinal: an ordinal below 1 is null (defence in depth, structurally unreachable)', () => {
  assert.equal(checkTierForOrdinal(0, POINTS), null)
  assert.equal(checkTierForOrdinal(-1, POINTS), null)
})

// A 10-entry board matching the user's worked example (5 correct / 2 wrong / 3
// not attempted), independent of the tiny 2-entry crossing fixture above --
// scoreBoard only needs a BoardGrading and an entry count, not the board itself.
const TEN_ENTRY_EXAMPLE = { correct: 5, wrong: 2, notAttempted: 3, statuses: new Map() }

test("scoreBoard: the user's worked example (5 correct, 2 wrong, 3 not attempted) nets 40 before checks", () => {
  const s = scoreBoard(TEN_ENTRY_EXAMPLE, /* checksUsed */ 3, /* entryCount */ 10, POINTS)
  assert.equal(s.accrual, 5 * POINTS.perEntry + 2 * POINTS.perWrong) // 50 + (-10) = 40
  assert.equal(s.bonus, 0, 'not a clean board -- 2 wrong and 3 not attempted')
  assert.equal(s.checkBonus, 0, 'all 3 checks spent -- nothing unused')
  assert.equal(s.net, 40)
})

test('scoreBoard: a fully correct board (10/10) with all soft checks retained nets accrual + bonus + full check bonus', () => {
  const grading = { correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }
  const s = scoreBoard(grading, /* checksUsed */ 0, /* entryCount */ 10, POINTS)
  assert.equal(s.accrual, 10 * POINTS.perEntry) // 100
  assert.equal(s.bonus, POINTS.perfectBonus) // 25
  assert.equal(s.checkBonus, POINTS.softCheckBudget * POINTS.perUnusedCheck) // all 3 soft checks retained -> 15
  assert.equal(s.perfect, true)
  assert.equal(s.net, 100 + 25 + POINTS.softCheckBudget * POINTS.perUnusedCheck)
})

test('scoreBoard: perfectBonus requires zero wrong AND zero not-attempted, not just zero wrong', () => {
  // 7 correct, 0 wrong, 3 not attempted -- nothing wrong was submitted, but
  // the board is not fully solved, so no bonus. Explicit user call (7 Aug
  // 2026): the bonus is for a FULLY solved board, not a mistake-free partial one.
  const grading = { correct: 7, wrong: 0, notAttempted: 3, statuses: new Map() }
  const s = scoreBoard(grading, 3, 10, POINTS)
  assert.equal(s.perfect, false)
  assert.equal(s.bonus, 0)
})

test('scoreBoard: check bonus is linear per unused SOFT check, not all-or-nothing', () => {
  // Using 1 of 3 soft checks still pays for the other 2 -- the exact fork the
  // user resolved explicitly (7 Aug design session): "+2x2 = 4 is the correct
  // one" (at the ORIGINAL perUnusedCheck of 2 -- raised to 5 in this session's
  // two-tier rework, so the live number is 2 x 5 = 10; the LINEARITY property
  // this test guards is unchanged).
  const grading = { correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }
  const s = scoreBoard(grading, /* checksUsed */ 1, /* entryCount */ 10, POINTS)
  assert.equal(s.checkBonus, 2 * POINTS.perUnusedCheck) // 10
})

test('scoreBoard: a HARD check never adds to checkBonus beyond what its own ordinal position already implies', () => {
  // 4 checks used (3 soft + 1 hard, softCheckBudget=3) vs. 3 checks used (all
  // soft) -- the 4th (hard) check must not additionally reduce checkBonus
  // beyond the soft-budget floor of 0: both leave 0 unused SOFT checks, so
  // checkBonus is identical either way -- the hard check's cost is paid via
  // applyCheckedWrongOverride, not checkBonus.
  const grading = { correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }
  const threeSoft = scoreBoard(grading, /* checksUsed */ 3, 10, POINTS)
  const threeSoftOneHard = scoreBoard(grading, /* checksUsed */ 4, 10, POINTS)
  assert.equal(threeSoft.checkBonus, 0)
  assert.equal(threeSoftOneHard.checkBonus, 0, 'a hard check must not double-charge checkBonus')
})

test('scoreBoard: a blind wrong guess nets strictly worse than leaving the entry blank -- no floor needed', () => {
  const guessed = scoreBoard({ correct: 0, wrong: 1, notAttempted: 9, statuses: new Map() }, 3, 10, POINTS)
  const blank = scoreBoard({ correct: 0, wrong: 0, notAttempted: 10, statuses: new Map() }, 3, 10, POINTS)
  assert.ok(guessed.net < blank.net, 'guessing wrong must never be better than leaving an entry unattempted')
})

test('scoreBoard: potential view drops the wrong-entry penalty but keeps bonus and checkBonus, mirroring match/Connections', () => {
  const failed = scoreBoard({ correct: 0, wrong: 5, notAttempted: 5, statuses: new Map() }, 3, 10, POINTS)
  assert.equal(failed.potential, 0 + 0 + failed.checkBonus, 'zero correct entries must not cost potential points')

  const clean = scoreBoard({ correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }, 0, 10, POINTS)
  assert.equal(clean.potential, clean.net, 'with no wrong-entry penalty applied the two views agree')
})

// ---------------------------------------------------------------------------
// scoreBoard's timeBonus parameter (8 Aug 2026, time-lever slice) -- default
// backward compatibility, and that it actually folds into net/potential.
// ---------------------------------------------------------------------------

test('scoreBoard: timeBonus defaults to 0 -- every pre-existing call site is unaffected', () => {
  const grading = { correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }
  const withDefault = scoreBoard(grading, 0, 10, POINTS)
  const withExplicitZero = scoreBoard(grading, 0, 10, POINTS, 0)
  assert.equal(withDefault.timeBonus, 0)
  assert.deepEqual(withDefault, withExplicitZero)
})

test('scoreBoard: a positive timeBonus adds to both net and potential, SCALED by fraction correct', () => {
  // HIGH 1 fix (8 Aug 2026 adversarial review): grading is 5/10 correct, so
  // fractionCorrect = 0.5 -- a full +20 input timeBonus pays out only +10,
  // not the raw +20 an un-scaled implementation would credit.
  const grading = { correct: 5, wrong: 2, notAttempted: 3, statuses: new Map() }
  const base = scoreBoard(grading, 3, 10, POINTS)
  const withBonus = scoreBoard(grading, 3, 10, POINTS, 20)
  assert.equal(withBonus.timeBonus, 10)
  assert.equal(withBonus.net, base.net + 10)
  assert.equal(withBonus.potential, base.potential + 10)
})

test('scoreBoard: timeBonus is unaffected by scaling on a fully-correct (fraction 1) board', () => {
  const grading = { correct: 10, wrong: 0, notAttempted: 0, statuses: new Map() }
  const withBonus = scoreBoard(grading, 0, 10, POINTS, 20)
  assert.equal(withBonus.timeBonus, 20, 'fraction correct is 1 -- full bonus, unscaled')
})

test('scoreBoard: a negative timeBonus is floored at 0, never subtracted -- same posture as checkBonus', () => {
  const grading = { correct: 5, wrong: 2, notAttempted: 3, statuses: new Map() }
  const base = scoreBoard(grading, 3, 10, POINTS)
  const withNegative = scoreBoard(grading, 3, 10, POINTS, -50)
  assert.equal(withNegative.timeBonus, 0)
  assert.equal(withNegative.net, base.net)
})

// ---------------------------------------------------------------------------
// HIGH 1 (8 Aug 2026 adversarial review): checkBonus and timeBonus must both
// be scaled by fraction correct, so an untouched/barely-attempted board
// cannot farm either bonus. The reported exploit: click Solve immediately,
// submit an empty grid -- 0 correct / 22 not_attempted on the live 22-entry
// board used to net +34 (checkBonus floor(22/3)x2=14, all checks unused,
// plus a full +20 timeBonus for a ~2-second submission), repeatable every
// few seconds.
// ---------------------------------------------------------------------------

test('scoreBoard: checkBonus is scaled by fraction correct, not paid out on a mostly-unattempted board', () => {
  // 5 correct / 5 not attempted out of 10, all 3 checks retained (unused=3).
  // Un-scaled: checkBonus = 3 * perUnusedCheck = 6. Scaled by fraction 0.5: 3.
  const grading = { correct: 5, wrong: 0, notAttempted: 5, statuses: new Map() }
  const s = scoreBoard(grading, 0, 10, POINTS)
  assert.equal(s.checkBonus, Math.round(3 * POINTS.perUnusedCheck * 0.5))
  assert.ok(s.checkBonus < 3 * POINTS.perUnusedCheck, 'must be strictly less than the un-scaled value')
})

test('scoreBoard: an EMPTY board submission (the reported exploit) nets exactly 0, not the full checkBonus + timeBonus', () => {
  // Mirrors the live 22-entry board and its registry points exactly: 0
  // correct, 0 wrong, 22 not attempted, 0 checks spent (flat soft budget of
  // POINTS.softCheckBudget, all unused), and a fast ~2-second submission
  // inside the full-bonus window (so timeBonusFor alone would return the
  // full maxTimeBonus).
  const entryCount = 22
  const grading = { correct: 0, wrong: 0, notAttempted: entryCount, statuses: new Map() }
  const windowMs = 360_000 // 6 minutes, an arbitrary full-bonus window
  const elapsedMs = 2_000 // ~2 seconds -- well inside the window
  const timeBonus = timeBonusFor(elapsedMs, windowMs, POINTS.maxTimeBonus)
  assert.equal(timeBonus, POINTS.maxTimeBonus, 'sanity check: the raw decay curve alone pays the full bonus here')

  const s = scoreBoard(grading, /* checksUsed */ 0, entryCount, POINTS, timeBonus)
  assert.equal(s.accrual, 0)
  assert.equal(s.bonus, 0, 'not a clean board -- entirely not attempted')
  assert.equal(s.checkBonus, 0, 'fraction correct is 0 -- no check bonus on an untouched board')
  assert.equal(s.timeBonus, 0, 'fraction correct is 0 -- no time bonus on an untouched board')
  assert.equal(s.net, 0, 'an empty-board submission must net exactly 0, not +34')
})

// ---------------------------------------------------------------------------
// timeBonusFor: the decay curve itself. Full bonus inside the window,
// linear decay to zero over a further window's worth of time, floored at 0.
// ---------------------------------------------------------------------------

test('timeBonusFor: full bonus while elapsed is inside the window', () => {
  assert.equal(timeBonusFor(0, 300_000, 20), 20)
  assert.equal(timeBonusFor(150_000, 300_000, 20), 20)
})

test('timeBonusFor: exact boundary -- elapsed === window still pays the FULL bonus', () => {
  assert.equal(timeBonusFor(300_000, 300_000, 20), 20)
})

test('timeBonusFor: decays linearly over a further window worth of time', () => {
  const windowMs = 300_000
  // Halfway through the decay window (window + windowMs/2) -> half the bonus.
  assert.equal(timeBonusFor(windowMs + windowMs / 2, windowMs, 20), 10)
  // A quarter through the decay window -> three quarters of the bonus.
  assert.equal(timeBonusFor(windowMs + windowMs / 4, windowMs, 20), 15)
})

test('timeBonusFor: exact boundary -- elapsed === 2x window pays exactly zero', () => {
  assert.equal(timeBonusFor(600_000, 300_000, 20), 0)
})

test('timeBonusFor: floors at 0 past the decay window, never goes negative', () => {
  assert.equal(timeBonusFor(10_000_000, 300_000, 20), 0)
})

test('timeBonusFor: a null/absent elapsed (modelled as +Infinity, see the submit route) always floors to 0', () => {
  assert.equal(timeBonusFor(Number.POSITIVE_INFINITY, 300_000, 20), 0)
})

test('timeBonusFor: zero or negative maxBonus/windowMs never produces a bonus (guards, not a crash)', () => {
  assert.equal(timeBonusFor(0, 300_000, 0), 0)
  assert.equal(timeBonusFor(0, 0, 20), 0)
})

// ---------------------------------------------------------------------------
// gridSucceeded: the board-grained "did this count as a win for the lever"
// threshold, mirroring match.ts's boardSucceeded.
// ---------------------------------------------------------------------------

test('gridSucceeded: strictly more than half correct is a success', () => {
  assert.equal(gridSucceeded(6, 10), true)
  assert.equal(gridSucceeded(5, 10), false, 'exactly half is not a success')
  assert.equal(gridSucceeded(0, 10), false)
})

test('gridSucceeded: an empty board (total 0) is never a success', () => {
  assert.equal(gridSucceeded(0, 0), false)
})

test('CROSSWORD_LEVER_LOOKBACK is a positive, bounded number', () => {
  assert.ok(CROSSWORD_LEVER_LOOKBACK > 0)
  assert.ok(Number.isInteger(CROSSWORD_LEVER_LOOKBACK))
})

// ---------------------------------------------------------------------------
// checkEntryCells: per-cell detail for the check mechanic's move from
// entry-level to per-letter feedback (8 Aug 2026), reworked the SAME day into
// two tiers (revealLetters=true/false). `revealLetters=true` (HARD tier) is
// the original always-auto-correct shape: every wrong cell reveals its
// correct letter, not just a near-miss (explicit user design call).
// `revealLetters=false` (SOFT tier, this session's rework) is a bare
// correct/incorrect mask -- correctLetter is NEVER present, even on a wrong
// cell, restoring the learn-it-yourself path.
// ---------------------------------------------------------------------------

test('checkEntryCells (hard tier): CENTIMENT vs SENTIMENT -- a single wrong letter reveals only that cell', () => {
  const entry: CrosswordEntry = { contentItemId: 'sentiment-1', answer: 'SENTIMENT', x: 0, y: 0, direction: 'H' }
  // Student typed "CENTIMENT" -- every letter matches except the first (C vs S).
  const g = grid({
    '0,0': 'C', '1,0': 'E', '2,0': 'N', '3,0': 'T', '4,0': 'I',
    '5,0': 'M', '6,0': 'E', '7,0': 'N', '8,0': 'T',
  })
  const cells = checkEntryCells(entry, g, /* revealLetters */ true)
  assert.equal(cells.length, 9)
  assert.deepEqual(cells[0], { x: 0, y: 0, correct: false, correctLetter: 'S' })
  for (let i = 1; i < cells.length; i++) {
    assert.equal(cells[i]!.correct, true, `cell ${i} should be correct`)
    assert.equal('correctLetter' in cells[i]!, false, `cell ${i} must not carry a correctLetter when correct`)
  }
})

test('checkEntryCells (hard tier): an entry every cell wrong (e.g. every cell "A") returns every correct letter', () => {
  // "down" is COG (C-O-G) -- none of its letters are 'A', so filling every
  // cell 'A' guarantees every cell is wrong.
  const g = grid({ '0,0': 'A', '0,1': 'A', '0,2': 'A' })
  const cells = checkEntryCells(down, g, /* revealLetters */ true)
  assert.deepEqual(cells, [
    { x: 0, y: 0, correct: false, correctLetter: 'C' },
    { x: 0, y: 1, correct: false, correctLetter: 'O' },
    { x: 0, y: 2, correct: false, correctLetter: 'G' },
  ])
})

test('checkEntryCells (hard tier): a fully correct entry returns every cell correct, no correctLetter anywhere', () => {
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' })
  const cells = checkEntryCells(across, g, /* revealLetters */ true)
  assert.deepEqual(cells, [
    { x: 0, y: 0, correct: true },
    { x: 1, y: 0, correct: true },
    { x: 2, y: 0, correct: true },
  ])
})

test('checkEntryCells (hard tier): comparison is case-insensitive, matching gradeEntry', () => {
  const g = grid({ '0,0': 'c', '1,0': 'a', '2,0': 't' })
  const cells = checkEntryCells(across, g, /* revealLetters */ true)
  assert.ok(cells.every((c) => c.correct))
})

// ---------------------------------------------------------------------------
// checkEntryCells (soft tier, revealLetters=false): a bare mask -- required
// coverage per the two-tier build spec: "a soft check returning a mask with
// ZERO correctLetter values", including on every wrong cell.
// ---------------------------------------------------------------------------

test('checkEntryCells (soft tier): an entry every cell wrong carries correct:false on every cell but correctLetter NOWHERE', () => {
  const g = grid({ '0,0': 'A', '0,1': 'A', '0,2': 'A' }) // down is COG -- every cell wrong
  const cells = checkEntryCells(down, g, /* revealLetters */ false)
  assert.deepEqual(cells, [
    { x: 0, y: 0, correct: false },
    { x: 0, y: 1, correct: false },
    { x: 0, y: 2, correct: false },
  ])
  assert.equal(cells.filter((c) => 'correctLetter' in c).length, 0, 'a soft check must never carry correctLetter, on any cell')
})

test('checkEntryCells (soft tier): a partially-wrong entry masks right/wrong per cell, still with zero correctLetter values', () => {
  const entry: CrosswordEntry = { contentItemId: 'sentiment-1', answer: 'SENTIMENT', x: 0, y: 0, direction: 'H' }
  const g = grid({
    '0,0': 'C', '1,0': 'E', '2,0': 'N', '3,0': 'T', '4,0': 'I',
    '5,0': 'M', '6,0': 'E', '7,0': 'N', '8,0': 'T',
  })
  const cells = checkEntryCells(entry, g, /* revealLetters */ false)
  assert.equal(cells.length, 9)
  assert.deepEqual(cells[0], { x: 0, y: 0, correct: false }, 'wrong cell, but no correctLetter')
  for (let i = 1; i < cells.length; i++) {
    assert.equal(cells[i]!.correct, true, `cell ${i} should be correct`)
  }
  assert.equal(cells.filter((c) => 'correctLetter' in c).length, 0, 'ZERO correctLetter values anywhere in a soft check response')
})

test('checkEntryCells (soft tier): a fully correct entry is identical to the hard-tier result -- correct cells never carry a letter either way', () => {
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' })
  const soft = checkEntryCells(across, g, /* revealLetters */ false)
  const hard = checkEntryCells(across, g, /* revealLetters */ true)
  assert.deepEqual(soft, hard)
  assert.deepEqual(soft, [
    { x: 0, y: 0, correct: true },
    { x: 1, y: 0, correct: true },
    { x: 2, y: 0, correct: true },
  ])
})

// ---------------------------------------------------------------------------
// End-to-end (pure-logic level): a SOFT-checked-wrong entry, fixed by the
// student themselves, must still grade 'correct' -- required coverage per the
// two-tier build spec. lib/games/crossword-serve-anchor.ts's
// checkedWrongEntriesSinceAnchor is what actually excludes a soft check's wrong
// result from ever reaching applyCheckedWrongOverride's input set (tested
// there); this test exercises the other half of that contract from
// crossword.ts's own side -- when the caller correctly hands
// applyCheckedWrongOverride an EMPTY set (because the only check spent on
// this entry was soft), the override is a no-op and the entry's genuine
// self-corrected 'correct' status survives untouched.
// ---------------------------------------------------------------------------

test('a soft-checked-wrong entry, fixed by the student themselves, still grades correct at completion', () => {
  // Student first fills ACROSS wrong ("COW" instead of "CAT") and soft-checks
  // it -- a bare mask, no letters handed over.
  const wrongFill = grid({ '0,0': 'C', '1,0': 'O', '2,0': 'W' })
  const softCells = checkEntryCells(across, wrongFill, /* revealLetters */ false)
  assert.ok(softCells.some((c) => !c.correct), 'sanity: the soft check does see the wrong cell(s)')
  assert.equal(softCells.filter((c) => 'correctLetter' in c).length, 0, 'but reveals no letters to fix it with')

  // The student fixes it themselves (not handed the letters) and DOWN is
  // filled correctly too -- both fully correct on the final submitted grid.
  const fixed = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T', '0,1': 'O', '0,2': 'G' })
  const rawGrading = gradeBoard(board, fixed)
  assert.equal(rawGrading.statuses.get('across-1'), 'correct')

  // Because the ONLY check spent on this entry was soft, the caller's
  // checkedWrongEntries set (lib/games/crossword-serve-anchor.ts's
  // checkedWrongEntriesSinceAnchor, tier-filtered to 'hard' only) is empty for
  // this entry -- applyCheckedWrongOverride must leave it alone, unlike the
  // hard-check case below.
  const overridden = applyCheckedWrongOverride(rawGrading, new Set())
  assert.equal(overridden.statuses.get('across-1'), 'correct', 'a soft check must never cost the entry its self-earned correct grade')
  assert.equal(overridden.correct, 2)
  assert.equal(overridden.wrong, 0)
})

// ---------------------------------------------------------------------------
// applyCheckedWrongOverride: a checked-and-wrong entry must grade 'wrong' at
// completion, permanently -- even once full auto-correction has left the
// grid holding that entry's correct letters (which would otherwise make
// gradeBoard call it 'correct'). (This is now specifically the HARD-check
// path -- see checkedWrongEntriesSinceAnchor's tier filter, this file's own
// checkEntryCells soft-tier tests above, and the end-to-end soft-check test
// immediately above this block.)
// ---------------------------------------------------------------------------

test('applyCheckedWrongOverride: an entry graded correct is forced to wrong when it was checked-and-wrong', () => {
  // The grid now holds CAT's correct letters (as if auto-correction just
  // wrote them in) -- gradeBoard alone would call this 'correct'.
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T', '0,1': 'O', '0,2': 'G' }) // both entries fully correct
  const rawGrading = gradeBoard(board, g)
  assert.equal(rawGrading.statuses.get('across-1'), 'correct', 'sanity: raw grading sees the auto-corrected letters as correct')
  assert.equal(rawGrading.correct, 2)
  assert.equal(rawGrading.wrong, 0)

  const overridden = applyCheckedWrongOverride(rawGrading, new Set(['across-1']))
  assert.equal(overridden.statuses.get('across-1'), 'wrong', 'must grade wrong despite the grid now holding the correct letters')
  assert.equal(overridden.statuses.get('down-1'), 'correct', 'an entry never checked-wrong is unaffected')
  assert.equal(overridden.correct, 1)
  assert.equal(overridden.wrong, 1)
  assert.equal(overridden.notAttempted, 0)
})

test('applyCheckedWrongOverride: an entry already wrong is unaffected, no double-count', () => {
  // Wrong letter at across's OWN last cell (2,0), not the shared (0,0) cell,
  // so down (COG) still grades cleanly correct -- avoids the accepted
  // shared-cell double-bill case gradeEntry's own docstring describes.
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'X', '0,1': 'O', '0,2': 'G' }) // across wrong, down correct
  const rawGrading = gradeBoard(board, g)
  assert.equal(rawGrading.wrong, 1)

  const overridden = applyCheckedWrongOverride(rawGrading, new Set(['across-1']))
  assert.deepEqual(overridden, rawGrading, 'an already-wrong entry must not change the tallies or statuses map')
})

test('applyCheckedWrongOverride: an unattempted entry flagged checked-wrong is forced to wrong (defence in depth)', () => {
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' }) // down never touched -> not_attempted
  const rawGrading = gradeBoard(board, g)
  assert.equal(rawGrading.statuses.get('down-1'), 'not_attempted')

  const overridden = applyCheckedWrongOverride(rawGrading, new Set(['down-1']))
  assert.equal(overridden.statuses.get('down-1'), 'wrong')
  assert.equal(overridden.notAttempted, 0)
  assert.equal(overridden.wrong, 1)
})

test('applyCheckedWrongOverride: an empty set of checked-wrong entries returns the grading unchanged', () => {
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T' })
  const rawGrading = gradeBoard(board, g)
  const overridden = applyCheckedWrongOverride(rawGrading, new Set())
  assert.equal(overridden, rawGrading, 'must return the SAME object, not just an equal one, when there is nothing to override')
})

test('applyCheckedWrongOverride: forcing wrong flows through scoreBoard -- a checked-wrong board never scores as if the reveal never happened', () => {
  const POINTS_LOCAL = getGame('crossword').points as GridPoints
  const g = grid({ '0,0': 'C', '1,0': 'A', '2,0': 'T', '0,1': 'O', '0,2': 'G' }) // both auto-corrected to correct
  const rawGrading = gradeBoard(board, g)
  const overridden = applyCheckedWrongOverride(rawGrading, new Set(['across-1']))

  const scoredRaw = scoreBoard(rawGrading, 1, 2, POINTS_LOCAL)
  const scoredOverridden = scoreBoard(overridden, 1, 2, POINTS_LOCAL)
  assert.ok(scoredOverridden.net < scoredRaw.net, 'the forced-wrong board must score strictly worse than the un-overridden one')
  assert.equal(scoredOverridden.perfect, false, 'a board with a forced-wrong entry can never earn the perfect bonus')
})

// ---- computeClueNumbers -----------------------------------------------------
// Standard crossword numbering: 1-indexed, reading order, SHARED between an
// Across and a Down entry that start at the same cell. Fixes the "0 Down"
// bug -- see that function's header in lib/games/crossword.ts for the root
// cause (crossword_entries.ordinal is a 0-indexed, never-shared authoring
// key, not a display number).

test('computeClueNumbers: numbering is 1-indexed, never 0-indexed', () => {
  const entries: ClueNumberable[] = [{ contentItemId: 'a', x: 0, y: 0 }]
  const numbers = computeClueNumbers(entries)
  assert.equal(numbers.get('a'), 1)
})

test('computeClueNumbers: a cell that starts BOTH an Across and a Down entry gets ONE shared number', () => {
  // Mirrors this file's own across/down fixture: both start at (0,0).
  const entries: ClueNumberable[] = [
    { contentItemId: across.contentItemId, x: across.x, y: across.y },
    { contentItemId: down.contentItemId, x: down.x, y: down.y },
  ]
  const numbers = computeClueNumbers(entries)
  assert.equal(numbers.get('across-1'), 1)
  assert.equal(numbers.get('down-1'), 1, 'the down entry sharing the across entry\'s start cell must get the SAME number, not the next one')
})

test('computeClueNumbers: runs in reading order (top-to-bottom, then left-to-right), not placement/input order', () => {
  // Deliberately fed out of reading order to prove the function sorts
  // rather than trusting input order.
  const entries: ClueNumberable[] = [
    { contentItemId: 'row1-col5', x: 5, y: 1 },
    { contentItemId: 'row0-col0', x: 0, y: 0 },
    { contentItemId: 'row1-col2', x: 2, y: 1 },
    { contentItemId: 'row0-col3', x: 3, y: 0 },
  ]
  const numbers = computeClueNumbers(entries)
  assert.equal(numbers.get('row0-col0'), 1)
  assert.equal(numbers.get('row0-col3'), 2)
  assert.equal(numbers.get('row1-col2'), 3)
  assert.equal(numbers.get('row1-col5'), 4)
})

test('computeClueNumbers: a shared start cell does not consume a number that a later distinct cell would otherwise get', () => {
  // Three distinct start cells; the middle one is shared by two entries. The
  // shared cell must consume exactly ONE number (2), not two -- so the third
  // distinct cell gets 3, not 4.
  const entries: ClueNumberable[] = [
    { contentItemId: 'solo-first', x: 0, y: 0 },
    { contentItemId: 'shared-across', x: 5, y: 1 },
    { contentItemId: 'shared-down', x: 5, y: 1 },
    { contentItemId: 'solo-last', x: 0, y: 2 },
  ]
  const numbers = computeClueNumbers(entries)
  assert.equal(numbers.get('solo-first'), 1)
  assert.equal(numbers.get('shared-across'), 2)
  assert.equal(numbers.get('shared-down'), 2)
  assert.equal(numbers.get('solo-last'), 3)
})

test('computeClueNumbers: input order does not affect the result -- same entries, shuffled, produce identical numbers', () => {
  const entries: ClueNumberable[] = [
    { contentItemId: 'x0y0', x: 0, y: 0 },
    { contentItemId: 'x5y0', x: 5, y: 0 },
    { contentItemId: 'x0y3-a', x: 0, y: 3 },
    { contentItemId: 'x0y3-b', x: 0, y: 3 },
  ]
  const forward = computeClueNumbers(entries)
  const reversed = computeClueNumbers([...entries].reverse())
  for (const e of entries) {
    assert.equal(reversed.get(e.contentItemId), forward.get(e.contentItemId), `order-independence broke for ${e.contentItemId}`)
  }
})
