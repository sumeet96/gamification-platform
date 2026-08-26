// Pure crossword-authoring pipeline, extracted from scripts/author-crossword-boards.mjs (increment 3
// of docs/architecture -- see the plan's "Crossword -- extract a pure module, then automate" section)
// so it can later run headlessly inside a Neon compute function without dragging the CLI's fs/argv/
// neon/console dependencies along. NO fs, NO process.argv, NO neon, NO process.exit, NO console (an
// optional `log` callback, defaulting to a no-op, stands in for every status line). It MAY import
// from other scripts/lib/*.mjs. It MUST NOT call loadEnv() -- that rule now applies to every module
// under scripts/lib/, not just this one (docs/PROJECT_MAP.md's "no module under scripts/lib/ may call
// loadEnv() at import time -- only CLI entrypoints call it").
//
// Every function here is a straight lift of author-crossword-boards.mjs's logic, decorating-step for
// decorating-step, with the same intent recorded in that file's own header: FRAGMENT COLLISION and
// TERM-ALREADY-HAS-AN-ENTRY are unchanged; only the mechanism for RESOLVING a collision now has two
// paths (a human --review-file, or the new autoResolveCollisions) instead of one.
//
// autoResolveCollisions is new, 17 Aug 2026, superseding the 7 Aug "FULLY human-reviewed... No
// algorithmic tie-break, ever" rule -- see DECISIONS.md "Crossword fragment collisions may be
// resolved automatically, 17 Aug 2026". It MUST run at exactly the position applyReviewFile runs at
// (after attribution, before assignOrdinals) so coordinates, ordinals, and the content-derived
// boardId come out identical down both paths for an identical input plan.

import { fragmentsOf, placeBest, computeBoardId } from './crossword-plan.mjs'
import { checkClueLeak, checkChartTitle, checkSourceLeak } from './terms-validate.mjs'

/**
 * Steps 2-4 of the original script: extract fragments per term, run the seeded placer, and
 * attribute each placed fragment back to a content_items row -- collisions (>1 claimant term) and
 * the term-already-has-an-entry exclusion are both decided here, in the placer's own placement
 * order, exactly as before.
 *
 * @returns {{ width:number, height:number, resolvedEntries:object[], collisions:object[],
 *   excluded:object[], assignedTermIds:Set<string>, rowFragsById:Map<string,string[]> }}
 */
