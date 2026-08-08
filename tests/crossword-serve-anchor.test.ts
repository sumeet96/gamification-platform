// Package A6, time-lever slice, HIGH 2 fix (8 Aug 2026 adversarial review),
// THIRD FIX (9 Aug 2026, four-finding adversarial review of the two-tier
// check-mechanic diff), FOURTH FIX (9 Aug 2026, escalated review -- the
// atomic check-slot claim, db/021): tests for
// lib/games/crossword-serve-anchor.ts -- the pure decision functions
// (resolveServeAnchor, checksSpentSinceAnchor, checkedWrongEntriesSinceAnchor),
// exercised directly on plain numbers, and the DB-touching glue
// (resolveCrosswordServeAnchor, claimCrosswordCheckSlot), exercised with a
// fakeSql mirroring tests/crossword-lever.test.ts's pattern.
//
// Covers every scenario these fixes are required to handle correctly:
//   - the FIRST exploit (still closed, tests unchanged below): a re-GET must
//     not reset the scored elapsed time back to zero.
//   - the innocent reload: a genuine break longer than the token TTL must
//     start a fresh cycle, never lock a student out of their own board (the
//     package A1 lockout is the standing cautionary example for this class
//     of bug -- see AGENTS.md).
//   - THE THIRD FIX (replacing the SECOND FIX's TTL-wide window): a genuine
//     round boundary ("keep going -> next round" on the SAME board, well
//     within the TTL) MUST reset the check budget and the forced-wrong set --
//     round 2 gets a fresh soft budget, a round-1 hard-checked entry grades
//     correct in round 2 when retyped correctly, and round 2's
//     checks_used/checkBonus reflect ONLY round 2 -- while a mid-cycle re-GET
//     (same round, e.g. a page refresh before completing) must NOT reset
//     either, same property the FIRST fix originally established. See
//     crossword-serve-anchor.ts's "THIRD FIX" header note.
//   - THE FOURTH FIX (this pass): claimCrosswordCheckSlot's atomic claim must
//     hold under a STAGGERED concurrent burst (not just perfectly
//     simultaneous requests -- the OLD gate's actual blind spot), yielding at
//     most the budgeted number of committed claims and at most
//     hardCheckBudget letter-bearing HARD responses, with the tier always
//     derived from the claim itself, never a prior read.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveServeAnchor,
  checksSpentSinceAnchor,
  checkedWrongEntriesSinceAnchor,
  resolveCrosswordServeAnchor,
  claimCrosswordCheckSlot,
  type ServedCandidate,
  type CheckSpentRecord,
} from '../lib/games/crossword-serve-anchor.ts'
import { checkTierForOrdinal, checkEntryCells, type CrosswordEntry } from '../lib/games/crossword.ts'
import { getGame, type GridPoints } from '../lib/games/registry.ts'

const POINTS = getGame('crossword').points as GridPoints

const TTL_MS = 30 * 60 * 1000 // mirrors BOARD_TOKEN_TTL_SECONDS (30 min)

// ---------------------------------------------------------------------------
// resolveServeAnchor -- pure. UNCHANGED by the THIRD FIX: it still governs
// elapsedMs/timeBonus only, and its own "oldest un-completed serve" rule is
// exactly what makes the anchor move to a fresh, small-elapsed row at a
// genuine round boundary (a real `board_complete` retires the old row) while
// staying put across a mid-cycle re-GET (the old row is still un-completed).
// ---------------------------------------------------------------------------

test('resolveServeAnchor: a single eligible serve anchors to itself', () => {
  const served: ServedCandidate[] = [{ id: 'row-1', nonce: 'n1', elapsedMs: 5_000, completed: false }]
  const anchor = resolveServeAnchor(TTL_MS, served)
  assert.deepEqual(anchor, { id: 'row-1', nonce: 'n1', elapsedMs: 5_000 })
})

test('resolveServeAnchor: THE EXPLOIT -- a re-GET must anchor to the OLDEST eligible serve, not the freshest', () => {
  // GET at T0 (20 minutes ago), solve offline, GET again right before
  // submitting (a few seconds ago). Both are within the TTL and neither is
  // completed -- the anchor must be the OLD one, so the scored elapsed
  // reflects the true ~20 minutes, not the freshly-minted nonce's ~0.
  const served: ServedCandidate[] = [
    { id: 'row-old', nonce: 'old', elapsedMs: 20 * 60 * 1000, completed: false },
    { id: 'row-fresh', nonce: 'fresh', elapsedMs: 2_000, completed: false },
  ]
  const anchor = resolveServeAnchor(TTL_MS, served)
  assert.equal(anchor?.nonce, 'old')
  assert.equal(anchor?.id, 'row-old')
  assert.equal(anchor?.elapsedMs, 20 * 60 * 1000)
})

