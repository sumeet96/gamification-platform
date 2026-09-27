#!/usr/bin/env node
// Actual-function trigger probe against the isolated two-arm verification DB.
// It creates only transaction-local synthetic-schema fixtures and rolls them
// back. Public artifact rows and triggers are never modified or disabled.
//
// Before migration 053 (expected red reproduction):
//   node --env-file=.env.two-arm-verify \
//     scripts/verify-release-authoring-trigger.mjs --expect-current-bug
// After migration 053 (required green verification):
//   node --env-file=.env.two-arm-verify \
//     scripts/verify-release-authoring-trigger.mjs
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Client } from 'pg'

const expectedBranchId = 'br-falling-leaf-axroefoc'
const expectedBranchName = 'two-arm-release-verify'
const expectedHost = 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech'
const connectionString = process.env.DATABASE_URL
const expectCurrentBug = process.argv.includes('--expect-current-bug')

assert.ok(connectionString, 'DATABASE_URL is required')
assert.equal(new URL(connectionString).hostname, expectedHost,
  'Refusing to probe outside the isolated direct verification host')
assert.equal(process.env.NEON_BRANCH, expectedBranchName,
  'Refusing to probe outside the isolated verification branch')

const client = new Client({ connectionString })
const schemaName = `release_authoring_probe_${randomUUID().replaceAll('-', '')}`
const quotedSchema = `"${schemaName}"`
const report = {
  branchId: null,
  host: expectedHost,
  mode: expectCurrentBug ? 'expected-red' : 'required-green',
  checks: [],
  publicCountsBefore: null,
  publicCountsAfter: null,
  rolledBack: false,
}

async function publicCounts() {
  const result = await client.query(`
    select
      (select count(*)::int from public.content_items) as content_items,
      (select count(*)::int from public.connection_group_members) as connection_group_members,
      (select count(*)::int from public.connection_board_groups) as connection_board_groups,
      (select count(*)::int from public.crossword_entries) as crossword_entries
  `)
  return result.rows[0]
}

async function expectAccepted(name, sql, params = []) {
  await client.query(sql, params)
  report.checks.push({ name, outcome: 'accepted' })
}

async function expectRejected(name, sql, params, message) {
  const savepoint = `probe_${report.checks.length}`
  await client.query(`savepoint ${savepoint}`)
  try {
    await client.query(sql, params)
    assert.fail(`${name} unexpectedly succeeded`)
  } catch (error) {
    await client.query(`rollback to savepoint ${savepoint}`)
    assert.equal(error?.code, 'P0001', `${name} must be rejected by the trigger`)
    assert.equal(error?.message, message)
    report.checks.push({ name, outcome: 'rejected', code: error.code, message: error.message })
  }
}

