-- Migration 042: server-owned board attempts for stale-board expiry.
--
-- A client `round` is not a safe terminal identity: the client controls it,
-- it restarts per session, and legacy board-token issuance markers do not
-- carry it. This migration gives every served board a server-minted attempt
-- id and makes that id the round-instance/terminal identity. The attempt row
-- owns the board's expiry and finalization lifecycle; event rows reference it.
--
-- ADDITIVE ONLY
--
-- No existing row is updated or backfilled. The new table starts empty, and
-- the two new events columns are nullable. `completion_event_id` deliberately
-- has no foreign key to events: events.board_attempt_id points back to this
-- table, so a second FK would create an unnecessary cycle and make the
-- finalization insert/update order harder. The bigint remains an auditable
-- pointer that application reconciliation can check.
--
-- OBSERVED READ-ONLY LIVE PREFLIGHT (pilot main, supplied 16 Sep 2026)
--
-- Existing attributed board-game round_stop duplicates under the rejected
-- client-round key were queried by (student_id, session_id, game_type, round):
--   roundStopDuplicates = []
--
-- Existing board_token_issued markers:
--   connections = 10, with_round = 0
--   crossword   = 10, with_round = 0
--   match       =  2, with_round = 0
--
-- Existing events columns inspected for possible metadata reuse include:
--   board_id, boards_completed, created_at, lever, mode, round, submitted_text
--
-- The zero with_round counts are historical state, not a reason to rewrite
-- those rows. This migration performs no historical attempt reconstruction.
--
-- EXPANDED READ-ONLY LIVE PREFLIGHT (pilot main, observed 16 Sep 2026)
-- These checks were run after the design changed to explicit board attempts.
-- All proposed objects are absent. Re-run immediately before applying and
-- stop if the result has changed; IF NOT EXISTS must not accept a different
-- pre-existing shape silently.
--
--   select to_regclass('public.board_attempts') as board_attempts;
--     -- observed: NULL
--
--   select column_name, data_type
--   from information_schema.columns
--   where table_schema = 'public'
--     and table_name = 'events'
--     and column_name in ('board_attempt_id', 'occurred_at')
--   order by column_name;
--     -- observed: []
--
--   select indexname, indexdef
--   from pg_indexes
--   where schemaname = 'public'
--     and indexname in (
--       'board_attempts_identity_uidx',
--       'board_attempts_current_token_nonce_uidx',
--       'board_attempts_anchor_nonce_uidx',
--       'board_attempts_open_expiry_idx',
--       'events_board_attempt_complete_uidx',
--       'events_board_attempt_round_stop_uidx'
--     )
--   order by indexname;
--     -- observed: conflictingIndexes = []

create table if not exists board_attempts (
  id                  text primary key,
  student_id          text        not null references students(id),
  course_id           bigint      not null references courses(id),
  session_id          text        not null,
  game_type           text        not null,
  client_round        int         not null,
  board_ordinal       int         not null,
  board_id            text,
  served_item_ids     text[]      not null default '{}'::text[],
  shuffle_seed        bigint,
  current_token_nonce text        not null,
  anchor_nonce        text        not null,
  mode                text,
  lever               text,
  difficulty_level    int,
  time_limit          int,
  opened_at           timestamptz not null default now(),
  expires_at          timestamptz not null,
  last_activity_at    timestamptz not null default now(),
  state               text        not null default 'open',
  finalization_id     text,
  terminal_reason     text,
  terminal_source     text,
  terminal_at         timestamptz,
  -- Intentionally not an FK; see the dependency/finalization note above.
  completion_event_id bigint,

  constraint board_attempts_game_type_check
    check (game_type in ('match', 'connections', 'crossword')),
  constraint board_attempts_client_round_check
    check (client_round > 0),
  constraint board_attempts_board_ordinal_check
    check (board_ordinal > 0),
  constraint board_attempts_lever_check
    check (lever is null or lever in ('adaptive', 'time', 'none', 'unresolved')),
  constraint board_attempts_difficulty_level_check
    check (difficulty_level is null or difficulty_level between 1 and 5),
  constraint board_attempts_time_limit_check
    check (time_limit is null or time_limit >= 0),
  constraint board_attempts_expiry_check
    check (expires_at > opened_at),
  constraint board_attempts_activity_check
    check (last_activity_at >= opened_at),
  constraint board_attempts_state_check
    check (state in ('open', 'finalizing', 'closed')),
  -- `submitted` is an operational board-attempt terminal state for a normal
  -- Match submit. It does NOT widen events_terminal_reason_check: the Match
  -- event row continues to store NULL for submitted, per the settled ruling.
  constraint board_attempts_terminal_reason_check
    check (terminal_reason is null or terminal_reason in ('submitted', 'solved', 'budget', 'abandoned')),
  constraint board_attempts_terminal_source_check
    check (terminal_source is null or terminal_source in ('client', 'pagehide', 'expiry', 'superseded')),
  constraint board_attempts_finalization_state_check
    check (
      (state = 'open' and finalization_id is null)
      or (state in ('finalizing', 'closed') and finalization_id is not null)
    ),
  constraint board_attempts_terminal_state_check
    check (
      (
        state in ('open', 'finalizing')
        and terminal_reason is null
        and terminal_source is null
        and terminal_at is null
        and completion_event_id is null
      )
      or (
        state = 'closed'
        and terminal_reason is not null
        and terminal_source is not null
        and terminal_at is not null
        and completion_event_id is not null
      )
    )
);

