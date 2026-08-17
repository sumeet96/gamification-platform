#!/usr/bin/env node
// Increment 4 of the "one upload -> all six game tiles" plan -- proposes Connections DRAFT groups
// from the live term_definition bank instead of the deck PDF (DECISIONS.md "Connections groups are
// proposed from `content_items`, not from the PDF, 17 Aug 2026"). Writes to the SAME four tables
// scripts/author-connections-boards.mjs writes -- connection_groups / connection_group_members --
// but deliberately writes NO connection_board_groups row: unlinked-to-any-board is what makes a
// connection_groups row a DRAFT rather than a served group (see that file's own header and the
// `select ... where not exists (select 1 from connection_board_groups ...)` draft query in the plan
// doc). Nothing here changes author-connections-boards.mjs's behaviour -- it is untouched by this
// script and still the only place a board (a board LINKS 4 groups) gets written.
//
// --dry-run is the default (same convention as import-terms.mjs / author-connections-boards.mjs /
// author-crossword-boards.mjs): resolves candidates, calls the model, validates every returned
// group, prints/writes the full reviewable plan, and writes nothing. --commit is the only way to
// write.
//
// Usage:
//   node scripts/propose-connections-groups.mjs --course-id 8 [--dry-run]
//   node scripts/propose-connections-groups.mjs --subject DT-2026 --commit
//   node scripts/propose-connections-groups.mjs --course-id 8 --provider openai --model gpt-5-mini --out f.json

import { writeFileSync } from 'node:fs'
import { neon } from '@neondatabase/serverless'
import { loadEnv, createClient } from './lib/llm-client.mjs'
import { buildProposalPrompt, PROPOSAL_SCHEMA, validateProposedGroup, computeDraftGroupId } from './lib/connections-propose.mjs'

loadEnv()

const USAGE =
  'Usage: node scripts/propose-connections-groups.mjs (--course-id <id> | --subject <s>) ' +
  '[--dry-run|--commit] [--out f.json] [--provider openai] [--model M]'
const die = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(1) }
const flag = (name, fallback = null) => {
  const i = process.argv.indexOf(name)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  if (!v || v.startsWith('--')) die(`${name} needs a value.`)
  return v
}

const courseIdArg = flag('--course-id')
let subject = flag('--subject')
if (!courseIdArg && !subject) die('Provide --course-id or --subject to scope candidates.')
const COMMIT = process.argv.includes('--commit')
const DRY_RUN_FLAG = process.argv.includes('--dry-run')
if (COMMIT && DRY_RUN_FLAG) die('--dry-run and --commit are mutually exclusive.')
const DRY_RUN = !COMMIT // dry-run is the default; --commit is the only way to write

const provider = flag('--provider', 'openai')
const modelFlag = flag('--model')

const DB = process.env.DATABASE_URL
if (!DB) die('Missing DATABASE_URL.')
const sql = neon(DB)

// --- 1. resolve scope: a course id resolves to its join_code-derived subject (same sanitisation as
//        app/instructor/courses/[id]/upload-actions.ts's createUploadSession, since content_items /
//        sources.subject IS that sanitised join_code, not the raw one) unless --subject overrides it. ---
let courseId = null
if (courseIdArg) {
  courseId = Number(courseIdArg)
  if (!Number.isInteger(courseId)) die('--course-id must be an integer.')
  const courseRows = await sql`select id, join_code from courses where id = ${courseId}`
  if (courseRows.length === 0) die(`No course with id ${courseId}.`)
  if (!subject) subject = courseRows[0].join_code.replace(/[^a-zA-Z0-9_-]/g, '')
}
console.log(`Proposing Connections groups for ${courseId ? `course ${courseId} (subject "${subject}")` : `subject "${subject}"`}${DRY_RUN ? ' (dry run)' : ' (COMMIT)'}...\n`)