try {
  await client.connect()
  const metadata = await client.query(`
    select current_setting('neon.branch_id', true) as branch_id,
           current_setting('server_version') as server_version
  `)
  report.branchId = metadata.rows[0].branch_id
  report.serverVersion = metadata.rows[0].server_version
  assert.equal(report.branchId, expectedBranchId,
    'Connected database is not the authorized isolated branch')

  const deployed = await client.query(`
    select pg_get_functiondef(
      'public.enforce_release_scoped_authoring()'::regprocedure
    ) as definition
  `)
  report.deployedNestedDispatch =
    /tg_table_name = 'connection_group_members'\s+then\s+if not exists/i.test(
      deployed.rows[0].definition,
    )

  report.publicCountsBefore = await publicCounts()
  await client.query('begin')
  await client.query(`create schema ${quotedSchema}`)
  await client.query(`set local search_path to ${quotedSchema}, public`)
  await client.query(`
    create table content_items (
      id text primary key,
      content_release_id text
    );
    create table connection_groups (
      id text primary key,
      content_release_id text
    );
    create table connection_group_members (
      group_id text not null,
      content_item_id text not null
    );
    create table connection_boards (
      id text primary key,
      content_release_id text
    );
    create table connection_board_groups (
      board_id text not null,
      group_id text not null
    );
    create table crossword_boards (
      id text primary key,
      content_release_id text
    );
    create table crossword_entries (
      board_id text not null,
      content_item_id text not null
    );

    create trigger connection_group_members_release_guard
      before insert or update of group_id, content_item_id
      on connection_group_members for each row
      execute function public.enforce_release_scoped_authoring();
    create trigger connection_board_groups_release_guard
      before insert or update of board_id, group_id
      on connection_board_groups for each row
      execute function public.enforce_release_scoped_authoring();
    create trigger crossword_entries_release_guard
      before insert or update of board_id, content_item_id
      on crossword_entries for each row
      execute function public.enforce_release_scoped_authoring();

    insert into content_items (id, content_release_id) values
      ('item-a-1', 'release-a'), ('item-a-2', 'release-a'),
      ('item-b', 'release-b'), ('item-legacy-1', null),
      ('item-legacy-2', null);
    insert into connection_groups (id, content_release_id) values
      ('group-a-1', 'release-a'), ('group-a-2', 'release-a'),
      ('group-b', 'release-b'), ('group-legacy-1', null),
      ('group-legacy-2', null);
    insert into connection_boards (id, content_release_id) values
      ('connection-board-a-1', 'release-a'),
      ('connection-board-a-2', 'release-a'),
      ('connection-board-b', 'release-b'),
      ('connection-board-legacy-1', null),
      ('connection-board-legacy-2', null);
    insert into crossword_boards (id, content_release_id) values
      ('crossword-board-a-1', 'release-a'),
      ('crossword-board-a-2', 'release-a'),
      ('crossword-board-b', 'release-b'),
      ('crossword-board-legacy-1', null),
      ('crossword-board-legacy-2', null);
  `)

  if (expectCurrentBug) {
    let observed
    try {
      await client.query(`
        insert into connection_group_members (group_id, content_item_id)
        values ('group-a-1', 'item-a-1')
      `)
    } catch (error) {
      observed = error
    }
    assert.ok(observed, 'Expected the pre-053 trigger to fail its capability control')
    assert.equal(observed.code, '42703')
    assert.match(observed.message, /record "new" has no field "board_id"/i)
    report.checks.push({
      name: 'pre-053 capability reproduction',
      outcome: 'rejected-by-row-shape-bug',
      code: observed.code,
      message: observed.message,
    })
  } else {
    assert.equal(report.deployedNestedDispatch, true,
      'Migration 053 nested dispatch is not deployed')

    await expectAccepted('group member same-release insert', `
      insert into connection_group_members (group_id, content_item_id)
      values ('group-a-1', 'item-a-1')
    `)
    await expectAccepted('group member NULL-release insert', `
      insert into connection_group_members (group_id, content_item_id)
      values ('group-legacy-1', 'item-legacy-1')
    `)
    await expectAccepted('group member same-release update', `
      update connection_group_members
      set group_id = 'group-a-2', content_item_id = 'item-a-2'
      where group_id = 'group-a-1'
    `)
    await expectRejected(
      'group member cross-release update',
      `update connection_group_members set content_item_id = $1 where group_id = $2`,
      ['item-b', 'group-a-2'],
      'connection group member must come from the group content release',
    )
    await expectRejected(
      'group member missing membership',
      `insert into connection_group_members (group_id, content_item_id) values ($1, $2)`,
      ['missing-group', 'item-a-1'],
      'connection group member must come from the group content release',
    )

    await expectAccepted('connection board group same-release insert', `
      insert into connection_board_groups (board_id, group_id)
      values ('connection-board-a-1', 'group-a-1')
    `)
    await expectAccepted('connection board group NULL-release insert', `
      insert into connection_board_groups (board_id, group_id)
      values ('connection-board-legacy-1', 'group-legacy-1')
    `)
    await expectAccepted('connection board group same-release update', `
      update connection_board_groups
      set board_id = 'connection-board-a-2', group_id = 'group-a-2'
      where board_id = 'connection-board-a-1'
    `)
    await expectRejected(
      'connection board group cross-release update',
      `update connection_board_groups set group_id = $1 where board_id = $2`,
      ['group-b', 'connection-board-a-2'],
      'connection board group must come from the board content release',
    )
    await expectRejected(
      'connection board group missing membership',
      `insert into connection_board_groups (board_id, group_id) values ($1, $2)`,
      ['missing-board', 'group-a-1'],
      'connection board group must come from the board content release',
    )

    await expectAccepted('crossword entry same-release insert', `
      insert into crossword_entries (board_id, content_item_id)
      values ('crossword-board-a-1', 'item-a-1')
    `)
    await expectAccepted('crossword entry NULL-release insert', `
      insert into crossword_entries (board_id, content_item_id)
      values ('crossword-board-legacy-1', 'item-legacy-1')
    `)
    await expectAccepted('crossword entry same-release update', `
      update crossword_entries
      set board_id = 'crossword-board-a-2', content_item_id = 'item-a-2'
      where board_id = 'crossword-board-a-1'
    `)
    await expectRejected(
      'crossword entry cross-release update',
      `update crossword_entries set content_item_id = $1 where board_id = $2`,
      ['item-b', 'crossword-board-a-2'],
      'crossword entry must come from the board content release',
    )
    await expectRejected(
      'crossword entry missing membership',
      `insert into crossword_entries (board_id, content_item_id) values ($1, $2)`,
      ['missing-board', 'item-a-1'],
      'crossword entry must come from the board content release',
    )
  }

  await client.query('rollback')
  report.rolledBack = true
  report.publicCountsAfter = await publicCounts()
  assert.deepEqual(report.publicCountsAfter, report.publicCountsBefore,
    'Public artifact counts changed during the synthetic probe')
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  if (!report.rolledBack) {
    await client.query('rollback').catch(() => {})
  }
  throw error
} finally {
  await client.end().catch(() => {})
}
