import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const migration = fs.readFileSync(
  path.join(process.cwd(), 'db', '042_add_stale_board_expiry.sql'),
  'utf8',
)
const foundation = fs.readFileSync(
  path.join(process.cwd(), 'db', '043_complete_board_attempt_foundation.sql'),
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
  assert.match(migration, /state = 'closed'\s+and terminal_reason is not null/i)
  assert.match(migration, /terminal_source is not null/i)
  assert.match(migration, /terminal_at is not null/i)
  assert.match(migration, /completion_event_id is not null/i)
})

test('the additive follow-up replaces the unsafe intermediate finalizing state', () => {
  assert.match(foundation, /add constraint board_attempts_no_finalizing_check/i)
  assert.match(foundation, /check \(state <> 'finalizing'\)/i)
  assert.doesNotMatch(foundation, /\bdrop\s+(table|column|constraint|index)\b|\btruncate\s+|\bdelete\s+from\b/i)
})

test('only one authenticated student/course/game attempt can remain open', () => {
  assert.match(foundation, /create unique index if not exists board_attempts_one_open_uidx/i)
  assert.match(foundation, /on board_attempts \(student_id, course_id, game_type\)\s+where state = 'open'/i)
  const indexStart = foundation.indexOf('create unique index if not exists board_attempts_one_open_uidx')
  const indexEnd = foundation.indexOf(';', indexStart)
  assert.ok(indexStart >= 0 && indexEnd > indexStart)
  assert.doesNotMatch(foundation.slice(indexStart, indexEnd), /session_id/i)
})

test('immutable scoring material and versioned linked progress are persisted', () => {
  assert.match(foundation, /add column if not exists scoring_snapshot jsonb/i)
  assert.match(foundation, /scoring_snapshot ->> 'gameType' = game_type/i)
  assert.match(foundation, /create table if not exists board_attempt_progress/i)
  assert.match(foundation, /primary key \(attempt_id, version\)/i)
  assert.match(foundation, /event_id\s+bigint\s+not null references events\(id\)/i)
  assert.match(foundation, /current_progress_version int not null default 0/i)
  assert.match(foundation, /create trigger board_attempts_snapshot_immutable/i)
  assert.match(foundation, /new\.expires_at is distinct from old\.expires_at/i)
  assert.match(foundation, /new\.scoring_snapshot is distinct from old\.scoring_snapshot/i)
  assert.match(foundation, /create trigger board_attempt_progress_immutable/i)
})

test('attempt issue/serve markers and abandonment stop are auditable links', () => {
  assert.match(foundation, /token_event_id bigint/i)
  assert.match(foundation, /serve_event_id bigint/i)
  assert.match(foundation, /round_stop_event_id bigint/i)
  assert.match(foundation, /terminal_reason = 'abandoned' and round_stop_event_id is not null/i)
  assert.match(foundation, /events_board_attempt_token_uidx/i)
  assert.match(foundation, /events_board_attempt_served_uidx/i)
})