export function buildPlacementPlan({ rows, minLen = 3, maxLen = 10, restarts = 100, seed = 42, log = () => {} }) {
  // --- extract fragments per term (SAME fragmentsOf() as the spike -- see crossword-plan.mjs) ---
  const excluded = [] // { reason, ...detail } -- never a silent drop
  const fragMap = new Map() // fragment string -> [{ contentItemId, term }]
  const rowFragsById = new Map()
  for (const r of rows) {
    const frags = fragmentsOf(r.term, minLen, maxLen)
    rowFragsById.set(r.id, frags)
    if (frags.length === 0) {
      excluded.push({
        contentItemId: r.id, term: r.term, fragment: null, reason: 'no-fragment-in-range',
        detail: `"${r.term}" produced no content word within [${minLen},${maxLen}] chars after stopword filtering.`,
      })
      continue
    }
    for (const f of frags) {
      if (!fragMap.has(f)) fragMap.set(f, [])
      fragMap.get(f).push({ contentItemId: r.id, term: r.term })
    }
  }
  const words = [...fragMap.keys()]
  if (words.length < 2) throw new Error(`Only ${words.length} fragment(s) in range [${minLen},${maxLen}] -- nothing to place.`)
  log(`${rows.length} term(s) -> ${words.length} unique fragment string(s) in [${minLen},${maxLen}] cells ` +
    `(${excluded.length} term(s) excluded for producing none).\n`)

  // --- run the placer (reused verbatim from crossword-plan.mjs, decorate its output below) ---
  const best = placeBest(words, restarts, seed)
  log(`Placer: best of ${restarts} restart(s) -- ${best.placed.length}/${words.length} fragment(s) placed, ` +
    `${best.orphaned.length} orphaned.\n`)

  // Translate ONCE, here, to a clean 0-indexed frame -- see author-crossword-boards.mjs's original
  // comment on why entries and collisions must be translated on the same schedule.
  const minX = Math.min(...best.placed.map((p) => p.x))
  const minY = Math.min(...best.placed.map((p) => p.y))
  const width = best.w
  const height = best.h

  // --- attribute each PLACED fragment to a content_items row, in the placer's own placement order ---
  const assignedTermIds = new Set()
  const resolvedEntries = [] // { contentItemId, term, fragment, x, y, direction }
  const collisions = [] // { fragment, x, y, direction, claimants, resolvedContentItemId }

  for (const p of best.placed) {
    const x = p.x - minX, y = p.y - minY
    const claimants = fragMap.get(p.word)
    const uniqueClaimants = [...new Map(claimants.map((c) => [c.contentItemId, c])).values()]
    if (uniqueClaimants.length > 1) {
      collisions.push({ fragment: p.word, x, y, direction: p.dir, claimants: uniqueClaimants, resolvedContentItemId: null })
      continue
    }
    const only = uniqueClaimants[0]
    if (assignedTermIds.has(only.contentItemId)) {
      excluded.push({
        contentItemId: only.contentItemId, term: only.term, fragment: p.word, x, y, direction: p.dir,
        reason: 'term-already-has-an-entry',
        detail: `term "${only.term}" already supplies another placed entry on this board -- crossword_entries ` +
          `has unique(board_id, content_item_id), so a term can only ever fill one grid entry.`,
      })
      continue
    }
    assignedTermIds.add(only.contentItemId)
    resolvedEntries.push({ contentItemId: only.contentItemId, term: only.term, fragment: p.word, x, y, direction: p.dir })
  }
  for (const frag of best.orphaned) {
    const uniqueClaimants = [...new Map(fragMap.get(frag).map((c) => [c.contentItemId, c])).values()]
    excluded.push({
      contentItemId: null, term: null, fragment: frag, reason: 'placer-could-not-place',
      detail: 'greedy placer found no valid crossing for this fragment within the restart budget.',
      claimants: uniqueClaimants,
    })
  }
  log(`${resolvedEntries.length} entr(y/ies) resolved to a single term, ${collisions.length} fragment collision(s) ` +
    `needing human review, ${excluded.length} fragment(s)/term(s) excluded.\n`)

  return { width, height, resolvedEntries, collisions, excluded, assignedTermIds, rowFragsById }
}

/**
 * Merge a human-edited --review-file (a prior run's --out JSON, hand-annotated) into `plan`,
 * mutating it in place: resolves collisions whose `resolvedContentItemId` the human filled in,
 * honours a collision `"drop": true`, and (step 5b) lets a human drop a solo resolved entry the
 * same way. `review` is the already-parsed, already sourceId-validated JSON (file I/O and the
 * sourceId check are CLI concerns, done before this is called).
 *
 * @returns {Map<string, object>} reviewedEntryByItemId -- also needed by mintClues to carry a prior
 *   human-approved clue forward without a fresh model call.
 */