// --- 2. candidate terms. COURSE-scoped, not source-scoped -- a single deck can carry as few as 9
//        terms (Session 2) and a board needs 16, so candidates must span the whole course. Joins
//        sources and scopes by sources.course_id, falling back to `subject` for a source row with no
//        course_id (the CLI content pipeline inserts those, db/027's header) -- so CLI-authored
//        content in the same subject is still a candidate even though it carries no course_id to
//        join on. `recipe is distinct from 'connections-tile-v1'` excludes rows already minted
//        specifically as Connections tiles under a loosened provenance-only clue bar (same exclusion
//        app/api/match/board/route.ts:105-120 applies, for the same reason: those clues don't
//        distinguish a term from its group-mates well enough to found a NEW group on). ---
const candidateRows = courseId
  ? await sql`
      select ci.id, ci.term, ci.clue
      from content_items ci
      join sources s on s.id = ci.source_id
      where ci.kind = 'term_definition'
        and ci.retired_at is null
        and ci.term is not null and trim(ci.term) <> ''
        and ci.clue is not null and trim(ci.clue) <> ''
        and ci.recipe is distinct from 'connections-tile-v1'
        and (s.course_id = ${courseId} or (s.course_id is null and ci.subject = ${subject}))
      order by ci.id
    `
  : await sql`
      select id, term, clue
      from content_items
      where kind = 'term_definition'
        and retired_at is null
        and term is not null and trim(term) <> ''
        and clue is not null and trim(clue) <> ''
        and recipe is distinct from 'connections-tile-v1'
        and subject = ${subject}
      order by id
    `
console.log(`${candidateRows.length} candidate term_definition row(s) found.`)

// --- 3. exclude ambiguous terms -- a tile that cannot resolve to exactly one live row (per the
//        same lower(trim(term)) rule author-connections-boards.mjs resolves against) is unusable,
//        so it must never reach the model as a candidate in the first place. ---
const keyCounts = new Map()
for (const r of candidateRows) {
  const key = r.term.trim().toLowerCase()
  keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
}
const ambiguousKeys = new Set([...keyCounts].filter(([, c]) => c > 1).map(([k]) => k))
const usableRows = candidateRows.filter((r) => !ambiguousKeys.has(r.term.trim().toLowerCase()))
const ambiguousExcludedCount = candidateRows.length - usableRows.length
console.log(`${ambiguousKeys.size} distinct term(s) are ambiguous (resolve to >1 live row in this scope) -- ` +
  `${ambiguousExcludedCount} row(s) excluded: ${[...ambiguousKeys].join(', ') || '(none)'}`)
console.log(`${usableRows.length} usable candidate term(s) remain.\n`)

if (usableRows.length < 4) die(`Only ${usableRows.length} usable candidate term(s) -- need at least 4 to propose a single group.`)

const terms = usableRows.map((r, index) => ({ index, term: r.term, clue: r.clue }))
const termsByIndex = new Map(terms.map((t) => [t.index, t]))
const idByIndex = new Map(usableRows.map((r, index) => [index, r.id]))

// --- 4. call the model. ref: null -- there is no PDF in this path, grounding is the term/clue list
//        already in the prompt (same shape as crossword-author.mjs's clue-minting pass and
//        mint-connections-tiles.mjs before it; llm-client.mjs's ref:null branch on both providers is
//        what makes this legal, fixed for Gemini in commit a52dd15). ---
const client = createClient(provider, { model: modelFlag })
const prompt = buildProposalPrompt({ subject, terms })
const { data, usage } = await client.generateJSON({ ref: null, prompt, schema: PROPOSAL_SCHEMA })
const proposedGroups = data.groups ?? []
console.log(`Model (${client.provider}/${client.model}) proposed ${proposedGroups.length} group(s). ` +
  `Tokens: ${usage.in ?? 0} in, ${usage.out ?? 0} out.\n`)

// --- 5. validate every proposed group -- structural checks only, no DB round trip needed (every
//        member is already a resolved live row by construction, since it came from `terms`). ---
const surviving = []
const rejected = []
for (const g of proposedGroups) {
  const problems = validateProposedGroup(g, termsByIndex)
  if (problems.length) {
    rejected.push({ group: g, problems })
    continue
  }
  const memberContentItemIds = g.member_indices.map((i) => idByIndex.get(i))
  const sortedContentItemIds = [...memberContentItemIds].sort()
  surviving.push({
    label: g.label,
    relationType: g.relation_type,
    members: g.member_indices.map((i) => ({ index: i, term: termsByIndex.get(i).term, contentItemId: idByIndex.get(i) })),
    groupId: computeDraftGroupId(subject, sortedContentItemIds),
    sortedContentItemIds,
  })
}