-- This key makes a repeated serve request for the same logical ordinal
-- idempotent. It is not the terminal identity; board_attempts.id is.
create unique index if not exists board_attempts_identity_uidx
  on board_attempts (student_id, session_id, game_type, client_round, board_ordinal);

create unique index if not exists board_attempts_current_token_nonce_uidx
  on board_attempts (current_token_nonce);

create unique index if not exists board_attempts_anchor_nonce_uidx
  on board_attempts (anchor_nonce);

-- Supports the expiry worker's hot-path predicate and oldest-expiry ordering.
create index if not exists board_attempts_open_expiry_idx
  on board_attempts (expires_at)
  where state = 'open';

alter table events
  add column if not exists board_attempt_id text references board_attempts(id),
  add column if not exists occurred_at timestamptz;

-- One scoring completion and one terminal marker per server-owned attempt.
-- They are separate indexes because a completed/abandoned board legitimately
-- writes one row of each event type.
create unique index if not exists events_board_attempt_complete_uidx
  on events (board_attempt_id)
  where event_type = 'board_complete' and board_attempt_id is not null;

create unique index if not exists events_board_attempt_round_stop_uidx
  on events (board_attempt_id)
  where event_type = 'round_stop' and board_attempt_id is not null;

-- SAFE POST-APPLY VERIFICATION -- READ ONLY
--
-- 1. Confirm the table's columns and nullability/defaults:
--
--   select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--   where table_schema = 'public' and table_name = 'board_attempts'
--   order by ordinal_position;
--     -- expect 25 rows, id through completion_event_id
--
-- 2. Confirm every named CHECK/FK/PK constraint is present and validated:
--
--   select conname, contype, convalidated, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conrelid = 'board_attempts'::regclass
--   order by conname;
--
-- 3. Confirm all six indexes are unique/non-unique as designed, valid and
--    ready, and retain their partial predicates:
--
--   select c.relname as index_name,
--          i.indisunique,
--          i.indisvalid,
--          i.indisready,
--          pg_get_indexdef(i.indexrelid) as index_definition,
--          pg_get_expr(i.indpred, i.indrelid) as index_predicate
--   from pg_index i
--   join pg_class c on c.oid = i.indexrelid
--   where c.relname in (
--     'board_attempts_identity_uidx',
--     'board_attempts_current_token_nonce_uidx',
--     'board_attempts_anchor_nonce_uidx',
--     'board_attempts_open_expiry_idx',
--     'events_board_attempt_complete_uidx',
--     'events_board_attempt_round_stop_uidx'
--   )
--   order by c.relname;
--     -- expect six rows; all valid/ready; all except open_expiry are unique
--
-- 4. Confirm the event-link columns and FK landed:
--
--   select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--   where table_schema = 'public'
--     and table_name = 'events'
--     and column_name in ('board_attempt_id', 'occurred_at')
--   order by column_name;
--     -- expect two nullable rows with no default
--
--   select conname, pg_get_constraintdef(oid), convalidated
--   from pg_constraint
--   where conrelid = 'events'::regclass
--     and contype = 'f'
--     and pg_get_constraintdef(oid) like '%board_attempts%';
--     -- expect one validated FK on board_attempt_id
--
-- 5. Confirm the migration did not backfill or rewrite historical rows:
--
--   select count(*) as board_attempts from board_attempts;
--     -- expect 0 immediately after migration
--
--   select count(*) filter (where board_attempt_id is not null) as linked,
--          count(*) filter (where occurred_at is not null) as occurred_stamped
--   from events;
--     -- expect linked = 0 and occurred_stamped = 0 immediately after migration