export function applyReviewFile(plan, review, { log = () => {} } = {}) {
  const reviewedEntryByItemId = new Map((review.entries ?? []).map((e) => [e.contentItemId, e]))
  const reviewCollisionByKey = new Map(
    (review.collisions ?? []).map((c) => [`${c.fragment}|${c.x}|${c.y}|${c.direction}`, c])
  )
  const stillUnresolved = []
  let resolvedFromReviewCount = 0
  let droppedFromReviewCount = 0
  for (const c of plan.collisions) {
    const k = `${c.fragment}|${c.x}|${c.y}|${c.direction}`
    const reviewed = reviewCollisionByKey.get(k)
    if (reviewed?.drop === true) {
      plan.excluded.push({
        contentItemId: null, term: null, fragment: c.fragment, x: c.x, y: c.y, direction: c.direction,
        reason: 'removed-by-human-review',
        detail: `Collision among ${c.claimants.map((cl) => cl.term).join(', ')} -- a human chose to drop ` +
          `this fragment from the board via --review-file rather than assign it a winner.`,
        claimants: c.claimants,
      })
      droppedFromReviewCount++
      log(`  Collision "${c.fragment}" DROPPED per review file -- no entry will be placed for it.`)
      continue
    }
    const winnerId = reviewed?.resolvedContentItemId ?? null
    if (!winnerId) { stillUnresolved.push(c); continue }
    const winner = c.claimants.find((cl) => cl.contentItemId === winnerId)
    if (!winner) {
      log(`  Collision "${c.fragment}" @ (${c.x},${c.y}) ${c.direction}: resolvedContentItemId ` +
        `"${winnerId}" in the review file is not one of this collision's claimants -- ignoring, still needs_review.`)
      stillUnresolved.push(c)
      continue
    }
    if (plan.assignedTermIds.has(winnerId)) {
      log(`  Collision "${c.fragment}": chosen winner "${winner.term}" already supplies another ` +
        `entry on this board -- refusing this resolution, still needs_review.`)
      stillUnresolved.push(c)
      continue
    }
    plan.assignedTermIds.add(winnerId)
    plan.resolvedEntries.push({ contentItemId: winnerId, term: winner.term, fragment: c.fragment, x: c.x, y: c.y, direction: c.direction })
    resolvedFromReviewCount++
    log(`  Collision "${c.fragment}" resolved from review file -> "${winner.term}".`)
  }
  plan.collisions = stillUnresolved
  log(`review file: ${resolvedFromReviewCount} collision(s) resolved, ` +
    `${droppedFromReviewCount} dropped, ${plan.collisions.length} still unresolved.\n`)

  // A human can also drop a SOLO resolved entry (not a collision), via the same --review-file's
  // `entries` array, `{ "contentItemId": "...", "drop": true }`. Moves to `excluded`, never a
  // silent removal, and happens BEFORE ordinal assignment/clue-minting so it costs no model call.
  const keep = []
  for (const e of plan.resolvedEntries) {
    const reviewed = reviewedEntryByItemId.get(e.contentItemId)
    if (reviewed?.drop === true) {
      plan.assignedTermIds.delete(e.contentItemId)
      plan.excluded.push({
        contentItemId: e.contentItemId, term: e.term, fragment: e.fragment, x: e.x, y: e.y, direction: e.direction,
        reason: 'removed-by-human-review',
        detail: `A human dropped this resolved entry via --review-file (e.g. its clue mint kept failing ` +
          `against a genuinely thin/placeholder source definition, not a transient model error).`,
      })
      log(`  Entry "${e.fragment}" (${e.term}) DROPPED per review file -- no entry will be placed for it.`)
      continue
    }
    keep.push(e)
  }
  plan.resolvedEntries = keep

  return reviewedEntryByItemId
}

/**
 * Automatic collision resolution -- DECISIONS.md "Crossword fragment collisions may be resolved
 * automatically, 17 Aug 2026". For each collision, in placement order (the same order buildPlacementPlan
 * produced them in), take the first claimant not already in `plan.assignedTermIds`; if every claimant
 * is already placed, drop the fragment to `excluded` with reason 'auto-resolved-drop'. Deterministic:
 * claimants come from a query ordered by id, placement is seeded. Mutates `plan` in place and always
 * leaves `plan.collisions` empty -- unlike applyReviewFile, there is no "still unresolved" outcome
 * here by design.
 */
