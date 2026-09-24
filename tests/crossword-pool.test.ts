// scripts/lib/crossword-pool.mjs -- docs/architecture/pooled-crossword-boards.md work package 4
// ("Board composition module (§2.2 option b), pure and unit-tested, no DB"). Spec status as of these
// tests: PROPOSED, not approved -- this locks in the composition ALGORITHM in isolation, no DB, no
// migration, no compute-function wiring.
//
// The live pool shape (§7 of the spec, measured 18 Aug 2026): BigData 17, Blockchain 14, Cloud 8,
// case 7 = 46 usable terms across exactly 4 sources -> 2 full boards, missing a 3rd by 2 terms
// (48 unique needed, 46 available). These tests use that exact shape as the primary fixture so the
// numbers in the spec and the numbers in the test suite are the same numbers.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  partitionIntoBoards,
  BOARD_SIZE,
  MAX_SOURCE_SHARE,
  MAX_REPEAT_SHARE,
  MAX_PER_SOURCE,
  MAX_REPEATS_PER_BOARD,
  MIN_DISTINCT_SOURCES,
  shouldRetainLiveBoards,
  RETENTION_FLOOR,
  classifyLiveBoards,
  selectedDeckSourceCap,
} from '../scripts/lib/crossword-pool.mjs'

type Candidate = { contentItemId: string; term: string; sourceId: string }

function makePool(counts: Record<string, number>): Candidate[] {
  const candidates: Candidate[] = []
  for (const [sourceId, n] of Object.entries(counts)) {
    for (let i = 0; i < n; i++) {
      candidates.push({ contentItemId: `${sourceId}-${i}`, term: `${sourceId} Term ${i}`, sourceId })
    }
  }
  return candidates
}

// The live pool, exactly as measured in the spec's §7 table.
const LIVE_POOL_COUNTS = { BigData: 17, Blockchain: 14, Cloud: 8, Case: 7 }

/** Asserts every board in `boards` obeys the structural invariants, independent of which fixture or
 *  seed produced them: exactly BOARD_SIZE entries, no source over MAX_PER_SOURCE, at least
 *  MIN_DISTINCT_SOURCES distinct sources, and no more than MAX_REPEATS_PER_BOARD entries that also
 *  appear on some OTHER board (global occurrence count, not a pairwise sum). */
function assertValidBoards(boards: Candidate[][]) {
  const usage = new Map<string, number>()
  for (const b of boards) for (const c of b) usage.set(c.contentItemId, (usage.get(c.contentItemId) ?? 0) + 1)

  for (const [i, b] of boards.entries()) {
    assert.equal(b.length, BOARD_SIZE, `board ${i} has ${b.length} entries, expected ${BOARD_SIZE}`)

    const bySource = new Map<string, number>()
    for (const c of b) bySource.set(c.sourceId, (bySource.get(c.sourceId) ?? 0) + 1)
    for (const [sourceId, n] of bySource) {
      assert.ok(n <= MAX_PER_SOURCE, `board ${i} takes ${n} from source "${sourceId}", cap is ${MAX_PER_SOURCE}`)
    }
    assert.ok(bySource.size >= MIN_DISTINCT_SOURCES, `board ${i} draws from only ${bySource.size} source(s)`)

    const repeats = b.filter((c) => (usage.get(c.contentItemId) ?? 0) >= 2).length
    assert.ok(repeats <= MAX_REPEATS_PER_BOARD, `board ${i} shares ${repeats} entries with another board, cap is ${MAX_REPEATS_PER_BOARD}`)
  }
}

test('derived constants match the spec\'s §7.1 arithmetic', () => {
  assert.equal(BOARD_SIZE, 20)
  assert.equal(MAX_SOURCE_SHARE, 0.30)
  assert.equal(MAX_REPEAT_SHARE, 0.20)
  assert.equal(MAX_PER_SOURCE, 6)
  assert.equal(MAX_REPEATS_PER_BOARD, 4)
  assert.equal(MIN_DISTINCT_SOURCES, 4)
})

test('selected-deck source caps follow the immutable-manifest policy', () => {
  assert.equal(selectedDeckSourceCap(1), null)
  assert.equal(selectedDeckSourceCap(2), 10)
  assert.equal(selectedDeckSourceCap(3), 7)
  assert.equal(selectedDeckSourceCap(4), 6)
  assert.equal(selectedDeckSourceCap(9), 6)
})

test('selected-deck composition refuses a one-deck manifest before candidates can loosen the cap', () => {
  const { boards, refusals } = partitionIntoBoards(
    makePool({ BigData: 50 }), { seed: 42, selectedSourceCount: 1 }
  )
  assert.deepEqual(boards, [])
  assert.equal(refusals[0].reason, 'insufficient-selected-sources')
})

