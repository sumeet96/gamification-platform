#!/usr/bin/env node
// Triggers POST /boards on the deployed compute function and waits for the outcome.
//
//   node --env-file=.env.local scripts/trigger-boards.mjs <sourceId> [crossword|connections|both]
//
// Why this exists rather than a raw curl: /boards is fire-and-forget, so curl returns
// {success:true} immediately and tells you nothing about whether boards were actually built.
// The real outcome lands in sources.games_status / games_report seconds to minutes later, and on
// 6 Sep 2026 an operator read a 200 from a *different* route as evidence the build had run. This
// polls the row and prints the report.
//
// It also refuses to fire at the pilot. `/boards` composes content that students are served, and
// a mis-pointed .env is the documented failure mode on this project (see
// docs/architecture/vault-branch-isolation.md). Same spirit as scripts/check-isolation.mjs, which
// you should still run first -- this guard is a backstop, not a replacement.
//
// APPROVAL PRECONDITION: buildBoards' crossword query requires `reviewed_at is not null`
// (neon-functions/content-processor.ts). With nothing approved it legitimately builds nothing and
// that is not a bug -- check the approved count before reading a null result as a failure.

import { neon } from '@neondatabase/serverless'

const [sourceId, stageArg] = process.argv.slice(2)
const stage = stageArg ?? 'both'

if (!sourceId) {
  console.error('usage: node --env-file=.env.local scripts/trigger-boards.mjs <sourceId> [crossword|connections|both]')
  process.exit(1)
}
if (!['crossword', 'connections', 'both'].includes(stage)) {
  console.error(`stage must be crossword, connections or both -- got "${stage}"`)
  process.exit(1)
}

const url = process.env.CONTENTPROCESSOR_URL
const token = process.env.CONTENTPROCESSOR_TOKEN
const dbUrl = process.env.DATABASE_URL
const neonBranch = process.env.NEON_BRANCH ?? '(unset)'

if (!url || !token || !dbUrl) {
  console.error('CONTENTPROCESSOR_URL, CONTENTPROCESSOR_TOKEN and DATABASE_URL must all be set.')
  process.exit(1)
}

// Backstop against firing at the pilot. `main` is the pilot's Neon branch (PILOT_DB in
// check-isolation.mjs); anything else is a development branch.
if (neonBranch === 'main') {
  console.error(`REFUSING: NEON_BRANCH is "main" -- that is the PILOT database.
  Building boards there changes what students are served. Use the vault worktree's own .env.local.`)
  process.exit(1)
}

const sql = neon(dbUrl)

const before = (await sql`select games_status, games_built_at from sources where id = ${sourceId}`)[0]
if (!before) {
  console.error(`No source ${sourceId} on Neon branch "${neonBranch}".`)
  process.exit(1)
}

const approved = (await sql`
  select count(*)::int n from content_items
   where source_id = ${sourceId} and retired_at is null and reviewed_at is not null
     and kind = 'term_definition' and (page is not null or locator is not null)`)[0].n
console.log(`neon branch     : ${neonBranch}`)
console.log(`source          : ${sourceId}`)
console.log(`games_status now: ${before.games_status ?? '(null -- never attempted)'}`)
console.log(`crossword-eligible approved terms: ${approved}`)
if (approved === 0) {
  console.log('  NOTE: zero approved terms with provenance. The crossword stage will legitimately')
  console.log('  build nothing -- that is the approval gate, not a failure.')
}

const res = await fetch(new URL('/boards', url), {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ sourceId, stage }),
  signal: AbortSignal.timeout(60_000),
})
const body = await res.text()
console.log(`\nPOST /boards -> ${res.status} ${body}`)
if (!res.ok) process.exit(1)

// Fire-and-forget: the 200 above only means the lease was claimed. Poll the row for the verdict.
const deadline = Date.now() + 10 * 60_000
let last = null
while (Date.now() < deadline) {
  await new Promise(r => setTimeout(r, 5_000))
  const row = (await sql`select games_status, games_report from sources where id = ${sourceId}`)[0]
  if (row.games_status !== last) {
    last = row.games_status
    console.log(`  [${new Date().toISOString().slice(11, 19)}] games_status = ${last}`)
  }
  if (row.games_status === 'ready' || row.games_status === 'failed') {
    console.log(`\nfinal games_status: ${row.games_status}`)
    if (row.games_report) console.log('games_report:', JSON.stringify(row.games_report, null, 2).slice(0, 2000))
    const counts = await sql`
      select 'crossword_boards' k, count(*)::int n from crossword_boards
      union all select 'crossword_entries', count(*)::int from crossword_entries
      union all select 'connection_boards', count(*)::int from connection_boards
      union all select 'connection_groups', count(*)::int from connection_groups`
    console.log('\nboards now:')
    for (const c of counts) console.log(`  ${c.k.padEnd(20)} ${c.n}`)
    process.exit(row.games_status === 'failed' ? 1 : 0)
  }
}
console.error('\nTimed out after 10 minutes with games_status =', last)
process.exit(1)
