#!/usr/bin/env node
/**
 * cleanup-vault-source.js -- retire vault-derived content for a NAMED source.
 *
 * Previously this script took no arguments, targeted EVERY source with
 * kind='vault_snapshot' in whatever database DATABASE_URL_UNPOOLED pointed at,
 * ran `DELETE FROM content_items`, and swallowed its own errors. Three separate
 * ways to lose data by reflex. All three are closed here.
 *
 * What changed, and why:
 *   1. A target is REQUIRED. No argument means no action.
 *   2. The isolation guard runs first (AGENTS.md: before any migration or
 *      generation script). A non-zero exit aborts.
 *   3. content_items are RETIRED, never deleted. `events.content_item_id` has no
 *      FK to content_items -- a delete succeeds silently and dangles every event
 *      row referencing it, and the event log is the research deliverable.
 *   4. Dry run by default. --confirm actually writes.
 *   5. A Connections group is only removed when EVERY member belongs to the
 *      targeted sources. A mixed-source group is reported and left alone.
 *   6. Failures exit non-zero.
 *
 *   node --env-file=.env.local scripts/cleanup-vault-source.js --source-id=<uuid>
 *   node --env-file=.env.local scripts/cleanup-vault-source.js --source-id=<uuid> --confirm
 *   node --env-file=.env.local scripts/cleanup-vault-source.js --all-vault --confirm
 */
const { Pool } = require('pg')
const { execFileSync } = require('node:child_process')
const path = require('node:path')

const argv = process.argv.slice(2)
const arg = name => {
  const hit = argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : null
}
const has = name => argv.includes(`--${name}`)

const sourceId = arg('source-id')
const allVault = has('all-vault')
const confirm = has('confirm')
// db/009 keeps retired_reason a small allowlist, not free text, so the column stays
// analyzable in SQL (`group by retired_reason`) for the paper. Validate here rather than
// letting the DB check constraint fail at COMMIT after all the work is done.
const RETIRED_REASONS = ['chart-title-term', 'superseded', 'under-determined', 'trivia', 'pre-pilot-reset', 'corrected']
const reason = arg('reason') || 'superseded'

function usage(msg) {
  console.error(`\n${msg}\n`)
  console.error('Usage:')
  console.error('  node --env-file=.env.local scripts/cleanup-vault-source.js --source-id=<uuid> [--confirm]')
  console.error('  node --env-file=.env.local scripts/cleanup-vault-source.js --all-vault [--confirm]')
  console.error('\nWithout --confirm this is a dry run and writes nothing.')
  process.exit(2)
}

if (!sourceId && !allVault) usage('Refusing to run: no target. Pass --source-id=<uuid> or --all-vault.')
if (sourceId && allVault) usage('Pass either --source-id or --all-vault, not both.')
if (!RETIRED_REASONS.includes(reason)) {
  usage(`--reason must be one of: ${RETIRED_REASONS.join(', ')} (db/009 allowlist). Got "${reason}".`)
}

// ---- 1. isolation guard, before anything touches the database --------------
try {
  const out = execFileSync(process.execPath, [path.join(__dirname, 'check-isolation.mjs')], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env
  })
  process.stdout.write(out)
} catch (e) {
  process.stdout.write(e.stdout || '')
  process.stderr.write(e.stderr || '')
  console.error('\nAborting: isolation check failed. Nothing was touched.')
  process.exit(1)
}

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
if (!connectionString) { console.error('No DATABASE_URL_UNPOOLED or DATABASE_URL in the environment.'); process.exit(1) }
const pool = new Pool({ connectionString })