test('two selected decks can fill a board but neither contributes more than ten entries', () => {
  const { boards } = partitionIntoBoards(
    makePool({ BigData: 30, Blockchain: 30 }), { seed: 42, selectedSourceCount: 2 }
  )
  assert.ok(boards.length > 0)
  for (const board of boards as Candidate[][]) {
    const counts = new Map<string, number>()
    for (const item of board) counts.set(item.sourceId, (counts.get(item.sourceId) ?? 0) + 1)
    assert.equal(counts.size, 2)
    assert.ok(Math.max(...counts.values()) <= 10)
  }
})

test('three selected decks use the seven-entry cap and require all three sources', () => {
  const { boards } = partitionIntoBoards(
    makePool({ BigData: 30, Blockchain: 30, Cloud: 30 }), { seed: 42, selectedSourceCount: 3 }
  )
  assert.ok(boards.length > 0)
  for (const board of boards as Candidate[][]) {
    const counts = new Map<string, number>()
    for (const item of board) counts.set(item.sourceId, (counts.get(item.sourceId) ?? 0) + 1)
    assert.equal(counts.size, 3)
    assert.ok(Math.max(...counts.values()) <= 7)
  }
})

test('four or more selected decks use the six-entry cap', () => {
  const { boards } = partitionIntoBoards(
    makePool({ BigData: 30, Blockchain: 30, Cloud: 30, Case: 30, Thoughtworks: 30 }),
    { seed: 42, selectedSourceCount: 5 }
  )
  assert.ok(boards.length > 0)
  for (const board of boards as Candidate[][]) {
    const counts = new Map<string, number>()
    for (const item of board) counts.set(item.sourceId, (counts.get(item.sourceId) ?? 0) + 1)
    assert.ok(Math.max(...counts.values()) <= 6)
    assert.ok(counts.size >= 4)
  }
})

test('the live pool shape (46 terms, 4 sources) produces exactly 2 boards', () => {
  const { boards, refusals } = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  assert.equal(boards.length, 2)
  assertValidBoards(boards)
  // A refusal still fires explaining why a 3rd board wasn't attempted -- refusals is not empty just
  // because some boards were produced.
  assert.equal(refusals.length, 1)
})

test('a 3rd board is infeasible from the live pool (needs 48 unique terms, has 46) -- named refusal', () => {
  const { boards, refusals } = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  assert.equal(boards.length, 2)
  assert.equal(refusals.length, 1)
  assert.equal(refusals[0].reason, 'insufficient-unique-terms')
  assert.equal(refusals[0].boardIndex, 2)
  assert.match(refusals[0].message, /unused term/)
})

test('only 3 distinct sources refuses with insufficient-distinct-sources, regardless of term count', () => {
  const { boards, refusals } = partitionIntoBoards(
    makePool({ BigData: 100, Blockchain: 100, Cloud: 100 }),
    { seed: 42 }
  )
  assert.deepEqual(boards, [])
  assert.equal(refusals.length, 1)
  assert.equal(refusals[0].reason, 'insufficient-distinct-sources')
})

test('no board exceeds MAX_PER_SOURCE (6) entries from any one source', () => {
  const { boards } = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  assert.ok(boards.length > 0)
  for (const board of boards) {
    const bySource = new Map<string, number>()
    for (const c of board) bySource.set(c.sourceId, (bySource.get(c.sourceId) ?? 0) + 1)
    for (const [, n] of bySource) assert.ok(n <= MAX_PER_SOURCE)
  }
})

test('no board shares more than MAX_REPEATS_PER_BOARD (4) entries with any other board', () => {
  const { boards } = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  assertValidBoards(boards)
  // The live pool is tight enough (2 boards from 46 terms, 40 needed) that board 2 genuinely has to
  // reuse some of board 1's terms -- assert that actually happens, so this test isn't vacuous.
  const usage = new Map<string, number>()
  for (const b of boards) for (const c of b) usage.set(c.contentItemId, (usage.get(c.contentItemId) ?? 0) + 1)
  const reusedCount = [...usage.values()].filter((n) => n >= 2).length
  assert.ok(reusedCount > 0, 'expected the tight live pool to force at least one term reuse across boards')
})

test('determinism: same seed produces identical boards; a different seed still produces valid boards', () => {
  const runA = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  const runB = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 42 })
  assert.deepEqual(runA.boards, runB.boards)
  assert.deepEqual(runA.refusals, runB.refusals)

  const runC = partitionIntoBoards(makePool(LIVE_POOL_COUNTS), { seed: 1337 })
  assertValidBoards(runC.boards)
  assert.ok(runC.boards.length > 0)
})