test('resolveServeAnchor: THE INNOCENT RELOAD -- a genuinely stale (expired) serve is excluded, never locking out a fresh attempt', () => {
  // The first serve is older than the TTL (a real break, or an abandoned
  // attempt from a previous session) -- its own board token would no longer
  // even pass readBoardToken's TTL check, so it must not anchor a NEW
  // attempt. The fresh serve anchors normally instead.
  const served: ServedCandidate[] = [
    { id: 'row-stale', nonce: 'stale', elapsedMs: TTL_MS + 60_000, completed: false },
    { id: 'row-fresh', nonce: 'fresh', elapsedMs: 3_000, completed: false },
  ]
  const anchor = resolveServeAnchor(TTL_MS, served)
  assert.equal(anchor?.nonce, 'fresh')
  assert.equal(anchor?.elapsedMs, 3_000)
})

test('resolveServeAnchor: a completed serve is never eligible, even if it is the oldest', () => {
  // This student already completed an earlier serve of the SAME board (the
  // one live board got re-served in a later round) -- that old, already-
  // scored serve must not anchor a brand new attempt.
  const served: ServedCandidate[] = [
    { id: 'row-scored', nonce: 'already-scored', elapsedMs: 10 * 60 * 1000, completed: true },
    { id: 'row-new', nonce: 'new-attempt', elapsedMs: 30_000, completed: false },
  ]
  const anchor = resolveServeAnchor(TTL_MS, served)
  assert.equal(anchor?.nonce, 'new-attempt')
})

test('resolveServeAnchor: no eligible candidate returns null (structurally "should not happen")', () => {
  assert.equal(resolveServeAnchor(TTL_MS, []), null)
  assert.equal(resolveServeAnchor(TTL_MS, [{ id: 'row-1', nonce: 'n1', elapsedMs: 5_000, completed: true }]), null)
  assert.equal(resolveServeAnchor(TTL_MS, [{ id: 'row-1', nonce: 'n1', elapsedMs: TTL_MS + 1, completed: false }]), null)
})

test('resolveServeAnchor: exact TTL boundary is still eligible (<=, not <)', () => {
  const anchor = resolveServeAnchor(TTL_MS, [{ id: 'row-1', nonce: 'n1', elapsedMs: TTL_MS, completed: false }])
  assert.equal(anchor?.nonce, 'n1')
})

// ---------------------------------------------------------------------------
// checksSpentSinceAnchor -- pure (THIRD FIX: anchor-relative again, restoring
// the FIRST fix's cutoff after the SECOND FIX's TTL-wide detour)
// ---------------------------------------------------------------------------

test("checksSpentSinceAnchor: counts every check at or after the anchor's own elapsed", () => {
  const anchorElapsedMs = 20 * 60 * 1000
  const checks = [18 * 60 * 1000, 5 * 60 * 1000, 25 * 60 * 1000] // the last one is BEFORE the anchor (larger elapsed = older)
  assert.equal(checksSpentSinceAnchor(anchorElapsedMs, checks), 2)
})

test("checksSpentSinceAnchor: THE ROUND BOUNDARY -- checks from a since-completed earlier cycle do not count against a fresh anchor", () => {
  // Round 1 spent 6 checks ~19-20 minutes ago and then genuinely completed;
  // round 2's GET a moment later anchors to its OWN fresh, small-elapsed row.
  const anchorElapsedMs = 2_000 // round 2's own anchor, a couple of seconds old
  const round1Checks = [20 * 60 * 1000, 19.8 * 60 * 1000, 19.6 * 60 * 1000, 19.4 * 60 * 1000, 19.2 * 60 * 1000, 19.0 * 60 * 1000]
  assert.equal(checksSpentSinceAnchor(anchorElapsedMs, round1Checks), 0, 'round 2 gets a fresh budget')
})

test("checksSpentSinceAnchor: THE MID-CYCLE RE-GET -- checks made after a re-GET still count, because the un-completed anchor didn't move", () => {
  // The anchor is still the ORIGINAL serve (large elapsed, un-completed); a
  // check made moments ago (small elapsed) happened AFTER the anchor was
  // served, so it still counts.
  const anchorElapsedMs = 20 * 60 * 1000
  const checksAfterRefresh = [3_000, 1_500]
  assert.equal(checksSpentSinceAnchor(anchorElapsedMs, checksAfterRefresh), 2)
})

test('checksSpentSinceAnchor: empty input is zero checks', () => {
  assert.equal(checksSpentSinceAnchor(10_000, []), 0)
})

// ---------------------------------------------------------------------------
// checkedWrongEntriesSinceAnchor -- pure (forced-wrong-at-completion slice,
// THIRD FIX: anchor-relative again, carrying the tier-awareness added by the
// per-letter-check diff forward with it)
// ---------------------------------------------------------------------------