async function run() {
  const client = await pool.connect()
  try {
    // ---- 2. resolve the target sources -------------------------------------
    const { rows: sources } = sourceId
      ? await client.query(`select id, subject, filename, kind from sources where id = $1`, [sourceId])
      : await client.query(`select id, subject, filename, kind from sources where kind = 'vault_snapshot'`)

    if (sources.length === 0) { console.log('\nNo matching source. Nothing to do.'); return }
    const ids = sources.map(s => s.id)

    console.log(`\nTarget sources (${sources.length}):`)
    for (const s of sources) console.log(`  ${s.id}  ${s.kind}  ${s.filename ?? '(no filename)'}`)

    // ---- 3. count what would change ----------------------------------------
    const one = async (sql, params) => (await client.query(sql, params)).rows[0]

    const items = await one(
      `select count(*)::int total, count(*) filter (where retired_at is null)::int live
         from content_items where source_id = any($1)`, [ids])
    const events = await one(
      `select count(*)::int n from events
        where content_item_id in (select id from content_items where source_id = any($1))`, [ids])
    const cw = await one(
      `select count(*)::int n from crossword_boards where source_id = any($1)`, [ids])

    // A group is removable only when EVERY member comes from the targeted sources.
    const { rows: groups } = await client.query(
      `select g.group_id,
              count(*)::int total,
              count(*) filter (
                where g.content_item_id in (select id from content_items where source_id = any($1))
              )::int mine
         from connection_group_members g
        where g.group_id in (
                select group_id from connection_group_members
                 where content_item_id in (select id from content_items where source_id = any($1)))
        group by g.group_id`, [ids])
    const whollyMine = groups.filter(g => g.total === g.mine).map(g => g.group_id)
    const mixed = groups.filter(g => g.total !== g.mine)

    console.log(`\nWould change:`)
    console.log(`  content_items    ${items.live} live of ${items.total}  -> RETIRED (never deleted)`)
    console.log(`  events referencing them: ${events.n}  (preserved -- this is why items are retired)`)
    console.log(`  crossword_boards ${cw.n}  -> deleted (regenerable, no event references)`)
    console.log(`  connection groups wholly from these sources: ${whollyMine.length}  -> deleted`)
    if (mixed.length) {
      console.log(`  connection groups with members from OTHER sources: ${mixed.length}  -> LEFT ALONE`)
      for (const g of mixed) console.log(`      ${g.group_id}  (${g.mine}/${g.total} members are ours)`)
    }
    console.log(`  sources          ${ids.length}  -> row kept as-is, content retired`)

    if (!confirm) {
      console.log('\nDry run. Nothing was written. Re-run with --confirm to apply.')
      return
    }

    // ---- 4. apply, in one transaction --------------------------------------
    await client.query('BEGIN')

    await client.query(
      `delete from crossword_entries
        where board_id in (select id from crossword_boards where source_id = any($1))`, [ids])
    await client.query(`delete from crossword_boards where source_id = any($1)`, [ids])

    if (whollyMine.length) {
      await client.query(`delete from connection_board_groups where group_id = any($1)`, [whollyMine])
      await client.query(`delete from connection_group_members where group_id = any($1)`, [whollyMine])
      await client.query(`delete from connection_groups where id = any($1)`, [whollyMine])
    }

    // RETIRE, never DELETE -- events.content_item_id would otherwise dangle.
    const retired = await client.query(
      `update content_items set retired_at = now(), retired_reason = $2
        where source_id = any($1) and retired_at is null`, [ids, reason])

    // sources.status is constrained to pending|processing|ready|failed (no 'retired'), and
    // there is no retired_at on sources. The row is kept as-is so historical events stay
    // resolvable; only its content is retired. Record why in processing_message.
    await client.query(
      `update sources set processing_message = $2 where id = any($1)`,
      [ids, `content retired (${reason})`])

    await client.query('COMMIT')
    console.log(`\nDone. Retired ${retired.rowCount} content_items, removed ${whollyMine.length} connection group(s), ${cw.n} crossword board(s).`)
    console.log('Source rows kept unchanged, so historical events stay resolvable.')
  } catch (e) {
    try { await client.query('ROLLBACK') } catch {}
    console.error('\nFAILED, rolled back:', e.message)
    process.exitCode = 1
  } finally {
    client.release()
    await pool.end()
  }
}

run()
