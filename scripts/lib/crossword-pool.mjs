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
 * Partition `candidates` into as many BOARD_SIZE-term boards as the caps allow, maximising board
 * COUNT over draining any one deck first (spec requirement 4: "prefer even use of sources over
 * draining the largest deck first"). Deterministic for a fixed `seed`: same pool + seed always
 * produces the same boards.
 *
 * Construction is greedy and sequential, one board at a time: round-robin across sources (in a
 * seeded order) drawing FRESH (never-yet-used) terms first, each source capped at MAX_PER_SOURCE for
 * that board; only once fresh terms run short does a board dip into terms already placed on an
 * earlier board, bounded by BOTH this board's own MAX_REPEATS_PER_BOARD budget and the earlier
 * (origin) board's -- reusing a term for the first time retroactively makes it a "repeat" entry on
 * its origin board too, so the origin board's live repeat count is re-checked on every such reuse,
 * never assumed safe from the precheck alone. Construction stops at the first board that cannot be
 * completed; later boards are not attempted, since the pool only depletes.
 *
 * @param {{contentItemId:string, term:string, sourceId:string}[]} candidates
 * @param {{seed?:number, log?:(msg:string)=>void}} [options]
 * @returns {{
 *   boards: {contentItemId:string, term:string, sourceId:string}[][],
 *   refusals: {reason:string, boardIndex:number, message:string}[],
 * }}
 *   Each board is an ORDERED array of exactly BOARD_SIZE candidates. `refusals` has at most one
 *   entry: the reason the NEXT board (after the last one in `boards`) could not be formed. Empty
 *   `refusals` never happens in practice -- construction always stops for a named reason, even when
 *   `boards` is non-empty (e.g. "board 3 needs N more unique terms than the pool has left").
 */
export function partitionIntoBoards(candidates, { seed = 42, log = () => {} } = {}) {
  const refusals = []
  const boards = []

  const bySource = new Map()
  for (const c of candidates) {
    if (!bySource.has(c.sourceId)) bySource.set(c.sourceId, [])
    bySource.get(c.sourceId).push(c)
  }
  const distinctSourceCount = bySource.size

  if (distinctSourceCount < MIN_DISTINCT_SOURCES) {
    const msg = `A board needs entries from at least ${MIN_DISTINCT_SOURCES} distinct sources (every ` +
      `source is capped at ${MAX_PER_SOURCE}/${BOARD_SIZE} = ${Math.round(MAX_SOURCE_SHARE * 100)}% of ` +
      `a board, so ${MIN_DISTINCT_SOURCES} is the floor). The pool has ${distinctSourceCount}.`
    log(msg)
    refusals.push({ reason: 'insufficient-distinct-sources', boardIndex: 0, message: msg })
    return { boards, refusals }
  }

  // Deterministic per-source draw order: shuffle the source order AND each source's own candidates
  // once, up front, with the seeded RNG -- this is what makes "same seed -> identical boards" hold
  // without threading RNG state through the round-robin loop below term-by-term.
  const rng = seededRng(seed)
  const sourceIds = shuffle([...bySource.keys()], rng)
  const bySourceShuffled = new Map(sourceIds.map((id) => [id, shuffle(bySource.get(id), rng)]))

  // usageCount: how many boards a term currently sits on. originBoardIndex: the FIRST board a term
  // was placed on -- needed because the repeat cap is defined PER ENTRY ("does this entry also
  // appear on another board"), not as a running budget consumed once and gone (spec §7's settled
  // interpretation). Both are mutated immediately as a term is picked, not deferred to a board-level
  // commit step -- a board that ultimately fails to fill is simply never returned, and construction
  // stops right there, so there is nothing to roll back.
  const usageCount = new Map(candidates.map((c) => [c.contentItemId, 0]))
  const originBoardIndex = new Map()

  const repeatCountOf = (boardEntries) => boardEntries.filter((e) => usageCount.get(e.contentItemId) >= 2).length

  let boardIndex = 0
  while (true) {
    const freshRemaining = candidates.filter((c) => usageCount.get(c.contentItemId) === 0).length
    if (freshRemaining < MIN_UNIQUE_PER_BOARD) {
      const msg = `Board ${boardIndex + 1} needs at least ${MIN_UNIQUE_PER_BOARD} terms not already used ` +
        `on another board (repeats are capped at ${MAX_REPEATS_PER_BOARD}/${BOARD_SIZE} = ` +
        `${Math.round(MAX_REPEAT_SHARE * 100)}% per board). Only ${freshRemaining} unused term(s) remain ` +
        `in the pool.`
      log(msg)
      refusals.push({ reason: 'insufficient-unique-terms', boardIndex, message: msg })
      break
    }

    const board = []
    const addedThisBoard = new Set()
    const perSourceCount = new Map()
    let repeatsInThisBoard = 0

    function place(c) {
      board.push(c)
      addedThisBoard.add(c.contentItemId)
      perSourceCount.set(c.sourceId, (perSourceCount.get(c.sourceId) ?? 0) + 1)
      const prevUsage = usageCount.get(c.contentItemId)
      usageCount.set(c.contentItemId, prevUsage + 1)
      if (prevUsage === 0) originBoardIndex.set(c.contentItemId, boardIndex)
      else repeatsInThisBoard++
    }

    // Pass 1: fresh terms only, round-robin across sources in the seeded order, each capped at
    // MAX_PER_SOURCE for this board.
    let progress = true
    while (board.length < BOARD_SIZE && progress) {
      progress = false
      for (const sid of sourceIds) {
        if (board.length >= BOARD_SIZE) break
        if ((perSourceCount.get(sid) ?? 0) >= MAX_PER_SOURCE) continue
        const pick = bySourceShuffled.get(sid).find(
          (c) => !addedThisBoard.has(c.contentItemId) && usageCount.get(c.contentItemId) === 0
        )
        if (!pick) continue
        place(pick)
        progress = true
      }
    }

    // Pass 2: only if short, dip into terms already placed on an earlier board -- bounded by both
    // this board's own repeat budget and the origin board's (checked live, via repeatCountOf, on
    // every candidate pick, since an earlier pick in THIS same pass can itself push an origin board's
    // count up before a later pick from that same origin is considered).
    progress = true
    while (board.length < BOARD_SIZE && progress) {
      progress = false
      for (const sid of sourceIds) {
        if (board.length >= BOARD_SIZE) break
        if ((perSourceCount.get(sid) ?? 0) >= MAX_PER_SOURCE) continue
        if (repeatsInThisBoard >= MAX_REPEATS_PER_BOARD) continue
        const pick = bySourceShuffled.get(sid).find((c) => {
          if (addedThisBoard.has(c.contentItemId)) return false
          const u = usageCount.get(c.contentItemId)
          if (u === 0) return false // pass 1 already tried every fresh candidate
          if (u === 1) {
            const origin = boards[originBoardIndex.get(c.contentItemId)]
            if (repeatCountOf(origin) >= MAX_REPEATS_PER_BOARD) return false
          }
          return true
        })
        if (!pick) continue
        place(pick)
        progress = true
      }
    }

    const sourcesUsed = new Set(board.map((c) => c.sourceId))
    if (board.length < BOARD_SIZE || sourcesUsed.size < MIN_DISTINCT_SOURCES) {
      const insufficientSources = sourcesUsed.size < MIN_DISTINCT_SOURCES
      const msg = insufficientSources
        ? `Board ${boardIndex + 1} could only draw from ${sourcesUsed.size} distinct source(s) under ` +
          `the ${MAX_PER_SOURCE}-per-source cap; needs at least ${MIN_DISTINCT_SOURCES}.`
        : `Board ${boardIndex + 1} only filled ${board.length}/${BOARD_SIZE} slots before running out of ` +
          `terms eligible under the ${MAX_PER_SOURCE}-per-source and ${MAX_REPEATS_PER_BOARD}-repeat caps.`
      log(msg)
      refusals.push({
        reason: insufficientSources ? 'insufficient-distinct-sources' : 'insufficient-unique-terms',
        boardIndex, message: msg,
      })
      break
    }

    log(`Board ${boardIndex + 1}: ${board.length} terms from ${sourcesUsed.size} source(s), ` +
      `${repeatsInThisBoard} repeat(s) of an earlier board.`)
    boards.push(board)
    boardIndex++
  }

  return { boards, refusals }
}

// Retention floor -- docs/architecture/pooled-crossword-boards.md work package 5 (the
// content-processor commit stage), factored out here as a pure function purely so it is
// unit-testable without a DB, same convention as everything else in this module.
//
// buildCrosswordStage's per-board downgrade guard only fires when a newly composed board's full
// candidate set is a SUPERSET of a live board's exact entries -- true only when the candidate POOL
// is unchanged between runs. On a real upload the pool grows and this function's own
// partitionIntoBoards reshuffles which decks land on which board, so containment is false for
// essentially every live board even when nothing is wrong: the per-board guard is dead on any real
// upload, exactly when it is needed (a Gemini 429 burst mid-mint dropping kept counts across most or
// all boards in the run). This is a coarser, subject-wide circuit breaker instead: compare TOTAL kept
// entries the run is prepared to commit against TOTAL entries currently live for the subject,
// deliberately board-count-agnostic -- 2 live boards legitimately becoming 3 must not trip this.
export const RETENTION_FLOOR = 0.8

/**
 * @param {number} incomingTotal total kept entries across the boards this run is prepared to commit
 * @param {number} liveTotal total entries across the subject's currently-live boards (0 if none)
 * @param {number} [floor] retain when incomingTotal < floor * liveTotal
 * @returns {boolean} true when the live set should be RETAINED (this run must not retire it) --
 *   always false when nothing is live yet (liveTotal <= 0), since there is nothing to protect.
 */
export function shouldRetainLiveBoards(incomingTotal, liveTotal, floor = RETENTION_FLOOR) {
  if (liveTotal <= 0) return false
  return incomingTotal < floor * liveTotal
}
