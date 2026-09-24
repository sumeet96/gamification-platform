// Pure board-composition module for POOLED (interleaved) crossword boards --
// docs/architecture/pooled-crossword-boards.md, work package 4 ("Board composition module (§2.2
// option b), pure and unit-tested, no DB"). Spec status as of 18 Aug 2026: PROPOSED, not approved --
// this module implements §2.2 option (b) and the constants settled in §7, but nothing downstream
// (db/029, the compute-function change) is built yet. NO fs, NO process.argv, NO neon, NO
// process.exit, NO console (an optional `log` callback stands in, same convention as
// crossword-author.mjs and connections-propose.mjs). MUST NOT call loadEnv() -- that rule applies to
// every module under scripts/lib/, not just the CLI-adjacent ones.
//
// WHAT THIS DOES: takes a flat pool of candidate terms drawn from MULTIPLE sources/decks and splits
// it into BOARD_SIZE-term boards, enforcing the two caps §7 settled: no single source may supply more
// than MAX_SOURCE_SHARE of a board, and no more than MAX_REPEAT_SHARE of a board's entries may recur
// on another board (interpreted PER-BOARD, not as a global budget -- see the constant's own comment).
//
// ASSUMPTION, not re-checked here (spec requirement 5): `candidates` is already filtered to approved,
// live, page-bearing term_definition rows -- the same "author pooled boards from approved items only"
// gate §2.4 of the spec settled. This module has no DB access and cannot re-verify that; a caller
// that passes an unapproved or retired row will get it placed on a board same as any other candidate.
//
// REFUSE, NEVER THROW (spec §1's "Refuse cleanly" rule, restated in §7.1): the early-course pool
// state -- 2-3 decks, well under the 4-distinct-source floor derived below -- is the FIRST state this
// module will see in production, not an edge case. Every refusal is a first-class return value with a
// machine-readable `reason` and a human-readable `message`, because the bug that motivated the whole
// spec (§1) was a failure that surfaced as an unhelpful count instead of a named cause.
//
// FIX A / FIX B (spec §6.1, found in live operation 18 Aug 2026): `partitionIntoBoards` now plans the
// feasible board count up front instead of discovering it by greedily filling one board at a time (FIX
// A -- see the function's own doc comment), and accepts a `preplacedBoards` option so a caller doing
// incremental rebuilds can seed already-live, RETAINED boards' terms as already-used before composing
// only the additional boards a growing pool now supports (FIX B). `classifyLiveBoards`, alongside
// `shouldRetainLiveBoards`, is the pure retain/invalid classification FIX B's caller
// (neon-functions/content-processor.ts) needs and is unit-tested directly here.

export const BOARD_SIZE = 20
export const MAX_SOURCE_SHARE = 0.30
export const MAX_REPEAT_SHARE = 0.20

// Derived caps -- named per the spec's own instruction ("every ratio below a named constant, not a
// magic number"), computed once here rather than re-derived (and possibly re-rounded differently) at
// each call site. See docs/architecture/pooled-crossword-boards.md §7.1 for the arithmetic.
export const MAX_PER_SOURCE = Math.floor(BOARD_SIZE * MAX_SOURCE_SHARE) // 6
export const MAX_REPEATS_PER_BOARD = Math.floor(BOARD_SIZE * MAX_REPEAT_SHARE) // 4
export const MIN_DISTINCT_SOURCES = Math.ceil(BOARD_SIZE / MAX_PER_SOURCE) // 4

// "Each board needs >=16 terms unique to it" (spec §7.1). Used as a necessary-supply precheck before
// attempting to construct each board -- cheap, and lets the refusal name the right cause (thin pool)
// before a real construction attempt would fail for the same reason anyway.
export const MIN_UNIQUE_PER_BOARD = BOARD_SIZE - MAX_REPEATS_PER_BOARD // 16