export function autoResolveCollisions(plan, { log = () => {} } = {}) {
  let autoResolvedCount = 0
  let autoDroppedCount = 0
  for (const c of plan.collisions) {
    const winner = c.claimants.find((cl) => !plan.assignedTermIds.has(cl.contentItemId))
    if (!winner) {
      plan.excluded.push({
        contentItemId: null, term: null, fragment: c.fragment, x: c.x, y: c.y, direction: c.direction,
        reason: 'auto-resolved-drop',
        detail: `Collision among ${c.claimants.map((cl) => cl.term).join(', ')} -- every claimant already ` +
          `supplies another entry on this board, so --auto-resolve dropped this fragment.`,
        claimants: c.claimants,
      })
      autoDroppedCount++
      log(`  Collision "${c.fragment}" auto-dropped -- every claimant already placed.`)
      continue
    }
    plan.assignedTermIds.add(winner.contentItemId)
    plan.resolvedEntries.push({
      contentItemId: winner.contentItemId, term: winner.term, fragment: c.fragment,
      x: c.x, y: c.y, direction: c.direction, resolution: 'auto-first-claimant',
    })
    autoResolvedCount++
    log(`  Collision "${c.fragment}" auto-resolved -> "${winner.term}" (first unplaced claimant).`)
  }
  plan.collisions = []
  log(`--auto-resolve: ${autoResolvedCount} collision(s) resolved, ${autoDroppedCount} dropped, 0 still unresolved.\n`)
  return plan
}

/** Stable ordinals -- reading order (top-to-bottom, left-to-right; 'H' before 'V' at a shared start
 *  cell), not placement/restart order, so ordinals don't reshuffle across re-runs that only change
 *  which collisions are resolved. Mutates and returns `entries`. */
export function assignOrdinals(entries) {
  entries.sort((a, b) => a.y - b.y || a.x - b.x || (a.direction === b.direction ? 0 : a.direction === 'H' ? -1 : 1))
  entries.forEach((e, i) => { e.ordinal = i })
  return entries
}

const CLUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'clue', 'reason'],
  properties: {
    status: { type: 'string', enum: ['ok', 'insufficient'] },
    clue: { type: ['string', 'null'] },
    reason: { type: ['string', 'null'] },
  },
}

const cluePromptForFragment = (fragment, term, definitionalClue) => `You are writing ONE short crossword clue for a WORD-FRAGMENT that was extracted from a longer, multi-word term and placed into a crossword grid as its own entry. The grid answer the student must fill in is the fragment itself -- NOT the whole term.

Fragment (the actual grid answer -- do not use this word or an obvious inflection of it anywhere in your clue): "${fragment}"
Full term this fragment was extracted from: "${term}"
Existing, already-vetted definition of the FULL term (the ONLY thing you may draw on -- no outside knowledge):
"""
${definitionalClue}
"""

Write a clue that:
- Helps the student identify "${fragment}" as ONE PIECE of the term "${term}" -- for example by referencing the term with the fragment masked out (if the term is "Edge Computing" and the fragment is "EDGE", a valid style is "___ Computing -- processing done near the data source rather than a centralized cloud, per the definition above") or by describing what that piece specifically contributes to the term's meaning.
- Never contains "${fragment}" itself, or an obvious inflection of it, anywhere in the clue text.
- Draws only on the definition given above -- do not add outside knowledge about "${term}" or "${fragment}" that the definition doesn't state.
- Never refers to "the slide", "the deck", "the grid", "this crossword", or the presentation itself -- it must stand alone as a clue.

If the definition above does not give you enough to write a clue meeting ALL of the above without using the fragment word itself, return status "insufficient" with a one-sentence reason instead of guessing. Returning "insufficient" is the correct and expected answer when the material doesn't support it, not a failure to avoid.`

