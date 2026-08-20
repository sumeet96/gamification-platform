#!/usr/bin/env node
// Package A6 board-authoring path -- turns scripts/spike-crossword-density.mjs's measurement-only
// placer into a real writer for crossword_boards / crossword_entries (db/013_add_crossword.sql).
// This is the ONLY place that writes those two tables; the game runtime (the not-yet-built
// app/api/crossword/* routes) only ever reads them. Modeled on scripts/author-connections-boards.mjs
// (the --dry-run/--commit split, sql.transaction([...]) for real atomicity over Neon's HTTP driver,
// post-write verification that flags rather than rolls back) and scripts/mint-connections-tiles.mjs
// (the "screen before write, never after" clue-minting JSON pattern, status "ok" | "needs_review").
//
// Board unit is one `source_id` (a real deck), not a subject -- confirmed this session as the real
// board grain (9-33 terms/deck measured live against the bank). Placement reuses
// scripts/lib/crossword-plan.mjs's canPlace/tryPlaceWord/runOnce/placeBest verbatim (see that file's
// header for why the algorithm lives there rather than being copy-pasted here or imported from the
// spike script directly) -- this script only DECORATES the placer's output: attributing placed
// fragments back to content_items rows, flagging collisions and same-term duplicates, minting clues,
// and persisting the result. scripts/spike-crossword-density.mjs itself is untouched by this work.
//
// --- Two decorating steps this script adds that the measurement-only spike never needed, both
// discovered against the REAL target deck (source_id 1e023f0245ff97a2f72c0ce5) while writing this
// script, not merely theorised -- 19 of its 33 terms produce more than one fragment in [3,10] chars
// (e.g. "Big data" -> BIG, DATA; "Sentiment Analysis Cleaning" -> SENTIMENT, ANALYSIS, CLEANING) ---
//
//   1. FRAGMENT COLLISION (the one the plan names explicitly): the SAME fragment string is produced
//      by more than one DIFFERENT term (e.g. "DIAGNOSTIC" claimed by both "Diagnostic Analytics" and
//      "Diagnostic"). Per the user's explicit 7 Aug decision, this was FULLY human-reviewed -- emitted
//      as a `needs_review` collision listing every claimant term, with NO suggested winner, no
//      algorithmic tie-break, ever. That rule made board authoring un-runnable without a human, which
//      is why it could not survive the 17 Aug decision that one upload must produce every tile.
//      SUPERSEDED 17 Aug 2026 -- see DECISIONS.md "Crossword fragment collisions may be resolved
//      automatically": the policy is now take the first claimant not already placed on this board,
//      else drop the fragment, deterministic because claimants come from a query ordered by id and
//      placement is seeded. This script still defaults to the human path unchanged -- `--auto-resolve`
//      (DEFAULT OFF, mutually exclusive with `--review-file`) is the only way to opt into the new
//      policy, and every fragment it resolves is tagged `resolution: 'auto-first-claimant'` in the
//      --out JSON, so a machine's choice is visible rather than indistinguishable from a human's.
//   2. TERM-ALREADY-HAS-AN-ENTRY (a schema-driven constraint this script had to discover, not named
//      in the plan): crossword_entries has `unique (board_id, content_item_id)` -- a term may supply
//      AT MOST ONE entry per board. Feeding the placer every fragment of every term (not just one per
//      term) is deliberate -- it reproduces the exact candidate universe scripts/spike-crossword-
//      density.mjs already measured 43.5% density / 28-of-30-placed against on this exact deck, and
//      restricting to one fragment per term BEFORE placement would silently regress that measured
//      result. So the constraint is enforced AFTER placement instead: entries are attributed in the
//      placer's own placement order, and if a term's fragment gets placed a second time after that
//      term already has an entry, the SECOND placement is excluded (reason
//      'term-already-has-an-entry'), not written, and reported -- never silently dropped, per the
//      "orphaned/excluded fragments always get a reason" requirement.
//
// --dry-run is the default (same convention as import-terms.mjs / author-connections-boards.mjs): it
// resolves everything, mints clues for every collision-free entry, prints/writes the full reviewable
// plan, and writes nothing to the database. --commit is the only way to write, and refuses the whole
// run (exit non-zero, nothing written) if any collision remains unresolved or any entry's clue is
// still `needs_review` -- validate everything, then write, or write nothing.
//
// Usage:
//   node scripts/author-crossword-boards.mjs --source-id 1e023f0245ff97a2f72c0ce5 [--dry-run]
//   node scripts/author-crossword-boards.mjs --source-id 1e023f0245ff97a2f72c0ce5 \
//     --review-file spike-data/crossword-board-1e023f0245ff97a2f72c0ce5.json --commit
//   node scripts/author-crossword-boards.mjs --source-id 1e023f0245ff97a2f72c0ce5 --auto-resolve --commit
//   node scripts/author-crossword-boards.mjs --source-id <id> --out <path> [--provider openai]
//     [--model gpt-5-mini] [--restarts 100] [--min-len 3] [--max-len 10]