test('checkedWrongEntriesSinceAnchor: only entries with a wrong HARD check at or after the anchor are flagged', () => {
  const anchorElapsedMs = 15 * 60 * 1000
  const records: CheckSpentRecord[] = [
    { contentItemId: 'e-wrong', elapsedMs: 10 * 60 * 1000, correct: false, tier: 'hard' },
    { contentItemId: 'e-right', elapsedMs: 5 * 60 * 1000, correct: true, tier: 'hard' },
  ]
  const result = checkedWrongEntriesSinceAnchor(anchorElapsedMs, records)
  assert.deepEqual([...result], ['e-wrong'])
})

test('checkedWrongEntriesSinceAnchor: THE ROUND BOUNDARY -- a round-1 hard-checked-wrong entry is cleared once round 2 anchors fresh', () => {
  const anchorElapsedMs = 2_000 // round 2's own fresh anchor
  const records: CheckSpentRecord[] = [{ contentItemId: 'e-old', elapsedMs: 20 * 60 * 1000, correct: false, tier: 'hard' }]
  assert.equal(
    checkedWrongEntriesSinceAnchor(anchorElapsedMs, records).size,
    0,
    "round 1's hard-wrong flag does not survive into round 2"
  )
})

test('checkedWrongEntriesSinceAnchor: a wrong HARD check from the same still-open cycle (after a mid-cycle re-GET) stays flagged', () => {
  const anchorElapsedMs = 20 * 60 * 1000 // un-completed, still the anchor
  const records: CheckSpentRecord[] = [{ contentItemId: 'e-1', elapsedMs: 3_000, correct: false, tier: 'hard' }]
  assert.deepEqual([...checkedWrongEntriesSinceAnchor(anchorElapsedMs, records)], ['e-1'])
})

test('checkedWrongEntriesSinceAnchor: any wrong HARD check flags the entry even if a later check of the same entry was correct', () => {
  const anchorElapsedMs = 20 * 60 * 1000
  const records: CheckSpentRecord[] = [
    { contentItemId: 'e-1', elapsedMs: 15 * 60 * 1000, correct: false, tier: 'hard' }, // checked wrong first
    { contentItemId: 'e-1', elapsedMs: 5 * 60 * 1000, correct: true, tier: 'hard' },   // fixed and re-checked correct
  ]
  const result = checkedWrongEntriesSinceAnchor(anchorElapsedMs, records)
  assert.deepEqual([...result], ['e-1'], 'one wrong check is enough -- a later correct re-check does not clear the flag')
})

test('checkedWrongEntriesSinceAnchor: empty input flags nothing', () => {
  assert.equal(checkedWrongEntriesSinceAnchor(10_000, []).size, 0)
})

// ---------------------------------------------------------------------------
// checkedWrongEntriesSinceAnchor: two-tier check-mechanic rework (8 Aug 2026)
// -- a SOFT check must NEVER force an entry wrong, however wrong it was.
// ---------------------------------------------------------------------------

test('checkedWrongEntriesSinceAnchor: a wrong SOFT check never flags the entry -- the whole point of the soft tier', () => {
  const anchorElapsedMs = 30 * 60 * 1000
  const records: CheckSpentRecord[] = [{ contentItemId: 'e-soft-wrong', elapsedMs: 5 * 60 * 1000, correct: false, tier: 'soft' }]
  assert.equal(checkedWrongEntriesSinceAnchor(anchorElapsedMs, records).size, 0)
})

test('checkedWrongEntriesSinceAnchor: a pre-migration row with a null tier is treated like soft, never flagged', () => {
  // db/019: pre-existing check_spent rows (all pre-pilot dev/live-verification
  // data) read check_tier = null -- the conservative direction is to NOT
  // force-flag them, since the two-tier design never actually applied to them.
  const anchorElapsedMs = 30 * 60 * 1000
  const records: CheckSpentRecord[] = [{ contentItemId: 'e-legacy', elapsedMs: 5 * 60 * 1000, correct: false, tier: null }]
  assert.equal(checkedWrongEntriesSinceAnchor(anchorElapsedMs, records).size, 0)
})

test('checkedWrongEntriesSinceAnchor: a mix of soft-wrong and hard-wrong checks on different entries flags only the hard one', () => {
  const anchorElapsedMs = 30 * 60 * 1000
  const records: CheckSpentRecord[] = [
    { contentItemId: 'e-soft', elapsedMs: 10 * 60 * 1000, correct: false, tier: 'soft' },
    { contentItemId: 'e-hard', elapsedMs: 5 * 60 * 1000, correct: false, tier: 'hard' },
  ]
  assert.deepEqual([...checkedWrongEntriesSinceAnchor(anchorElapsedMs, records)], ['e-hard'])
})

test('checkedWrongEntriesSinceAnchor: the SAME entry checked soft-wrong then hard-wrong is flagged (the hard check is what counts)', () => {
  const anchorElapsedMs = 30 * 60 * 1000
  const records: CheckSpentRecord[] = [
    { contentItemId: 'e-1', elapsedMs: 10 * 60 * 1000, correct: false, tier: 'soft' },
    { contentItemId: 'e-1', elapsedMs: 5 * 60 * 1000, correct: false, tier: 'hard' },
  ]
  assert.deepEqual([...checkedWrongEntriesSinceAnchor(anchorElapsedMs, records)], ['e-1'])
})