const cluePromptForWholeTermFragment = (fragment, definitionalClue) => `You are writing ONE short crossword clue. The grid answer the student must fill in is a single word: "${fragment}".

Existing, already-vetted definition of "${fragment}" (the ONLY thing you may draw on -- no outside knowledge):
"""
${definitionalClue}
"""

Write a SHORT crossword-style clue (not a copy of the definition above -- rephrase it into a punchier, more compact crossword register) that:
- Would let a student who knows the material identify "${fragment}" from the clue alone.
- Never contains "${fragment}" itself, or an obvious inflection of it, anywhere in the clue text.
- Draws only on the definition given above -- do not add outside knowledge.
- Never refers to "the slide", "the deck", "the grid", "this crossword", or the presentation itself -- it must stand alone as a clue.

If the definition above does not give you enough to write a clue meeting ALL of the above without using the word itself, return status "insufficient" with a one-sentence reason instead of guessing.`

// Composes only the three clue-text checks. `checkProvenance` used to run here too, but it
// validates the ITEM's `page` -- a minted clue's text cannot affect it either way -- so as of 17 Aug
// 2026 it is an explicit precheck in mintClues, BEFORE the model call, not a backstop on the clue
// text. See DECISIONS.md / the increment-3 plan for the full rationale.
function runBackstop(fragment, clueText) {
  const asItem = { term: fragment, clue: clueText, example_sentence: null }
  return checkClueLeak(asItem) || checkChartTitle(asItem) || checkSourceLeak(asItem)
}

/**
 * Mint a fragment-specific clue for every entry in `entries` (mutates each in place: `clue`,
 * `clueStatus`, `clueReason`). `generateJSON` is injected -- the model client is never constructed
 * in here, so this stays testable with a stub. `reviewedEntryByItemId` (from applyReviewFile, or an
 * empty Map when there was no --review-file / under --auto-resolve) lets a prior human-approved
 * clue be carried forward, re-verified against the backstop, without a fresh model call.
 *
 * Provenance precheck runs FIRST, before any carry-forward or model attempt: an item with no usable
 * `page` (content-processor.ts degrades a malformed page to NULL) is marked needs_review with reason
 * 'no-provenance' and costs zero model calls -- nothing downstream could fix a missing page anyway.
 *
 * @returns {{ tokensIn:number, tokensOut:number }}
 */
export async function mintClues({ entries, rowsById, rowFragsById, generateJSON, reviewedEntryByItemId = new Map(), log = () => {} }) {
  let tokensIn = 0, tokensOut = 0
  for (const e of entries) {
    const row = rowsById.get(e.contentItemId)
    const page = row?.page ?? null
    const locator = row?.locator ?? null

    const hasPage = Number.isInteger(page) && page > 0
    const hasLocator = typeof locator === 'string' && locator.trim().length > 0

    if (!hasPage && !hasLocator) {
      e.clue = null; e.clueStatus = 'needs_review'; e.clueReason = 'no-provenance'
      log(`  "${e.fragment}" (${e.term}): needs_review (no-provenance) -- item has no usable page or locator to ground a clue in.`)
      continue
    }

    // Carry forward a prior human-approved clue (re-verified, never trusted blind -- a human edit
    // could still introduce a leak the backstop would catch).
    const reviewed = reviewedEntryByItemId.get(e.contentItemId)
    if (reviewed && reviewed.clueStatus === 'ok' && reviewed.clue && reviewed.fragment === e.fragment) {
      const fail = runBackstop(e.fragment, reviewed.clue)
      if (!fail) {
        e.clue = reviewed.clue; e.clueStatus = 'ok'; e.clueReason = 'carried forward from --review-file'
        log(`  "${e.fragment}" (${e.term}): clue carried forward from --review-file, no model call.`)
        continue
      }
      log(`  "${e.fragment}" (${e.term}): --review-file clue failed backstop "${fail.rule}" on re-check -- re-minting.`)
    }

    if (!row?.clue) {
      e.clue = null; e.clueStatus = 'needs_review'; e.clueReason = `content_items row ${e.contentItemId} has no clue to ground a mint against.`
      log(`  "${e.fragment}" (${e.term}): needs_review -- no source clue to ground against.`)
      continue
    }

    // Never reuse content_items.clue verbatim, even when the term collapses to exactly this one
    // fragment -- see db/013_add_crossword.sql's header. Always mint through the model.
    const termFrags = rowFragsById.get(e.contentItemId)
    const isWholeTerm = termFrags.length === 1 && termFrags[0] === e.fragment
    const prompt = isWholeTerm
      ? cluePromptForWholeTermFragment(e.fragment, row.clue)
      : cluePromptForFragment(e.fragment, e.term, row.clue)

    let result
    try {
      const { data, usage } = await generateJSON({ ref: null, prompt, schema: CLUE_SCHEMA })
      result = data
      tokensIn += usage.in ?? 0; tokensOut += usage.out ?? 0
    } catch (err) {
      e.clue = null; e.clueStatus = 'needs_review'; e.clueReason = `model call failed: ${err.message}`
      log(`  "${e.fragment}" (${e.term}): model call FAILED -- ${err.message}`)
      continue
    }

    if (result.status !== 'ok' || !result.clue) {
      e.clue = null; e.clueStatus = 'needs_review'; e.clueReason = result.reason || 'model returned "insufficient" with no reason given'
      log(`  "${e.fragment}" (${e.term}): needs_review (model) -- ${result.reason ?? '(no reason given)'}`)
      continue
    }

    const fail = runBackstop(e.fragment, result.clue)
    if (fail) {
      e.clue = result.clue; e.clueStatus = 'needs_review'; e.clueReason = `failed backstop check "${fail.rule}": ${fail.quote}`
      log(`  "${e.fragment}" (${e.term}): needs_review (backstop "${fail.rule}") -- ${fail.quote}`)
      continue
    }

    e.clue = result.clue; e.clueStatus = 'ok'; e.clueReason = null
    log(`  "${e.fragment}" (${e.term}): ok -- "${result.clue}"`)
  }
  log(`\nClue minting: ${entries.filter((e) => e.clueStatus === 'ok').length}/${entries.length} ok. Tokens: ${tokensIn} in, ${tokensOut} out.\n`)
  return { tokensIn, tokensOut }
}