console.log(`=== ${surviving.length} group(s) passed validation, ${rejected.length} rejected ===\n`)
for (const s of surviving) {
  console.log(`  [${s.relationType}] "${s.label}" -> connection_groups.id ${s.groupId}`)
  for (const m of s.members) console.log(`      - ${m.term.padEnd(32)} -> ${m.contentItemId}`)
}
if (rejected.length) {
  console.log(`\n--- rejected ---`)
  for (const r of rejected) {
    console.log(`  "${r.group?.label ?? '(no label)'}" (${(r.group?.member_indices ?? []).join(',')}):`)
    for (const p of r.problems) console.log(`      - ${p}`)
  }
}

// --- 6. write the reviewable JSON artifact -- ALWAYS, both dry-run and commit, BEFORE any write
//        gate (same convention as author-crossword-boards.mjs step 9). ---
const outPath = flag('--out', `spike-data/connections-propose-${subject}.json`)
const outData = {
  subject, courseId, generatedAt: new Date().toISOString(),
  provider: client.provider, model: client.model,
  candidateCount: candidateRows.length, ambiguousExcludedCount, usableCount: usableRows.length,
  ambiguousTerms: [...ambiguousKeys],
  proposedCount: proposedGroups.length,
  surviving: surviving.map((s) => ({
    groupId: s.groupId, label: s.label, relationType: s.relationType,
    members: s.members, sortedContentItemIds: s.sortedContentItemIds,
  })),
  rejected: rejected.map((r) => ({ group: r.group, problems: r.problems })),
}
writeFileSync(outPath, JSON.stringify(outData, null, 2))
console.log(`\nWrote ${outPath}.`)

// --- 7. --dry-run stops here. ---
if (DRY_RUN) {
  console.log('\nDRY RUN -- nothing written. Pass --commit to write the surviving groups as drafts.')
  process.exit(0)
}

if (surviving.length === 0) {
  console.log('\nNothing survived validation -- nothing to commit.')
  process.exit(0)
}

// --- 8. write: connection_groups + connection_group_members ONLY, one transaction. Deliberately NO
//        connection_board_groups row -- that is what makes each of these a DRAFT (see the plan doc's
//        `select ... where not exists (select 1 from connection_board_groups where group_id = cg.id)`
//        draft query). Upsert on the deterministic id, same on-conflict shape
//        author-connections-boards.mjs uses, so re-proposing after the next upload updates the same
//        row instead of duplicating it. Member ordinal follows sortedContentItemIds order (the same
//        order the id was derived from) rather than the model's member_indices order, so the ordinal
//        assignment is itself deterministic and stable across re-proposals of the same member set. ---
const queries = []
for (const s of surviving) {
  queries.push(sql`
    insert into connection_groups (id, subject, label) values (${s.groupId}, ${subject}, ${s.label})
    on conflict (id) do update set label = excluded.label
  `)
  s.sortedContentItemIds.forEach((contentItemId, ordinal) => {
    queries.push(sql`
      insert into connection_group_members (group_id, content_item_id, ordinal)
      values (${s.groupId}, ${contentItemId}, ${ordinal})
      on conflict (group_id, ordinal) do update set content_item_id = excluded.content_item_id
    `)
  })
}
await sql.transaction(queries)
console.log(`\nCommitted: ${surviving.length} draft group(s), ${surviving.length * 4} member row(s), in one transaction.`)

// --- 9. verify, using db/011's own documented read-only queries, scoped to the groups just written. ---
const groupIds = surviving.map((s) => s.groupId)
const badGroupCounts = await sql`
  select group_id, count(*)::int as member_count from connection_group_members
  where group_id = any(${groupIds})
  group by group_id having count(*) <> 4
`
console.log(`\nPost-write verification (expect 0 rows): groups with != 4 members: ${badGroupCounts.length}`)
if (badGroupCounts.length) {
  console.error('\nPost-write verification found a violated invariant despite pre-write checks passing -- investigate before trusting this write.')
  process.exitCode = 2
}