// ---------------------------------------------------------------------------
// resolveCrosswordServeAnchor -- DB-touching glue, fakeSql
// ---------------------------------------------------------------------------

/** Two-call fakeSql: the first call is the board_served lookup, the second
 *  is the check_spent lookup -- mirrors the two queries
 *  resolveCrosswordServeAnchor issues in order. */
function fakeSqlSequence(responses: unknown[][]) {
  let call = 0
  return (async () => {
    const rows = responses[call] ?? []
    call += 1
    return rows
  }) as unknown as Parameters<typeof resolveCrosswordServeAnchor>[0]
}

test('resolveCrosswordServeAnchor: wires the anchor, checksUsed, and checkedWrongEntries together end to end', async () => {
  const servedRows = [{ id: 'row-1', nonce: 'n1', elapsed_ms: 120_000, completed: false }]
  const checkRows = [
    { elapsed_ms: 60_000, content_item_id: 'e-right', is_correct: true, check_tier: 'hard' },
    { elapsed_ms: 90_000, content_item_id: 'e-wrong', is_correct: false, check_tier: 'hard' },
  ]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.id, 'row-1')
  assert.equal(result?.nonce, 'n1')
  assert.equal(result?.elapsedMs, 120_000)
  assert.equal(result?.checksUsed, 2)
  assert.deepEqual(result?.checkedWrongEntries, new Set(['e-wrong']))
})

test('resolveCrosswordServeAnchor: a check_spent row missing content_item_id or is_correct is excluded from checkedWrongEntries, not crashed on', async () => {
  const servedRows = [{ id: 'row-1', nonce: 'n1', elapsed_ms: 60_000, completed: false }]
  const checkRows = [{ elapsed_ms: 30_000, content_item_id: null, is_correct: false, check_tier: 'hard' }]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.checksUsed, 1, 'still counts toward the budget')
  assert.equal(result?.checkedWrongEntries.size, 0, 'but cannot be attributed to a specific entry')
})

test('resolveCrosswordServeAnchor: a wrong SOFT check counts toward checksUsed but is excluded from checkedWrongEntries', async () => {
  const servedRows = [{ id: 'row-1', nonce: 'n1', elapsed_ms: 60_000, completed: false }]
  const checkRows = [{ elapsed_ms: 30_000, content_item_id: 'e-soft', is_correct: false, check_tier: 'soft' }]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.checksUsed, 1, 'a soft check still consumes budget')
  assert.equal(result?.checkedWrongEntries.size, 0, 'but a soft check must never force an entry wrong')
})

test('resolveCrosswordServeAnchor: a check_spent row with a null (pre-migration) check_tier is treated like soft, never flagged', async () => {
  const servedRows = [{ id: 'row-1', nonce: 'n1', elapsed_ms: 60_000, completed: false }]
  const checkRows = [{ elapsed_ms: 30_000, content_item_id: 'e-legacy', is_correct: false, check_tier: null }]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.checkedWrongEntries.size, 0)
})

test('resolveCrosswordServeAnchor: THE ROUND BOUNDARY, end to end -- checksUsed resets once the old serve genuinely completes and a fresh round anchors', async () => {
  // Round 1: 7 checks spent ~18-20 minutes ago under the original serve,
  // which then genuinely completed (a real board_complete row -- unlike the
  // SECOND FIX's exploit scenario, this is an honest "keep going -> next
  // round" click) -- so it is now `completed: true` and drops out of
  // resolveServeAnchor's eligible set. The student's re-GET for round 2
  // minted a fresh, un-completed board_served row a couple of seconds ago.
  const servedRows = [
    { id: 'row-round1', nonce: 'round-1-completed', elapsed_ms: 20 * 60 * 1000, completed: true },
    { id: 'row-round2', nonce: 'round-2-fresh', elapsed_ms: 2_000, completed: false },
  ]
  const checkRows = [
    { elapsed_ms: 20 * 60 * 1000, content_item_id: 'e1', is_correct: false, check_tier: 'hard' },
    { elapsed_ms: 19.8 * 60 * 1000, content_item_id: 'e2', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.6 * 60 * 1000, content_item_id: 'e3', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.4 * 60 * 1000, content_item_id: 'e4', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.2 * 60 * 1000, content_item_id: 'e5', is_correct: true, check_tier: 'hard' },
    { elapsed_ms: 19.0 * 60 * 1000, content_item_id: 'e6', is_correct: true, check_tier: 'hard' },
    { elapsed_ms: 18.8 * 60 * 1000, content_item_id: 'e7', is_correct: true, check_tier: 'hard' },
  ]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.nonce, 'round-2-fresh', "anchors to round 2's own fresh serve")
  assert.equal(result?.id, 'row-round2', "anchors to round 2's own fresh row, not round 1's completed one")
  assert.equal(result?.elapsedMs, 2_000)
  assert.equal(result?.checksUsed, 0, "round 2 gets a fresh soft budget -- round 1's checks do not carry over")
  assert.equal(
    result?.checkedWrongEntries.size,
    0,
    "round 1's hard-checked-wrong entry (e1) does not bleed into round 2's grading"
  )
})