/**
 * Board id (natural key: source_id + sorted resolved content_item_ids, see crossword-plan.mjs) plus
 * the plain-data rows both callers need to persist -- NO SQL here; the CLI writes with
 * `sql.transaction([...])` over @neondatabase/serverless, the future compute function will write
 * with `pg`. Each caller owns its own upsert/insert statement shape.
 *
 * `scope` -- docs/architecture/pooled-crossword-boards.md work package 4/5, db/029 (already applied
 * live: `crossword_boards.scope` + a CHECK pairing it with `source_id`). Defaults to `'source'`, the
 * pre-existing per-deck board, whose id computation is UNCHANGED -- `computeBoardId(sourceId, ...)`,
 * byte-identical to before this param existed (see this file's own test for the live board id this
 * must keep reproducing, ee971e29014ffa5686c6c071938fbbc9). `scope === 'subject'` is the new pooled
 * path: `sourceId` must be null (a pooled board has no single deck to point at -- db/029's pairing
 * CHECK enforces this in the DB too) and the id is keyed off a `${subject}::pooled` scope key instead
 * of a source id, so every subject-wide rebuild that resolves to the same item set converges on the
 * same board id regardless of which upload triggered it.
 */
export function boardRowsFor({ sourceId, subject, width, height, resolvedEntries, scope = 'source' }) {
  if (scope === 'subject' && sourceId != null) {
    throw new Error(`boardRowsFor: scope 'subject' requires sourceId to be null, got "${sourceId}".`)
  }
  const scopeKey = scope === 'subject' ? `${subject}::pooled` : sourceId
  const boardId = computeBoardId(scopeKey, [...resolvedEntries.map((e) => e.contentItemId)].sort())
  return {
    board: { id: boardId, subject, sourceId, width, height, scope },
    entries: resolvedEntries.map((e) => ({
      contentItemId: e.contentItemId, fragment: e.fragment, x: e.x, y: e.y,
      direction: e.direction, ordinal: e.ordinal, clue: e.clue,
    })),
  }
}