import { readFileSync, writeFileSync } from 'node:fs'
import { neon } from '@neondatabase/serverless'
import { loadEnv, createClient } from './lib/llm-client.mjs'
import {
  buildPlacementPlan, applyReviewFile, autoResolveCollisions, assignOrdinals, mintClues, boardRowsFor,
} from './lib/crossword-author.mjs'

loadEnv()

const USAGE =
  'Usage: node scripts/author-crossword-boards.mjs --source-id <id> [--dry-run|--commit] ' +
  '[--out f.json] [--review-file f.json | --auto-resolve] [--provider openai] [--model M] ' +
  '[--restarts 100] [--min-len 3] [--max-len 10]'
const die = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(1) }
const flag = (name, fallback = null) => {
  const i = process.argv.indexOf(name)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  if (!v || v.startsWith('--')) die(`${name} needs a value.`)
  return v
}

const sourceId = flag('--source-id')
if (!sourceId) die('--source-id is required (a real content_items.source_id -- the board unit).')
const COMMIT = process.argv.includes('--commit')
const DRY_RUN_FLAG = process.argv.includes('--dry-run')
if (COMMIT && DRY_RUN_FLAG) die('--dry-run and --commit are mutually exclusive.')
const DRY_RUN = !COMMIT // dry-run is the default; --commit is the only way to write

const outPath = flag('--out', `spike-data/crossword-board-${sourceId}.json`)
const reviewFilePath = flag('--review-file')
const AUTO_RESOLVE = process.argv.includes('--auto-resolve')
if (AUTO_RESOLVE && reviewFilePath) die('--auto-resolve and --review-file are mutually exclusive.')
const provider = flag('--provider', 'openai')
const modelFlag = flag('--model')
const restarts = Number(flag('--restarts', 100))
const minLen = Number(flag('--min-len', 3))
const maxLen = Number(flag('--max-len', 10))

const DB = process.env.DATABASE_URL
if (!DB) die('Missing DATABASE_URL.')
const sql = neon(DB)

console.log(`Authoring a crossword board for source_id "${sourceId}"${DRY_RUN ? ' (dry run)' : ' (COMMIT)'}...\n`)

// --- 1. load live term_definition rows for this source_id (read-only) ---
const rows = await sql`
  select id, term, clue, page, subject
  from content_items
  where kind = 'term_definition' and retired_at is null and source_id = ${sourceId}
  order by id
`
if (rows.length === 0) die(`No live term_definition rows for source_id "${sourceId}".`)
const subject = rows[0].subject
for (const r of rows) {
  if (r.subject !== subject) {
    die(`content_items rows for source_id "${sourceId}" span more than one subject ` +
      `("${subject}" and "${r.subject}") -- refusing to guess which one a crossword_boards row should carry.`)
  }
}
const rowsById = new Map(rows.map((r) => [r.id, r]))
console.log(`${rows.length} live term_definition row(s) for source_id "${sourceId}" (subject "${subject}").\n`)

// --- 1b. resolve the course this source belongs to -- crossword_boards.course_id (db/030) is the
//         real scoping key serving filters on, not `subject` (the sanitised join code, collision-
//         prone across two courses with different join codes -- see db/030's own header). Refuse
//         loudly rather than insert a board with course_id NULL: that migration's header names NULL
//         here as exactly the state that makes a board invisible once serving filters on it.
const [sourceRow] = await sql`select course_id from sources where id = ${sourceId}`
if (!sourceRow) die(`No \`sources\` row for source_id "${sourceId}" -- cannot resolve a course_id.`)
const courseId = sourceRow.course_id
if (courseId == null) {
  die(`source_id "${sourceId}" has no course_id -- refusing to author a crossword board with no ` +
    `course to scope it to (db/030). Backfill sources.course_id for this source before authoring.`)
}
console.log(`Resolved course_id "${courseId}" for source_id "${sourceId}".\n`)

// --- 2-4. fragment extraction, seeded placement, and attribution -- lifted verbatim into
//          scripts/lib/crossword-author.mjs's buildPlacementPlan (see that module for the FRAGMENT
//          COLLISION / TERM-ALREADY-HAS-AN-ENTRY decorating rules, unchanged from before). die() is
//          not callable from a pure module, so buildPlacementPlan throws and this catches. ---
let plan
try {
  plan = buildPlacementPlan({ rows, minLen, maxLen, restarts, log: console.log })
} catch (err) {
  die(err.message)
}