test('resolveCrosswordServeAnchor + checkTierForOrdinal: the CLIENT-displayed tier matches the SERVER-actual tier across a round boundary', async () => {
  // Composes resolveCrosswordServeAnchor's checksUsed with checkTierForOrdinal
  // exactly the way both board/route.ts (what the client seeds itself from at
  // the start of round 2) and submit/route.ts's `check` handler (what the
  // server actually applies to round 2's first check) do -- if these two
  // callers ever computed a different tier for "round 2's first check", a
  // student could be told a check is free (soft) while the server scores it
  // hard, permanently. Round 1 spent its whole budget (6 checks, softBudget=3
  // so checks 4-6 were hard) ~19-20 minutes ago and genuinely completed;
  // round 2 anchors fresh.
  const servedRows = [
    { id: 'row-round1', nonce: 'round-1-completed', elapsed_ms: 20 * 60 * 1000, completed: true },
    { id: 'row-round2', nonce: 'round-2-fresh', elapsed_ms: 1_000, completed: false },
  ]
  const checkRows = [
    { elapsed_ms: 20 * 60 * 1000, content_item_id: 'e1', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.8 * 60 * 1000, content_item_id: 'e2', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.6 * 60 * 1000, content_item_id: 'e3', is_correct: true, check_tier: 'soft' },
    { elapsed_ms: 19.4 * 60 * 1000, content_item_id: 'e4', is_correct: false, check_tier: 'hard' },
    { elapsed_ms: 19.2 * 60 * 1000, content_item_id: 'e5', is_correct: true, check_tier: 'hard' },
    { elapsed_ms: 19.0 * 60 * 1000, content_item_id: 'e6', is_correct: true, check_tier: 'hard' },
  ]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.checksUsed, 0, "sanity: round 2's budget is fresh")
  const roundTwoFirstCheckOrdinal = (result?.checksUsed ?? 0) + 1
  assert.equal(
    checkTierForOrdinal(roundTwoFirstCheckOrdinal, POINTS),
    'soft',
    "round 2's first check must resolve to SOFT, matching a fresh budget -- not HARD, which is what round 1's leftover ordinal would have produced"
  )
})

test('resolveCrosswordServeAnchor: THE MID-CYCLE RE-GET, end to end -- checksUsed survives an un-completed re-GET within the same cycle', async () => {
  // Unlike the round-boundary case above, the FIRST serve is still
  // un-completed (a page refresh mid-board, not a genuine completion) -- it
  // stays the anchor, so checks spent both before and after the refresh
  // still count, and a prior hard-wrong flag is not cleared.
  const servedRows = [
    { id: 'row-original', nonce: 'original', elapsed_ms: 20 * 60 * 1000, completed: false },
    { id: 'row-refresh', nonce: 'after-refresh', elapsed_ms: 2_000, completed: false },
  ]
  const checkRows = [
    { elapsed_ms: 19 * 60 * 1000, content_item_id: 'e1', is_correct: false, check_tier: 'hard' }, // before the refresh
    { elapsed_ms: 1_000, content_item_id: 'e2', is_correct: true, check_tier: 'soft' }, // after the refresh
  ]
  const sql = fakeSqlSequence([servedRows, checkRows])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.nonce, 'original', 'the un-completed original serve is still the anchor')
  assert.equal(result?.id, 'row-original', 'the anchor ROW is still the original -- the refresh row never took over')
  assert.equal(result?.checksUsed, 2, 'both the pre- and post-refresh checks count -- the cycle never closed')
  assert.ok(result?.checkedWrongEntries.has('e1'), 'the pre-refresh hard-wrong flag survives the refresh')
})