test('a larger, evenly-spread pool (course-end scale) yields multiple boards without exceeding caps', () => {
  // ~9 boards at 20-session scale, per the spec's own projection (§7). Deliberately uneven across
  // sources (mirrors real decks never being exactly equal) to exercise the round-robin fairness path.
  const { boards, refusals } = partitionIntoBoards(
    makePool({ BigData: 60, Blockchain: 45, Cloud: 30, Case: 25, Thoughtworks: 20 }),
    { seed: 7 }
  )
  assertValidBoards(boards)
  assert.ok(boards.length >= 5)
  assert.ok(refusals.length <= 1)
})

test('an empty pool refuses cleanly rather than throwing', () => {
  assert.doesNotThrow(() => partitionIntoBoards([], { seed: 42 }))
  const { boards, refusals } = partitionIntoBoards([], { seed: 42 })
  assert.deepEqual(boards, [])
  assert.equal(refusals.length, 1)
  assert.equal(refusals[0].reason, 'insufficient-distinct-sources')
})

test('a single-source pool refuses cleanly rather than throwing', () => {
  assert.doesNotThrow(() => partitionIntoBoards(makePool({ BigData: 200 }), { seed: 42 }))
  const { boards, refusals } = partitionIntoBoards(makePool({ BigData: 200 }), { seed: 42 })
  assert.deepEqual(boards, [])
  assert.equal(refusals.length, 1)
  assert.equal(refusals[0].reason, 'insufficient-distinct-sources')
})

// shouldRetainLiveBoards / RETENTION_FLOOR -- docs/architecture/pooled-crossword-boards.md work
// package 5's downgrade-guard fix (FIX 1). Pure, DB-free, so exercised directly here rather than only
// indirectly through content-processor.ts's buildCrosswordStage.

test('shouldRetainLiveBoards: nothing live yet -> never retains, regardless of incoming total', () => {
  assert.equal(shouldRetainLiveBoards(0, 0), false)
  assert.equal(shouldRetainLiveBoards(19, 0), false)
})

test('shouldRetainLiveBoards: incoming total materially below the floor -> retain', () => {
  // Spec's own example: two live 20-entry boards (40 total) drop to 7/6/6 = 19 kept under a Gemini
  // 429 burst. 19 is well under 80% of 40 (32), so the live boards must be kept.
  assert.equal(shouldRetainLiveBoards(19, 40), true)
})

test('shouldRetainLiveBoards: incoming total at or above the floor -> do not retain', () => {
  assert.equal(shouldRetainLiveBoards(32, 40), false) // exactly RETENTION_FLOOR * liveTotal
  assert.equal(shouldRetainLiveBoards(40, 40), false) // unchanged
  assert.equal(shouldRetainLiveBoards(60, 40), false) // 2 boards legitimately growing to 3
})

test('shouldRetainLiveBoards: board-count-agnostic -- 2 live boards growing to 3 is not a downgrade', () => {
  // 2 live boards x 20 entries = 40 live total. 3 new boards averaging 18 kept entries each = 54,
  // comfortably above the floor even though the board COUNT changed.
  assert.equal(shouldRetainLiveBoards(54, 40), false)
})

test('shouldRetainLiveBoards: a custom floor overrides RETENTION_FLOOR', () => {
  assert.equal(shouldRetainLiveBoards(20, 40, 0.5), false) // exactly at a 50% floor
  assert.equal(shouldRetainLiveBoards(19, 40, 0.5), true)
})

test('RETENTION_FLOOR is the documented 80%', () => {
  assert.equal(RETENTION_FLOOR, 0.8)
})

// --- FIX A / FIX B (docs/architecture/pooled-crossword-boards.md §6.1), added 20 Aug 2026 after
// live operation exposed both. Written from the CORRECTED numbers: the pool that these tests call
// "live now" is the post-Session-7-backfill one (54 across 5), not the 46-across-4 shape the
// fixtures above use.

const deckPool = (decks: Record<string, number>): Candidate[] => {
  const out: Candidate[] = []
  let n = 0
  for (const [sourceId, count] of Object.entries(decks)) {
    for (let i = 0; i < count; i++) out.push({ contentItemId: `i${n++}`, term: `t${n}`, sourceId })
  }
  return out
}

/** Symmetric shared count: entries on this board that ALSO appear on any other board. This is the
 *  rule as stated ("pick an entry at random, <=20% chance it is shared"), and deliberately NOT
 *  "entries this board borrowed" -- a board's own fresh term, later borrowed by another board,
 *  becomes shared from this board's side too. Counting only borrowings let a heavy donor finish
 *  with 6 shared entries against a cap of 4. */
const sharedCount = (boards: Candidate[][], i: number): number => {
  const others = new Set(boards.filter((_: Candidate[], j: number) => j !== i).flat().map((c: Candidate) => c.contentItemId))
  return boards[i].filter((c: Candidate) => others.has(c.contentItemId)).length
}