// --- 5. resolve collisions -- exactly one of two paths (the mutual-exclusivity check on
//        --auto-resolve/--review-file above guarantees never both), at the SAME position in the
//        sequence either way: after attribution (step 4), before ordinal assignment (step 6). That
//        placement is load-bearing -- see DECISIONS.md "Crossword fragment collisions may be
//        resolved automatically" -- coordinates, ordinals and the content-derived boardId must come
//        out identical down both paths. Reading a --review-file (fs) and validating its sourceId
//        (die()) stay here; the merge logic itself is scripts/lib/crossword-author.mjs's
//        applyReviewFile / autoResolveCollisions. ---
let reviewedEntryByItemId = new Map()
if (reviewFilePath) {
  let review
  try {
    review = JSON.parse(readFileSync(reviewFilePath, 'utf8'))
  } catch (err) {
    die(`Could not read/parse --review-file ${reviewFilePath}: ${err.message}`)
  }
  if (review.sourceId !== sourceId) {
    die(`--review-file ${reviewFilePath} was authored for source_id "${review.sourceId}", not "${sourceId}" -- refusing to mix boards.`)
  }
  reviewedEntryByItemId = applyReviewFile(plan, review, { log: console.log })
} else if (AUTO_RESOLVE) {
  autoResolveCollisions(plan, { log: console.log })
}

// --- 6. assign stable ordinals -- reading order (top-to-bottom, left-to-right; 'H' before 'V' at a
//        shared start cell), not placement/restart order, so ordinals don't reshuffle across re-runs
//        that only change which collisions are resolved. ---
assignOrdinals(plan.resolvedEntries)

// --- 7. mint a fragment-specific clue for every resolved entry (collision-free, human-resolved, or
//        auto-resolved) -- scripts/lib/crossword-author.mjs's mintClues, "screen before write" as
//        before: status "ok" | "needs_review", reused mechanical backstops, never straight to DB.
//        The model client is constructed lazily (only if a clue actually needs minting -- e.g. never
//        for a run where everything carries forward from --review-file) and injected, never built
//        inside the pure module. ---
let client = null
const ensureClient = () => { if (!client) client = createClient(provider, { model: modelFlag }); return client }
await mintClues({
  entries: plan.resolvedEntries,
  rowsById,
  rowFragsById: plan.rowFragsById,
  generateJSON: (args) => ensureClient().generateJSON(args),
  reviewedEntryByItemId,
  log: console.log,
})

// --- 8. board id (natural key: source_id + sorted resolved content_item_ids) plus the plain
//        board/entry rows this script's own SQL below inserts -- scripts/lib/crossword-author.mjs's
//        boardRowsFor, no SQL inside it. ---
const { board, entries: boardEntries } = boardRowsFor({
  sourceId, subject, width: plan.width, height: plan.height, resolvedEntries: plan.resolvedEntries,
})
const boardId = board.id

// --- 9. write the reviewable JSON -- always, both dry-run and commit, so --out reflects this
//        invocation's resolved state (mirrors author-connections-boards.mjs's "print the plan" step,
//        and mint-connections-tiles.mjs writing --out unconditionally). ---
const outData = {
  sourceId, subject, boardId, width: plan.width, height: plan.height,
  generatedAt: new Date().toISOString(),
  restarts, minLen, maxLen,
  entries: plan.resolvedEntries.map((e) => ({
    ordinal: e.ordinal, contentItemId: e.contentItemId, term: e.term, fragment: e.fragment,
    x: e.x, y: e.y, direction: e.direction, clue: e.clue, clueStatus: e.clueStatus, clueReason: e.clueReason,
    // Only present for an entry --auto-resolve resolved (JSON.stringify drops an undefined
    // property entirely, so the default/--review-file path's JSON is byte-for-byte unchanged).
    resolution: e.resolution,
  })),
  collisions: plan.collisions,
  excluded: plan.excluded,
}
writeFileSync(outPath, JSON.stringify(outData, null, 2))
console.log(`Wrote ${outPath}.`)

console.log(`\n=== ${sourceId} -> crossword_boards.id ${boardId} (subject "${subject}") ===`)
console.log(`  grid: ${plan.width}x${plan.height}, ${plan.resolvedEntries.length} entr(y/ies), ${plan.collisions.length} collision(s) pending, ${plan.excluded.length} excluded.`)

// --- 10. --dry-run stops here. ---
if (DRY_RUN) {
  console.log('\nDRY RUN -- nothing written. Resolve any collisions/needs_review clues in the JSON above, ' +
    `re-run with --review-file ${outPath}, then pass --commit.`)
  process.exit(0)
}