test('resolveCrosswordServeAnchor: THE FIFTH FIX, end to end -- a mid-board refresh followed by completion under the NEW token still retires the ORIGINAL anchor, giving round 2 a fresh budget and no forced-wrong carryover', async () => {
  // Reproduces the exact scenario the FIFTH FIX (app/api/crossword/submit/
  // route.ts) closes: round 1 opens on 'row-original' (nonce 'r1-original'),
  // the student refreshes mid-board (minting 'row-refresh' / 'r1-refresh',
  // still un-completed -- confirmed above, the MID-CYCLE RE-GET case, that
  // this does NOT move the anchor), then completes. Because the route now
  // keys board_complete's question_id to anchor.nonce ('r1-original'), NOT
  // the refreshed token's own nonce, the NEXT resolveCrosswordServeAnchor
  // call for round 2 sees 'r1-original' -- and ONLY 'r1-original' -- as
  // completed. Before the fix, completion was keyed to 'r1-refresh' (the
  // request's own current token), so 'r1-original' would still read
  // completed: false here and get re-selected as round 2's anchor, carrying
  // round 1's exhausted budget and permanent hard-wrong flags forward -- see
  // this file's "FIFTH FIX" header note for the full trace.
  const round2ServedRows = [
    { id: 'row-original', nonce: 'r1-original', elapsed_ms: 15 * 60 * 1000, completed: true }, // retired by the fix
    { id: 'row-round2', nonce: 'r2-fresh', elapsed_ms: 1_000, completed: false },
  ]
  // Round 1's checks (both pre- and post-refresh) were anchored to
  // 'r1-original' throughout (per the MID-CYCLE RE-GET case above) and all
  // happened well before round 2's own fresh serve.
  const round1Checks = [
    { elapsed_ms: 14 * 60 * 1000, content_item_id: 'e1', is_correct: false, check_tier: 'hard' },
    { elapsed_ms: 13 * 60 * 1000, content_item_id: 'e2', is_correct: true, check_tier: 'soft' },
  ]
  const sql = fakeSqlSequence([round2ServedRows, round1Checks])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.nonce, 'r2-fresh', "round 2 anchors to its OWN fresh serve, not the retired round-1 row")
  assert.equal(result?.checksUsed, 0, "round 2 gets a fresh check budget -- round 1's checks do not carry over")
  assert.equal(
    result?.checkedWrongEntries.size,
    0,
    "round 1's hard-checked-wrong entry (e1) does not bleed into round 2's grading"
  )
})

test('resolveCrosswordServeAnchor: THE LEGITIMATE REPLAY -- no history within the TTL grants a normal, unstarved budget', async () => {
  // A genuine restart long after the token TTL: the SQL queries themselves
  // (created_at >= now() - ttlSeconds) would not even return the old rows in
  // production -- simulated here by an empty check_spent result and a single
  // fresh board_served row, exactly what a brand-new serve looks like.
  const servedRows = [{ id: 'row-1', nonce: 'brand-new', elapsed_ms: 1_500, completed: false }]
  const sql = fakeSqlSequence([servedRows, []])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result?.checksUsed, 0, 'a genuine restart is never permanently starved of checks')
  assert.equal(result?.checkedWrongEntries.size, 0)
})

test('resolveCrosswordServeAnchor: no eligible board_served row resolves to null', async () => {
  const sql = fakeSqlSequence([[]])
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result, null)
})

test('resolveCrosswordServeAnchor: a thrown query error resolves to null, never throws', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof resolveCrosswordServeAnchor>[0]
  const result = await resolveCrosswordServeAnchor(sql, 's_1', 'b_1', 1800)
  assert.equal(result, null)
})

// ---------------------------------------------------------------------------
// claimCrosswordCheckSlot -- DB-touching glue (FOURTH FIX, 9 Aug 2026,
// escalated review): replaces the old read-then-compare gate
// (resolveCheckSpentOrdinal, removed) with one atomic UPDATE ... RETURNING
// against the anchor's own board_served row. See this file's "FOURTH FIX"
// header note for the full exploit this closes: a STAGGERED concurrent burst
// (not just perfectly simultaneous requests) used to walk straight past the
// old read-then-compare gate because each request read a slightly higher
// live count than the last and none of them collided.
// ---------------------------------------------------------------------------

function claimSql(anchorRowId: string, ordinal: number) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const [seenId] = values
    assert.equal(seenId, anchorRowId, 'the UPDATE must target the anchor row id it was given')
    return [{ checks_claimed: ordinal }]
  }) as unknown as Parameters<typeof claimCrosswordCheckSlot>[0]
}

test('claimCrosswordCheckSlot: a successful claim returns the row-returned ordinal', async () => {
  const result = await claimCrosswordCheckSlot(claimSql('row-1', 4), 'row-1', 6)
  assert.deepEqual(result, { outcome: 'claimed', ordinal: 4 })
})

test('claimCrosswordCheckSlot: zero rows returned (the `checks_claimed < budget` guard failed to match) is exhausted, not an error', async () => {
  const sql = (async () => []) as unknown as Parameters<typeof claimCrosswordCheckSlot>[0]
  assert.deepEqual(await claimCrosswordCheckSlot(sql, 'row-1', 6), { outcome: 'exhausted' })
})

test('claimCrosswordCheckSlot: a thrown query error is a distinct outcome, never thrown to the caller', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof claimCrosswordCheckSlot>[0]
  assert.deepEqual(await claimCrosswordCheckSlot(sql, 'row-1', 6), { outcome: 'error' })
})

/**
 * Simulates db/021's single `update events set checks_claimed =
 * checks_claimed + 1 where id = <anchorRowId> and checks_claimed < <budget>
 * returning checks_claimed` for ONE anchor row -- an in-memory counter whose
 * "increment and cap-check" happens as one synchronous step, exactly what
 * Postgres's row lock guarantees for the real statement (the entire point of
 * making this ONE statement instead of a read followed by a write: there is
 * no gap in which a second caller's own read-modify-write could interleave).
 * Every call to the returned `sql` fake mutates the shared `state` object
 * directly, so N calls -- however they are scheduled relative to each other
 * -- can never observe or produce the same post-increment value twice, and
 * never push it past `budget`.
 */