const assertAllConstraints = (boards: Candidate[][]): void => {
  boards.forEach((b: Candidate[], i: number) => {
    assert.equal(b.length, BOARD_SIZE, `board ${i} must hold exactly ${BOARD_SIZE} terms`)
    assert.equal(new Set(b.map((c) => c.contentItemId)).size, b.length, `board ${i} repeats a term within itself`)
    const bySource = new Map<string, number>()
    for (const c of b) bySource.set(c.sourceId, (bySource.get(c.sourceId) ?? 0) + 1)
    assert.ok(Math.max(...bySource.values()) <= MAX_PER_SOURCE,
      `board ${i} draws more than ${MAX_PER_SOURCE} from one deck`)
    assert.ok(bySource.size >= MIN_DISTINCT_SOURCES,
      `board ${i} spans fewer than ${MIN_DISTINCT_SOURCES} decks`)
    assert.ok(sharedCount(boards, i) <= MAX_REPEATS_PER_BOARD,
      `board ${i} shares ${sharedCount(boards, i)} terms with other boards, cap ${MAX_REPEATS_PER_BOARD}`)
  })
}

test('FIX A: 54 terms across 5 decks yields 3 boards, not 2', () => {
  // The defect: fresh-first drawing filled boards 0 and 1 with 20 fresh each (40 of 54), leaving 14
  // -- one short of the 16 a third board needs -- so a feasible 3-board split was reported
  // infeasible and 14 usable terms went unused. 3 boards need only 48 unique (16 each, the other 4
  // may be repeats), which 54 comfortably covers.
  const { boards } = partitionIntoBoards(
    deckPool({ BigData: 17, Blockchain: 14, Thoughtworks: 8, Cloud: 8, Case: 7 }), { seed: 42 })
  assert.equal(boards.length, 3)
  assertAllConstraints(boards)
})

test('FIX A: the pre-backfill 46-across-4 pool still yields exactly 2', () => {
  // Guards against "maximise boards" turning into "manufacture boards": 46 unique cannot support 3
  // (48 needed), and the fix must not start over-spending the repeat budget to fake one.
  const { boards, refusals } = partitionIntoBoards(
    deckPool({ BigData: 17, Blockchain: 14, Cloud: 8, Case: 7 }), { seed: 42 })
  assert.equal(boards.length, 2)
  assert.equal(refusals[0].reason, 'insufficient-unique-terms')
  assertAllConstraints(boards)
})

test('FIX A: the repeat cap is symmetric, and holds at course-end scale', () => {
  // 180 across 20 decks. The asymmetric count passed here while boards genuinely carried 5 and 6
  // shared entries, so this asserts the symmetric rule directly.
  const { boards } = partitionIntoBoards(
    deckPool(Object.fromEntries([...Array(20)].map((_, i) => [`d${i}`, 9]))), { seed: 42 })
  assert.ok(boards.length >= 9, `expected at least 9 boards from 180 terms, got ${boards.length}`)
  assertAllConstraints(boards)
})

test('FIX B: preplaced boards make their terms count as already-used', () => {
  const pool = deckPool({ BigData: 17, Blockchain: 14, Thoughtworks: 8, Cloud: 8, Case: 7 })
  const { boards: first } = partitionIntoBoards(pool, { seed: 42 })
  // Re-run with board 0 retained. It must not be returned again, and the newly composed boards must
  // respect the repeat cap against it -- otherwise the <=20% rule would hold only within a run.
  const { boards: rest } = partitionIntoBoards(pool, { seed: 42, preplacedBoards: [first[0]] })
  const retainedIds = new Set(first[0].map((c: Candidate) => c.contentItemId))
  for (const b of rest as Candidate[][]) {
    const borrowed = b.filter((c: Candidate) => retainedIds.has(c.contentItemId)).length
    assert.ok(borrowed <= MAX_REPEATS_PER_BOARD,
      `a new board borrowed ${borrowed} terms from the retained board, cap ${MAX_REPEATS_PER_BOARD}`)
  }
  assertAllConstraints([first[0], ...rest])
})

test('FIX B: classifyLiveBoards retains only boards whose every entry survives', () => {
  const live = [
    { id: 'keep', item_ids: ['a', 'b'], entry_count: 2 },
    { id: 'drop', item_ids: ['a', 'gone'], entry_count: 2 },
  ]
  const { retained, invalid } = classifyLiveBoards(live, new Set(['a', 'b']))
  assert.deepEqual(retained.map((b: { id: string }) => b.id), ['keep'])
  assert.deepEqual(invalid.map((b: { id: string }) => b.id), ['drop'])
})

test('FIX B: classifyLiveBoards accepts an array of ids as well as a Set', () => {
  const { retained } = classifyLiveBoards([{ id: 'x', item_ids: ['a'], entry_count: 1 }], ['a'])
  assert.deepEqual(retained.map((b: { id: string }) => b.id), ['x'])
})
