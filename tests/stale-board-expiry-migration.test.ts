import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const migration = fs.readFileSync(
  path.join(process.cwd(), 'db', '042_add_stale_board_expiry.sql'),
  'utf8',
)

test('stale-board expiry migration is additive and leaves historical event rows untouched', () => {
  assert.match(migration, /create table if not exists board_attempts/i)
  assert.match(migration, /add column if not exists board_attempt_id text references board_attempts\(id\)/i)
  assert.match(migration, /add column if not exists occurred_at timestamptz/i)
  assert.doesNotMatch(migration, /\b(delete|update)\s+(from\s+)?events\b/i)
})

test('a server-owned attempt, rather than a client round, is the terminal dedupe key', () => {
  assert.match(migration, /id\s+text primary key/i)
  assert.match(migration, /events_board_attempt_complete_uidx/i)
  assert.match(migration, /events_board_attempt_round_stop_uidx/i)
  assert.match(migration, /where event_type = 'board_complete' and board_attempt_id is not null/i)
  assert.match(migration, /where event_type = 'round_stop' and board_attempt_id is not null/i)
})

test('attempt lifecycle cannot close without a finalizer identity and terminal audit fields', () => {
  assert.match(migration, /state in \('open', 'finalizing', 'closed'\)/i)
  assert.match(migration, /state in \('finalizing', 'closed'\) and finalization_id is not null/i)
  assert.match(migration, /state = 'closed'\s+and terminal_reason is not null/i)
  assert.match(migration, /terminal_source is not null/i)
  assert.match(migration, /terminal_at is not null/i)
  assert.match(migration, /completion_event_id is not null/i)
})