function makeAtomicClaimRow() {
  const state = { claimed: 0 }
  const sql = (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    const budget = values[1] as number
    if (state.claimed >= budget) return []
    state.claimed += 1
    return [{ checks_claimed: state.claimed }]
  }) as unknown as Parameters<typeof claimCrosswordCheckSlot>[0]
  return { sql, state }
}

test('claimCrosswordCheckSlot: A STAGGERED CONCURRENT BURST -- each request reads a DIFFERENT live count, none of that helps a request past budget', async () => {
  // The exploit this fix closes specifically: the OLD gate (checksUsedBefore
  // read, then compared, then an insert locked separately) was only ever
  // safe against two requests reading the IDENTICAL pre-increment count --
  // true for perfect simultaneity, false for the normal staggered case where
  // each request in a burst sees a slightly higher count than the last
  // (earlier requests have already committed) and so each computes its own
  // UNCOLLIDED ordinal, defeating any uniqueness index downstream. Here, 10
  // requests are dispatched with staggered microtask delays (0 to 9 ticks
  // apart -- never simultaneous, never identical timing) against a budget of
  // 6 (POINTS.softCheckBudget + POINTS.hardCheckBudget). Because the
  // increment-and-cap-check is ONE atomic step per call, the staggering
  // changes nothing about the outcome: exactly `budget` claims succeed, the
  // rest are cleanly 'exhausted', and the successful ordinals are exactly
  // {1..budget}, no duplicates, no gaps, however the calls interleave.
  const budget = POINTS.softCheckBudget + POINTS.hardCheckBudget
  const burstSize = budget + 4 // more requests than the budget can ever satisfy
  const { sql } = makeAtomicClaimRow()

  const staggeredClaim = async (staggerTicks: number) => {
    for (let i = 0; i < staggerTicks; i++) await Promise.resolve() // stagger WHEN this request's claim is dispatched
    return claimCrosswordCheckSlot(sql, 'anchor-row', budget)
  }
  const results = await Promise.all(Array.from({ length: burstSize }, (_, i) => staggeredClaim(i)))

  const claimedOrdinals = results.filter((r) => r.outcome === 'claimed').map((r) => (r as { ordinal: number }).ordinal)
  const exhaustedCount = results.filter((r) => r.outcome === 'exhausted').length

  assert.equal(claimedOrdinals.length, budget, 'exactly the budgeted number of claims succeed, however staggered the burst')
  assert.equal(exhaustedCount, burstSize - budget, 'every request past the budget is cleanly exhausted, not silently accepted')
  assert.deepEqual([...claimedOrdinals].sort((a, b) => a - b), Array.from({ length: budget }, (_, i) => i + 1), 'the successful ordinals are exactly 1..budget, no duplicates and no gaps')

  // Tier derivation from those SAME claimed ordinals: at most hardCheckBudget
  // (3) of them can ever resolve to 'hard' -- the exact cap the escalated
  // review's exploit blew straight through under the old read-then-compare
  // gate (every request in a burst could independently compute `tier =
  // 'hard'` off its own stale snapshot).
  const hardTierCount = claimedOrdinals.filter((o) => checkTierForOrdinal(o, POINTS) === 'hard').length
  assert.equal(hardTierCount, POINTS.hardCheckBudget, 'at most the budgeted number of HARD (letter-bearing) responses, even under a staggered burst')
})

test('claimCrosswordCheckSlot: a genuine new round (a different anchor row) is unaffected by another anchor being fully claimed', async () => {
  // Round 1's anchor row is fully spent; round 2 anchors to a genuinely
  // different row (per resolveServeAnchor's own round-boundary behaviour) and
  // must start its own claim sequence at 1, unaffected -- the same
  // "no lockout at a genuine round boundary" property the budget gate itself
  // already guarantees (package A1's 8-board lockout is the standing
  // cautionary example against reintroducing this class of bug).
  const round1 = makeAtomicClaimRow()
  for (let i = 0; i < 6; i++) await claimCrosswordCheckSlot(round1.sql, 'row-1', 6)
  assert.deepEqual(await claimCrosswordCheckSlot(round1.sql, 'row-1', 6), { outcome: 'exhausted' }, 'sanity: round 1 is fully spent')

  const round2 = makeAtomicClaimRow()
  assert.deepEqual(
    await claimCrosswordCheckSlot(round2.sql, 'row-2', 6),
    { outcome: 'claimed', ordinal: 1 },
    "round 2's own anchor row starts a fresh claim sequence, unaffected by round 1's history"
  )
})