/**
 * The selected-deck release policy deliberately has a different source cap from
 * the historical course-wide pool.  The cap is based on the immutable manifest
 * size, rather than on however many sources happened to yield a candidate term:
 * a weak selected deck must not silently loosen the concentration rule.
 *
 * `undefined` preserves the legacy pooled-board policy for existing callers.
 * A release caller must pass its manifest count and must select at least two
 * decks before any crossword composition can start.
 */
export function selectedDeckSourceCap(selectedSourceCount) {
  if (!Number.isInteger(selectedSourceCount) || selectedSourceCount < 2) return null
  if (selectedSourceCount === 2) return 10
  if (selectedSourceCount === 3) return 7
  return 6
}

function constraintsFor(selectedSourceCount) {
  if (selectedSourceCount === undefined) {
    return { maxPerSource: MAX_PER_SOURCE, minDistinctSources: MIN_DISTINCT_SOURCES, selected: false }
  }
  const maxPerSource = selectedDeckSourceCap(selectedSourceCount)
  if (maxPerSource == null) return null
  return {
    maxPerSource,
    // This is derived from the final-board cap. It gives 2/3/4 sources for
    // manifests of 2/3/4+ decks respectively, and remains true after clue
    // loss because entries are only removed from an already capped board.
    minDistinctSources: Math.ceil(BOARD_SIZE / maxPerSource),
    selected: true,
  }
}

/** Small seeded LCG -- same shape as scripts/lib/crossword-plan.mjs's seededRng, duplicated rather
 *  than imported so this module carries no dependency on the crossword placer, per the spec's
 *  "implement inline, do not add a dependency" instruction. Returns a function producing floats in
 *  [0, 1); deterministic for a given `seed`. */
function seededRng(seed) {
  let s = seed
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff
    return s / 0x7fffffff
  }
}

