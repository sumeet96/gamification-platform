import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (relativePath: string) =>
  readFileSync(root + relativePath, 'utf8').replace(/\r\n/g, '\n')

const migration = read('db/053_fix_release_scoped_authoring_dispatch.sql')
const schema = read('db/schema.sql')

function functionDefinition(source: string) {
  const match = source.match(
    /create or replace function enforce_release_scoped_authoring\(\)[\s\S]*?\n\$\$;/i,
  )
  assert.ok(match, 'enforce_release_scoped_authoring must be defined')
  return match[0].replace(/\s+/g, ' ').trim().toLowerCase()
}

test('migration 053 is a forward-only function repair with no artifact-row mutation', () => {
  assert.match(migration, /create or replace function enforce_release_scoped_authoring\(\)/i)
  assert.doesNotMatch(
    migration,
    /\b(drop|truncate)\b|\bdelete\s+from\b|\bupdate\s+(content_items|connection_groups|connection_group_members|connection_boards|connection_board_groups|crossword_boards|crossword_entries)\b/i,
  )
  assert.doesNotMatch(migration, /\balter\s+table\s+\S+\s+disable\s+trigger\b/i)
})

test('every row shape is dispatched before its table-specific NEW fields are accessed', () => {
  const definition = functionDefinition(migration)

  assert.doesNotMatch(
    definition,
    /tg_table_name\s*=\s*'[^']+'\s+and\s+not exists/,
    'table dispatch must not share one boolean expression with a row-shape query',
  )
  assert.match(
    definition,
    /if tg_table_name = 'connection_group_members' then if not exists \([^)]*new\.content_item_id[\s\S]*?new\.group_id/,
  )
  assert.match(
    definition,
    /elsif tg_table_name = 'connection_board_groups' then if not exists \([^)]*new\.group_id[\s\S]*?new\.board_id/,
  )
  assert.match(
    definition,
    /elsif tg_table_name = 'crossword_entries' then if not exists \([^)]*new\.content_item_id[\s\S]*?new\.board_id/,
  )
})

test('all three guards preserve NULL-safe legacy equality and their rejection messages', () => {
  const definition = functionDefinition(migration)
  assert.equal(
    definition.match(/content_release_id is not distinct from/g)?.length,
    3,
    'each child relation must retain NULL-safe release matching',
  )
  assert.match(definition, /connection group member must come from the group content release/)
  assert.match(definition, /connection board group must come from the board content release/)
  assert.match(definition, /crossword entry must come from the board content release/)
})

test('canonical schema carries the exact migration 053 function definition', () => {
  assert.equal(functionDefinition(schema), functionDefinition(migration))
})
