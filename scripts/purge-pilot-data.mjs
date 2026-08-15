// Hard purge of pilot content. DESTRUCTIVE -- no retirement, no soft delete.
//
// Run:  node --env-file=.env.local scripts/purge-pilot-data.mjs           (dry run)
//       node --env-file=.env.local scripts/purge-pilot-data.mjs --apply   (commits)
//
// This DELIBERATELY OVERRIDES the AGENTS.md rule "content items are retired,
// never deleted, because events holds a foreign key into them", on explicit
// instruction, for the pre-pilot test data only. Two things make that safe
// here and would NOT make it safe once real collection starts:
//
//   1. There is in fact no FK from events.content_item_id to content_items --
//      the rule's stated mechanism is not enforced in the database. Deleting
//      content items therefore does not error; it silently leaves
//      events.content_item_id pointing at ids that no longer resolve.
//   2. Every event row here is test traffic from 12-15 Aug 2026, so nothing of
//      research value is being orphaned.
//
// The rule still stands for real data. Do not reuse this script after the
// first real student signup without re-reading DECISIONS.md.
//
// Order matters: crossword_entries and connection_group_members FK into
// content_items, and crossword_boards into sources. All four were empty when
// this was written, but they are cleared first anyway so the script does not
// depend on that staying true. events FK into students (NO ACTION), so events
// must go before students or the delete is refused -- there is no way to drop
// students while keeping their events, which is why --with-students is a
// separate opt-in rather than part of the default purge.

import pkg from 'pg'
const { Pool } = pkg

const APPLY = process.argv.includes('--apply')
const WITH_STUDENTS = process.argv.includes('--with-students')
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

const counts = async (client) => {
  const one = async (sql) => (await client.query(sql)).rows[0].n
  return {
    content_items: await one('select count(*)::int as n from content_items'),
    sources: await one('select count(*)::int as n from sources'),
    crossword_entries: await one('select count(*)::int as n from crossword_entries'),
    crossword_boards: await one('select count(*)::int as n from crossword_boards'),
    connection_group_members: await one('select count(*)::int as n from connection_group_members'),
    connection_boards: await one('select count(*)::int as n from connection_boards'),
    students: await one('select count(*)::int as n from students'),
    events: await one('select count(*)::int as n from events'),
    events_with_item: await one(
      'select count(*)::int as n from events where content_item_id is not null'
    ),
  }
}

const client = await pool.connect()
try {
  console.log(APPLY ? '=== APPLY (will COMMIT) ===' : '=== DRY RUN (will ROLLBACK) ===')
  const before = await counts(client)
  console.log('before:', JSON.stringify(before, null, 1))

  await client.query('begin')

  for (const sql of [
    'delete from connection_board_groups',
    'delete from connection_group_members',
    'delete from connection_groups',
    'delete from connection_boards',
    'delete from crossword_entries',
    'delete from crossword_boards',
    'delete from content_items',
    'delete from sources',
  ]) {
    const r = await client.query(sql)
    console.log(String(r.rowCount).padStart(4), '<-', sql)
  }

  if (WITH_STUDENTS) {
    for (const sql of ['delete from events', 'delete from students']) {
      const r = await client.query(sql)
      console.log(String(r.rowCount).padStart(4), '<-', sql)
    }
  }

  const after = await counts(client)
  console.log('after: ', JSON.stringify(after, null, 1))

  if (!WITH_STUDENTS && (after.students !== before.students || after.events !== before.events)) {
    throw new Error('guard: without --with-students this script must not touch students or events')
  }
  if (WITH_STUDENTS && (after.students !== 0 || after.events !== 0)) {
    throw new Error('guard: --with-students given but students/events are not empty')
  }
  if (after.content_items !== 0 || after.sources !== 0) {
    throw new Error('guard: content_items/sources not fully purged')
  }

  await client.query(APPLY ? 'commit' : 'rollback')
  console.log(APPLY ? 'COMMITTED' : 'ROLLED BACK (dry run) -- re-run with --apply to commit')
} catch (e) {
  await client.query('rollback')
  console.error('FAILED, rolled back:', e.message)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