/** Fisher-Yates, seeded -- same shape as crossword-plan.mjs's shuffle. */
function shuffle(arr, rng) {
  const a = arr.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

/**
 * Attempts to build exactly `n` new boards on top of `baseAllBoards` (preplaced/retained boards plus
 * any new boards built by an earlier, successful call in the same outer loop -- see
 * `partitionIntoBoards`). Pure function of its inputs: clones the usage state it is given rather than
 * mutating it, so a failed attempt at one `n` never leaks into a retry at a smaller `n`.
 *
 * Construction deals FRESH (never-yet-used, including by a preplaced board) terms round-robin across
 * BOARDS FIRST, then sources within each board's turn, each (board, source) pair capped at
 * MAX_PER_SOURCE -- this is FIX A (docs/architecture/pooled-crossword-boards.md §6.1(a)): dealing
 * across all `n` boards at once, instead of filling board 0 to completion before starting board 1,
 * reserves each board's share of the fresh supply as the pool is consumed, so an earlier board cannot
 * exhaust terms a later, not-yet-started board still needs. Only once fresh terms run short for a
 * board does a second pass dip into terms already used elsewhere, bounded by BOTH this board's own
 * MAX_REPEATS_PER_BOARD budget and the reused term's origin board's (checked live, via
 * `repeatCountOf`, on every pick).
 *
 * @returns {{ok:boolean, boards?:object[][], usageCount?:Map<string,number>}}
 */
function allocateBoards(n, baseOffset, candidates, sourceIds, bySourceShuffled, baseUsageCount, baseOriginBoardIndex, baseAllBoards, constraints) {
  const { maxPerSource, minDistinctSources } = constraints
  const usageCount = new Map(baseUsageCount)
  const originBoardIndex = new Map(baseOriginBoardIndex)
  const allBoards = baseAllBoards.slice()

  const newBoards = Array.from({ length: n }, () => [])
  const addedPerBoard = Array.from({ length: n }, () => new Set())
  const perSourceCountPerBoard = Array.from({ length: n }, () => new Map())
  const repeatsInBoard = new Array(n).fill(0)
  const globalIndex = (localIdx) => baseOffset + localIdx

  function place(b, c) {
    newBoards[b].push(c)
    addedPerBoard[b].add(c.contentItemId)
    const m = perSourceCountPerBoard[b]
    m.set(c.sourceId, (m.get(c.sourceId) ?? 0) + 1)
    const prevUsage = usageCount.get(c.contentItemId)
    usageCount.set(c.contentItemId, prevUsage + 1)
    if (prevUsage === 0) originBoardIndex.set(c.contentItemId, globalIndex(b))
    else repeatsInBoard[b]++
  }

  // Register the new boards' (still-empty) arrays in allBoards by reference NOW, before pass 1 runs,
  // so pass 2's origin lookups see live mutations for a term whose origin is another board this same
  // call is building -- the same trick the single-board version relied on (`boards` was appended to
  // as construction proceeded).
  for (let b = 0; b < n; b++) allBoards.push(newBoards[b])

  // FRESH QUOTA -- the fix for the starvation that made a feasible 3-board split look infeasible
  // (found in live operation 18 Aug 2026, docs/architecture/pooled-crossword-boards.md §6.1(a)).
  //
  // Pass 1 used to let each board take fresh terms until it was FULL. With 54 fresh terms and n=3,
  // boards 0 and 1 filled completely (20 + 20 = 40 fresh) and board 2 was left the remaining 14 --
  // needing 6 repeats to reach 20, against a cap of MAX_REPEATS_PER_BOARD = 4. The whole n=3 attempt
  // then failed and the caller fell back to 2 boards, silently wasting 14 usable terms. The shortfall
  // was never a shortage: 60 placements against 54 fresh needs only 6 repeats TOTAL, and 3 boards can
  // absorb 12.
  //
  // So deal fresh terms evenly instead of first-come-first-served: each board gets floor(fresh/n),
  // with the remainder spread one-each over the first boards. 54/3 -> 18/18/18, leaving every board
  // needing just 2 repeats. When fresh supply exceeds what the boards can hold the quota is simply
  // capped at BOARD_SIZE and nothing changes (46 fresh across n=2 -> 20/20, zero repeats, exactly as
  // before). The quota is always >= MIN_UNIQUE_PER_BOARD, because the caller derived n as
  // floor(freshSupply / MIN_UNIQUE_PER_BOARD) -- so this can never push a board below its own
  // unique-terms floor.
  const availableFresh = candidates.filter((c) => usageCount.get(c.contentItemId) === 0).length
  const freshPlaced = new Array(n).fill(0)
  const freshQuota = Array.from({ length: n }, (_, b) =>
    Math.min(BOARD_SIZE, Math.floor(availableFresh / n) + (b < availableFresh % n ? 1 : 0))
  )

  let progress = true
  while (progress) {
    progress = false
    for (let b = 0; b < n; b++) {
      if (newBoards[b].length >= BOARD_SIZE) continue
      if (freshPlaced[b] >= freshQuota[b]) continue
      for (const sid of sourceIds) {
        if (newBoards[b].length >= BOARD_SIZE) break
        if (freshPlaced[b] >= freshQuota[b]) break
        if ((perSourceCountPerBoard[b].get(sid) ?? 0) >= maxPerSource) continue
        const pick = bySourceShuffled.get(sid).find(
          (c) => !addedPerBoard[b].has(c.contentItemId) && usageCount.get(c.contentItemId) === 0
        )
        if (!pick) continue
        place(b, pick)
        freshPlaced[b]++
        progress = true
      }
    }
  }

  // Any fresh terms the quota left on the table (a board hit its per-source cap, or ran out of
  // sources it could still draw from) are better spent than wasted -- a second unrestricted fresh
  // sweep, run only after every board has had its fair share.
  progress = true
  while (progress) {
    progress = false
    for (let b = 0; b < n; b++) {
      if (newBoards[b].length >= BOARD_SIZE) continue
      for (const sid of sourceIds) {
        if (newBoards[b].length >= BOARD_SIZE) break
        if ((perSourceCountPerBoard[b].get(sid) ?? 0) >= maxPerSource) continue
        const pick = bySourceShuffled.get(sid).find(
          (c) => !addedPerBoard[b].has(c.contentItemId) && usageCount.get(c.contentItemId) === 0
        )
        if (!pick) continue
        place(b, pick)
        freshPlaced[b]++
        progress = true
      }
    }
  }

  const repeatCountOf = (boardEntries) => boardEntries.filter((e) => usageCount.get(e.contentItemId) >= 2).length

  progress = true
  while (progress) {
    progress = false
    for (let b = 0; b < n; b++) {
      if (newBoards[b].length >= BOARD_SIZE) continue
      for (const sid of sourceIds) {
        if (newBoards[b].length >= BOARD_SIZE) break
        if ((perSourceCountPerBoard[b].get(sid) ?? 0) >= maxPerSource) continue
        // SYMMETRIC repeat count, not `repeatsInBoard[b]`. The rule is "at most 20% of a board's
        // entries also appear on another board" -- pick an entry at random, <=0.2 chance it is
        // shared. `repeatsInBoard[b]` only counts terms THIS board borrowed; it misses the mirror
        // case, where a term this board placed as fresh is later borrowed BY another board, which
        // makes it shared from this board's side too without this board ever borrowing anything.
        // Counting only borrowings let a board that donated heavily finish with 6 shared entries
        // against a cap of 4 (caught at course-end scale, 180 terms across 20 decks).
        if (repeatCountOf(newBoards[b]) >= MAX_REPEATS_PER_BOARD) continue
        const pick = bySourceShuffled.get(sid).find((c) => {
          if (addedPerBoard[b].has(c.contentItemId)) return false
          const u = usageCount.get(c.contentItemId)
          if (u === 0) return false // pass 1 already tried every fresh candidate
          if (u === 1) {
            const origin = allBoards[originBoardIndex.get(c.contentItemId)]
            if (origin && repeatCountOf(origin) >= MAX_REPEATS_PER_BOARD) return false
          }
          return true
        })
        if (!pick) continue
        place(b, pick)
        progress = true
      }
    }
  }

  for (let b = 0; b < n; b++) {
    const sourcesUsed = new Set(newBoards[b].map((c) => c.sourceId))
    if (newBoards[b].length < BOARD_SIZE || sourcesUsed.size < minDistinctSources) return { ok: false }
  }

  return { ok: true, boards: newBoards, usageCount }
}

/**
 * Partition `candidates` into as many BOARD_SIZE-term boards as the caps allow, MAXIMISING board
 * COUNT: the feasible count is planned up front from the pool's unique-term supply, then boards are
 * allocated deliberately rather than discovered by greedily filling one board at a time. Deterministic
 * for a fixed `seed` (and a fixed `preplacedBoards`): same inputs always produce the same new boards.
 *
 * This replaces a greedy, one-board-at-a-time construction that undercounted boards in live operation
 * (docs/architecture/pooled-crossword-boards.md §6.1(a), found 18 Aug 2026): with 54 usable terms
 * across 5 decks it filled 2 boards fully-fresh (spending 40 terms) before discovering a 3rd needed
 * only 2 more of the 14 left unused -- 48 unique terms across 3 boards fits the caps, but the greedy
 * order never reserved them. The fix, per FIX A: derive the feasible board count `N` first --
 * `floor(uniqueSupply / MIN_UNIQUE_PER_BOARD)`, the same arithmetic as the "total placements" bound
 * the spec names (`BOARD_SIZE - MAX_REPEATS_PER_BOARD` literally equals `MIN_UNIQUE_PER_BOARD`) -- then
 * build all `N` boards at once, dealing fresh terms round-robin ACROSS boards (see `allocateBoards`)
 * instead of draining one board before starting the next.
 *
 * `preplacedBoards` (FIX B, §6.1(b)) lets a caller seed this function with boards that already exist
 * and are being left untouched (RETAINED, in the caller's terms): their entries are marked used
 * exactly as if this function had placed them itself, so a newly composed board reusing one of those
 * terms correctly counts it as a repeat against BOTH this run's cap and the retained board's own
 * budget -- "the repeat rule holds across the WHOLE served set, not just the newly composed boards."
 * The returned `boards` covers only the NEW boards this call is responsible for; `preplacedBoards`
 * themselves are never recomposed or returned.
 *
 * @param {{contentItemId:string, term:string, sourceId:string}[]} candidates
 * @param {{seed?:number, log?:(msg:string)=>void, preplacedBoards?:{contentItemId:string, term:string, sourceId:string}[][], selectedSourceCount?:number}} [options]
 * @returns {{
 *   boards: {contentItemId:string, term:string, sourceId:string}[][],
 *   refusals: {reason:string, boardIndex:number, message:string}[],
 * }}
 *   Each board is an ORDERED array of exactly BOARD_SIZE candidates. `boardIndex` in a refusal counts
 *   from `preplacedBoards.length` (a caller with 2 retained boards and 0 new ones sees `boardIndex: 2`
 *   for "board 3 -- the first new one -- could not be built"). `refusals` has at most one entry, and
 *   is never empty when fewer than the arithmetic ceiling's worth of new boards come back.
 */
export function partitionIntoBoards(candidates, { seed = 42, log = () => {}, preplacedBoards = [], selectedSourceCount } = {}) {
  const refusals = []
  const constraints = constraintsFor(selectedSourceCount)
  if (constraints == null) {
    const msg = 'A selected-deck crossword release requires at least two source IDs in its immutable manifest.'
    log(msg)
    refusals.push({ reason: 'insufficient-selected-sources', boardIndex: preplacedBoards.length, message: msg })
    return { boards: [], refusals }
  }
  const { maxPerSource, minDistinctSources } = constraints

  const bySource = new Map()
  for (const c of candidates) {
    if (!bySource.has(c.sourceId)) bySource.set(c.sourceId, [])
    bySource.get(c.sourceId).push(c)
  }
  const distinctSourceCount = bySource.size

  if (distinctSourceCount < minDistinctSources) {
    const capDescription = constraints.selected
      ? `${maxPerSource}/${BOARD_SIZE} entries under the selected-deck manifest policy`
      : `${MAX_PER_SOURCE}/${BOARD_SIZE} = ${Math.round(MAX_SOURCE_SHARE * 100)}% of a board`
    const msg = `A board needs entries from at least ${minDistinctSources} distinct sources (every ` +
      `source is capped at ${capDescription}, so ${minDistinctSources} is the floor). The pool has ${distinctSourceCount}.`
    log(msg)
    refusals.push({ reason: 'insufficient-distinct-sources', boardIndex: preplacedBoards.length, message: msg })
    return { boards: [], refusals }
  }

  // Seed usage state from preplacedBoards BEFORE anything else -- "treat retained boards' terms as
  // already-used when composing" (FIX B). allBoards carries preplaced boards too (accounting only --
  // they are never returned) so pass 2 origin lookups work uniformly whether a reused term's origin is
  // a board this call builds or one the caller already has live.
  const usageCount = new Map(candidates.map((c) => [c.contentItemId, 0]))
  const originBoardIndex = new Map()
  const allBoards = []
  for (const pb of preplacedBoards) {
    const idx = allBoards.length
    allBoards.push(pb)
    for (const c of pb) {
      const prev = usageCount.get(c.contentItemId)
      if (prev === undefined) continue // references a term outside `candidates` (no longer in the
                                        // current pool) -- accounting-only, nothing to seed since it
                                        // can never be picked again anyway.
      usageCount.set(c.contentItemId, prev + 1)
      if (prev === 0) originBoardIndex.set(c.contentItemId, idx)
    }
  }

  // Feasible NEW board count, planned up front (spec §7.1's arithmetic): a board needs
  // MIN_UNIQUE_PER_BOARD terms not already used anywhere else (by a preplaced board or otherwise), so
  // the current fresh supply divided by that floor is the binding cap on how many more boards fit.
  const freshSupply = candidates.filter((c) => usageCount.get(c.contentItemId) === 0).length
  const targetN = Math.floor(freshSupply / MIN_UNIQUE_PER_BOARD)
  if (targetN === 0) {
    const msg = `Board ${preplacedBoards.length + 1} needs at least ${MIN_UNIQUE_PER_BOARD} terms not ` +
      `already used on another board (repeats are capped at ${MAX_REPEATS_PER_BOARD}/${BOARD_SIZE} = ` +
      `${Math.round(MAX_REPEAT_SHARE * 100)}% per board). Only ${freshSupply} unused term(s) remain in ` +
      `the pool.`
    log(msg)
    refusals.push({ reason: 'insufficient-unique-terms', boardIndex: preplacedBoards.length, message: msg })
    return { boards: [], refusals }
  }

  // Deterministic draw order: shuffle the source order AND each source's own candidates once, up
  // front, with the seeded RNG -- this is what makes "same seed -> identical boards" hold.
  const rng = seededRng(seed)
  const sourceIds = shuffle([...bySource.keys()], rng)
  const bySourceShuffled = new Map(sourceIds.map((id) => [id, shuffle(bySource.get(id), rng)]))

  // Attempt exactly targetN boards; fall back to fewer only if per-source skew makes targetN
  // genuinely infeasible in practice (the unique-supply arithmetic is necessary, not always
  // sufficient -- e.g. one source could hoard fresh terms such that MIN_DISTINCT_SOURCES can never be
  // reached in every board). Each attempt starts fresh from the preplaced-only baseline.
  let successfulN = 0
  let successful = null
  for (let n = targetN; n >= 1; n--) {
    const attempt = allocateBoards(n, allBoards.length, candidates, sourceIds, bySourceShuffled, usageCount, originBoardIndex, allBoards, constraints)
    if (attempt.ok) {
      successfulN = n
      successful = attempt
      break
    }
  }

  if (!successful) {
    const msg = `No combination of boards could be built even at the minimum of 1, despite ${freshSupply} ` +
      `unused term(s) meeting the raw unique-supply floor -- the per-source distribution does not allow ` +
      `${minDistinctSources} distinct sources or the ${maxPerSource}-per-source cap to be satisfied.`
    log(msg)
    refusals.push({ reason: 'insufficient-distinct-sources', boardIndex: preplacedBoards.length, message: msg })
    return { boards: [], refusals }
  }

  for (let b = 0; b < successful.boards.length; b++) {
    const board = successful.boards[b]
    const sourcesUsed = new Set(board.map((c) => c.sourceId)).size
    const repeats = board.filter((e) => successful.usageCount.get(e.contentItemId) >= 2).length
    log(`Board ${preplacedBoards.length + b + 1}: ${board.length} terms from ${sourcesUsed} source(s), ` +
      `${repeats} repeat(s) shared with another board.`)
  }

  // Trailing refusal, explaining why one more board than `successfulN` wasn't also built -- same
  // wording as the arithmetic-floor refusal above, computed against the state AFTER the successful
  // build (matches the old per-board version's behaviour and its tests' exact message/reason).
  const nextBoardIndex = preplacedBoards.length + successfulN
  const freshRemaining = candidates.filter((c) => successful.usageCount.get(c.contentItemId) === 0).length
  if (freshRemaining < MIN_UNIQUE_PER_BOARD) {
    const msg = `Board ${nextBoardIndex + 1} needs at least ${MIN_UNIQUE_PER_BOARD} terms not already used ` +
      `on another board (repeats are capped at ${MAX_REPEATS_PER_BOARD}/${BOARD_SIZE} = ` +
      `${Math.round(MAX_REPEAT_SHARE * 100)}% per board). Only ${freshRemaining} unused term(s) remain ` +
      `in the pool.`
    log(msg)
    refusals.push({ reason: 'insufficient-unique-terms', boardIndex: nextBoardIndex, message: msg })
  } else {
    // Enough raw unique supply remains by the floor formula, but targetN was already the arithmetic
    // ceiling (or a per-source-skew fallback stopped short of it) -- name the actual binding cap.
    const msg = `Board ${nextBoardIndex + 1} could not be built from the terms left after board ` +
      `${nextBoardIndex}: ${freshRemaining} unused term(s) remain (enough by the raw unique-supply ` +
      `floor), but no combination satisfied the ${MAX_PER_SOURCE}-per-source and ` +
      `${minDistinctSources}-distinct-source caps.`
    log(msg)
    refusals.push({ reason: 'insufficient-distinct-sources', boardIndex: nextBoardIndex, message: msg })
  }

  return { boards: successful.boards, refusals }
}

// Retention floor -- docs/architecture/pooled-crossword-boards.md work package 5 (the
// content-processor commit stage), factored out here as a pure function purely so it is
// unit-testable without a DB, same convention as everything else in this module.
//
// Originally guarded against a per-board containment check that only fired when the candidate pool
// was unchanged between runs -- dead on any real upload, exactly when it was needed (a Gemini 429
// burst mid-mint dropping kept counts across most or all boards in the run). FIX B (retain/add/retire,
// §6.1(b)) replaced that per-board guard with explicit classification (`classifyLiveBoards` below),
// but this coarser, subject-wide circuit breaker stays as the last line of defence around the WHOLE
// commit: compare TOTAL entries the run is about to leave live (retained + newly added) against TOTAL
// entries live before the run, deliberately board-count-agnostic -- 2 live boards legitimately
// becoming 3 must not trip this, but a run that would otherwise shrink the served pool by more than
// (1 - RETENTION_FLOOR) is treated as suspect and rolled back untouched, INCLUDING any invalid-board
// retirements it was about to make -- a large one-shot drop warrants a second look rather than a
// silent commit, the same conservative posture this guard has always taken.
export const RETENTION_FLOOR = 0.8

/**
 * @param {number} incomingTotal total entries the run is prepared to leave live (retained + added)
 * @param {number} liveTotal total entries across the subject's currently-live boards (0 if none)
 * @param {number} [floor] retain when incomingTotal < floor * liveTotal
 * @returns {boolean} true when the live set should be RETAINED AS-IS (this run must not change it) --
 *   always false when nothing is live yet (liveTotal <= 0), since there is nothing to protect.
 */
export function shouldRetainLiveBoards(incomingTotal, liveTotal, floor = RETENTION_FLOOR) {
  if (liveTotal <= 0) return false
  return incomingTotal < floor * liveTotal
}

// Retain/add/retire classification -- docs/architecture/pooled-crossword-boards.md FIX B (§6.1(b)),
// factored out as a pure function so it is unit-testable without a DB, same convention as everything
// else in this module.
//
// A live scope='subject' board is RETAINED (left completely untouched by the caller -- not retired,
// not rewritten, same id) when every one of its entries is still in the current candidate pool (live,
// approved, page-bearing -- the caller's WHERE clause defines "current", not this function). Otherwise
// it is INVALID: at least one entry has been retired or un-approved since the board was built, and the
// caller should retire the board as 'member-retired' (the crossword_boards retired_reason CHECK,
// db/013, allows 'fragment-collision' | 'member-retired' | 'superseded' -- 'member-retired' names the
// actual cause here: the board itself didn't change, a member did, same usage Connections already
// makes of the reason on connection_groups/connection_boards, db/011).
export function classifyLiveBoards(liveBoards, candidateIds) {
  const validIds = candidateIds instanceof Set ? candidateIds : new Set(candidateIds)
  const retained = []
  const invalid = []
  for (const board of liveBoards) {
    const allValid = board.item_ids.every((id) => validIds.has(id))
    ;(allValid ? retained : invalid).push(board)
  }
  return { retained, invalid }
}