// --- 11. --commit gate: refuse the WHOLE run (write nothing) if any collision remains unresolved or
//         any entry's clue is not "ok" -- validate everything, then write, or write nothing. ---
const problems = []
for (const c of plan.collisions) problems.push(`fragment "${c.fragment}" @ (${c.x},${c.y}) ${c.direction} is an unresolved collision among: ${c.claimants.map((cl) => cl.term).join(', ')}`)
for (const e of plan.resolvedEntries) if (e.clueStatus !== 'ok') problems.push(`entry "${e.fragment}" (${e.term}) has clueStatus "${e.clueStatus}": ${e.clueReason}`)
if (problems.length) {
  console.error(`\n--commit refused -- ${problems.length} problem(s) remain, nothing written:`)
  for (const p of problems) console.error(`  - ${p}`)
  console.error(`\nResolve these in ${outPath} (or the --review-file you passed) and re-run.`)
  process.exit(2)
}

// --- 12. write: crossword_boards + crossword_entries, one transaction (real atomicity over Neon's
//         HTTP driver, same mechanism author-connections-boards.mjs uses). ---
const queries = []
queries.push(sql`
  insert into crossword_boards (id, subject, source_id, width, height, course_id)
  values (${boardId}, ${board.subject}, ${board.sourceId}, ${board.width}, ${board.height}, ${courseId})
  on conflict (id) do update set subject = excluded.subject, source_id = excluded.source_id, width = excluded.width, height = excluded.height, course_id = excluded.course_id
`)
for (const e of boardEntries) {
  queries.push(sql`
    insert into crossword_entries (board_id, content_item_id, fragment, x, y, direction, ordinal, clue)
    values (${boardId}, ${e.contentItemId}, ${e.fragment}, ${e.x}, ${e.y}, ${e.direction}, ${e.ordinal}, ${e.clue})
    on conflict (board_id, ordinal) do update set
      content_item_id = excluded.content_item_id, fragment = excluded.fragment,
      x = excluded.x, y = excluded.y, direction = excluded.direction, clue = excluded.clue
  `)
}
await sql.transaction(queries)
console.log(`\nCommitted: 1 board, ${boardEntries.length} entr(y/ies), in one transaction.`)

// --- 13. post-write verification, using db/013's own two documented read-only queries, scoped to
//         this board -- log-and-flag on a violation (already committed, so flag for investigation
//         rather than attempt a rollback, matching author-connections-boards.mjs's posture). ---
// CAUGHT AT RUNTIME, TWO BUGS (first real --commit against live Neon; db/013's own
// header comment carried the identical query, unexecuted until now):
//   1. "cells" never selected x/y/direction at all, so the "expanded" CTE's
//      reference to e.x/e.y didn't exist (Postgres 42703) -- the self-join against
//      a second copy of crossword_entries (aliased "d") was there ONLY to source
//      x/y/direction, and was never necessary.
//   2. Once fixed naively by pulling x/y/direction off the join partner "d", the
//      unqualified board_id/ordinal/content_item_id in the SELECT list became
//      ambiguous between "cells e" and "crossword_entries d" (Postgres 42702).
// Both are solved by adding x/y/direction to "cells" directly and dropping the
// self-join entirely -- simpler than the original design, not just qualified.
const cellConflicts = await sql`
  with cells as (
    select board_id, ordinal, content_item_id, x, y, direction,
      generate_series(0, length(fragment) - 1) as i, fragment
    from crossword_entries where board_id = ${boardId}
  ), expanded as (
    select board_id, ordinal, content_item_id,
      case when direction = 'H' then x + i else x end as cx,
      case when direction = 'H' then y else y + i end as cy,
      substr(fragment, i + 1, 1) as letter
    from cells
  )
  select cx, cy, count(distinct letter)::int as conflicting_letters
  from expanded
  group by cx, cy
  having count(distinct letter) > 1
`
const provenanceMismatches = await sql`
  select ce.ordinal, ce.fragment, ci.term
  from crossword_entries ce
  join content_items ci on ci.id = ce.content_item_id
  where ce.board_id = ${boardId} and position(upper(ce.fragment) in upper(ci.term)) = 0
`
console.log(`\nPost-write verification (expect 0 rows in each):`)
console.log(`  shared cells with conflicting letters: ${cellConflicts.length}`)
console.log(`  entries whose fragment is not a substring of its linked term: ${provenanceMismatches.length}`)
if (cellConflicts.length || provenanceMismatches.length) {
  console.error('\nPost-write verification found a violated invariant despite pre-write checks passing -- investigate before trusting this board.')
  process.exitCode = 2
}