test('claimCrosswordCheckSlot: NO LOCKOUT ACROSS SEVERAL ROUNDS -- five consecutive rounds each fully spend and each still get their own full budget', async () => {
  // package A1's 8-board lockout is the standing cautionary example: a
  // student must never be permanently starved of checks just for having
  // played several rounds already. Each round here gets its own anchor row
  // (a genuine round boundary, same as production once the FIFTH FIX retires
  // the previous round's anchor) and spends its ENTIRE budget -- every round
  // must still succeed exactly `budget` times, never fewer.
  const budget = POINTS.softCheckBudget + POINTS.hardCheckBudget
  for (let round = 1; round <= 5; round++) {
    const { sql } = makeAtomicClaimRow()
    const outcomes: Array<Awaited<ReturnType<typeof claimCrosswordCheckSlot>>> = []
    for (let i = 0; i < budget; i++) outcomes.push(await claimCrosswordCheckSlot(sql, `row-round-${round}`, budget))
    assert.ok(
      outcomes.every((o) => o.outcome === 'claimed'),
      `round ${round}: every one of its own budget's worth of claims must succeed`
    )
    assert.deepEqual(
      await claimCrosswordCheckSlot(sql, `row-round-${round}`, budget),
      { outcome: 'exhausted' },
      `round ${round}: the (budget + 1)th claim against ITS OWN row is correctly exhausted`
    )
  }
})

// ---------------------------------------------------------------------------
// THE EXPLOIT, closed, end to end: composes claimCrosswordCheckSlot's ordinal
// with checkTierForOrdinal's tier and checkEntryCells' letter reveal exactly
// the way app/api/crossword/submit/route.ts's `check` handler does, verifying
// the fail-closed rule (HIGH 1 fix, per-letter-check diff) still holds now
// that the claim itself is atomic: letters are computed only for a claim that
// both succeeded AND resolved to the HARD tier.
// ---------------------------------------------------------------------------

const RACE_ENTRY: CrosswordEntry = { contentItemId: 'e-1', answer: 'CAT', x: 0, y: 0, direction: 'H' }
const RACE_WRONG_FILL = new Map([
  ['0,0', 'C'],
  ['1,0', 'O'],
  ['2,0', 'W'],
])

test('THE EXPLOIT, closed: a burst racing past the soft budget yields AT MOST hardCheckBudget letter-bearing responses, never more', async () => {
  const budget = POINTS.softCheckBudget + POINTS.hardCheckBudget
  const { sql } = makeAtomicClaimRow()
  // Drive the shared row to the soft/hard boundary first (simulating 3 soft
  // checks already spent), then fire a burst of concurrent HARD-tier
  // attempts -- matching the exact attack shape from the escalated review.
  for (let i = 0; i < POINTS.softCheckBudget; i++) await claimCrosswordCheckSlot(sql, 'anchor-row', budget)

  const burst = await Promise.all(
    Array.from({ length: POINTS.hardCheckBudget + 5 }, () => claimCrosswordCheckSlot(sql, 'anchor-row', budget))
  )

  const revealed = burst
    .filter((r) => r.outcome === 'claimed')
    .map((r) => (r as { ordinal: number }).ordinal)
    .map((ordinal) => ({ ordinal, tier: checkTierForOrdinal(ordinal, POINTS) }))
    .filter((r) => r.tier === 'hard')
    .map(() => checkEntryCells(RACE_ENTRY, RACE_WRONG_FILL, true))

  assert.equal(revealed.length, POINTS.hardCheckBudget, 'exactly hardCheckBudget claims resolve to HARD -- never uncapped by burst size')
  for (const cells of revealed) {
    assert.ok(cells.some((c) => 'correctLetter' in c), 'each genuinely-claimed HARD check does reveal letters, as designed')
  }
})

test('THE EXPLOIT, closed, SOFT tier: a concurrent burst racing during the soft tier still never leaks a letter', async () => {
  const budget = POINTS.softCheckBudget + POINTS.hardCheckBudget
  const { sql } = makeAtomicClaimRow()
  // Exactly softCheckBudget concurrent claims against a fresh anchor row --
  // every one of them must land in the soft tier, none in hard.
  const burst = await Promise.all(
    Array.from({ length: POINTS.softCheckBudget }, () => claimCrosswordCheckSlot(sql, 'anchor-row', budget))
  )
  const claimed = burst.filter((r) => r.outcome === 'claimed') as Array<{ outcome: 'claimed'; ordinal: number }>
  assert.equal(claimed.length, POINTS.softCheckBudget)
  for (const { ordinal } of claimed) {
    const tier = checkTierForOrdinal(ordinal, POINTS)
    assert.equal(tier, 'soft', 'the first softCheckBudget claims all resolve to soft')
    const cells = checkEntryCells(RACE_ENTRY, RACE_WRONG_FILL, false) // revealLetters=false, matching the soft tier just confirmed above
    assert.equal(cells.filter((c) => 'correctLetter' in c).length, 0, 'a soft check never carries a correctLetter, even under contention')
  }
})
