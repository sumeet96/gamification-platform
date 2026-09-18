-- Migration 043: complete the additive board-attempt foundation before any
-- stale-expiry worker is enabled.
--
-- Migration 042 is already applied and is intentionally retained. It created
-- an empty lifecycle table and nullable event links. This migration adds the
-- invariants and immutable/versioned state required by the reviewed design:
-- one open attempt per authenticated student/course/game, a complete scoring
-- snapshot, linked issue/serve markers, monotonic acknowledged progress, and
-- a linked round_stop for abandoned/expired terminals.
--
-- ADDITIVE ONLY. This file is not applied by adding it to the repository.
-- Re-run the read-only preflight against the target branch immediately before
-- applying. Stop if board_attempts is no longer empty: the NOT VALID/VALIDATE
-- constraints below deliberately refuse to invent snapshots for rows served
-- by the incomplete 042 runtime.
--
-- READ-ONLY LIVE PREFLIGHT (required before apply)
--
--   select count(*) as board_attempts from board_attempts;
--     -- must be 0; observed after 042 on pilot main: 0
--
--   select column_name, data_type
--   from information_schema.columns
--   where table_schema = 'public'
--     and table_name = 'board_attempts'
--     and column_name in (
--       'scoring_snapshot', 'snapshot_version', 'current_progress_version',
--       'token_event_id', 'serve_event_id', 'round_stop_event_id'
--     )
--   order by column_name;
--     -- expect no rows before this migration
--
--   select to_regclass('public.board_attempt_progress') as progress_table;
--     -- expect NULL
--
--   select indexname, indexdef
--   from pg_indexes
--   where schemaname = 'public'
--     and indexname in (
--       'board_attempts_one_open_uidx',
--       'events_board_attempt_token_uidx',
--       'events_board_attempt_served_uidx',
--       'board_attempt_progress_event_uidx'
--     )
--   order by indexname;
--     -- expect no rows
--
--   select p.proname
--   from pg_proc p
--   where p.proname in (
--     'reject_board_attempt_snapshot_mutation',
--     'reject_board_attempt_progress_mutation'
--   );
--
--   select tgname from pg_trigger
--   where not tgisinternal
--     and tgname in (
--       'board_attempts_snapshot_immutable',
--       'board_attempt_progress_immutable'
--     );
--     -- expect no rows from both queries

alter table board_attempts
  add column if not exists scoring_snapshot jsonb,
  add column if not exists snapshot_version int not null default 1,
  add column if not exists current_progress_version int not null default 0,
  add column if not exists token_event_id bigint,
  add column if not exists serve_event_id bigint,
  add column if not exists round_stop_event_id bigint;

-- Migration 042's finalizing state was part of the rejected marker-only
-- sketch. A finalizer now claims open -> closed directly in one data-modifying
-- CTE statement, so a process failure cannot strand an intermediate state.
alter table board_attempts
  add constraint board_attempts_no_finalizing_check
    check (state <> 'finalizing') not valid,
  add constraint board_attempts_snapshot_check
    check (
      scoring_snapshot is not null
      and jsonb_typeof(scoring_snapshot) = 'object'
      and snapshot_version = 1
      and scoring_snapshot ->> 'gameType' = game_type
      and scoring_snapshot ->> 'schemaVersion' = snapshot_version::text
    ) not valid,
  add constraint board_attempts_progress_version_check
    check (current_progress_version >= 0) not valid,
  add constraint board_attempts_lifecycle_event_links_check
    check (
      token_event_id is not null
      and serve_event_id is not null
      and (
        (state = 'open' and round_stop_event_id is null)
        or (
          state = 'closed'
          and (
            (terminal_reason = 'abandoned' and round_stop_event_id is not null)
            or (terminal_reason <> 'abandoned' and round_stop_event_id is null)
          )
        )
      )
    ) not valid;

alter table board_attempts validate constraint board_attempts_no_finalizing_check;
alter table board_attempts validate constraint board_attempts_snapshot_check;
alter table board_attempts validate constraint board_attempts_progress_version_check;
alter table board_attempts validate constraint board_attempts_lifecycle_event_links_check;

-- Session, round and board ordinal remain telemetry/idempotency metadata. The
-- authenticated identity below is the only key that prevents a rotated client
-- session or round from opening a parallel live board.
create unique index if not exists board_attempts_one_open_uidx
  on board_attempts (student_id, course_id, game_type)
  where state = 'open';

-- Exactly one issue marker and one serve marker belong to an attempt. Existing
-- historical markers remain unlinked and therefore do not collide.
create unique index if not exists events_board_attempt_token_uidx
  on events (board_attempt_id)
  where event_type = 'board_token_issued' and board_attempt_id is not null;

create unique index if not exists events_board_attempt_served_uidx
  on events (board_attempt_id)
  where event_type = 'board_served' and board_attempt_id is not null;

-- Full acknowledged snapshots are retained by version. Match placements and
-- Crossword grids may add, replace or remove values; monotonicity applies to
-- the version/acknowledgement order, never to the contents of the student's
-- editable board. Connections may use the same row for its derived durable
-- solved-group/mistake state while individual guesses remain event rows.
create table if not exists board_attempt_progress (
  attempt_id      text        not null references board_attempts(id),
  version         int         not null,
  snapshot        jsonb       not null,
  event_id        bigint      not null references events(id),
  acknowledged_at timestamptz not null default now(),

  primary key (attempt_id, version),
  constraint board_attempt_progress_version_check check (version > 0),
  constraint board_attempt_progress_snapshot_check
    check (jsonb_typeof(snapshot) = 'object')
);

create unique index if not exists board_attempt_progress_event_uidx
  on board_attempt_progress (event_id);

-- The score must remain replayable from exactly what was served. Lifecycle
-- and progress fields may advance, but identity, deadline, token binding and
-- scoring material never change after insertion.
create function reject_board_attempt_snapshot_mutation()
returns trigger
language plpgsql
as $$
begin
  if new.student_id is distinct from old.student_id
    or new.course_id is distinct from old.course_id
    or new.session_id is distinct from old.session_id
    or new.game_type is distinct from old.game_type
    or new.client_round is distinct from old.client_round
    or new.board_ordinal is distinct from old.board_ordinal
    or new.board_id is distinct from old.board_id
    or new.served_item_ids is distinct from old.served_item_ids
    or new.scoring_snapshot is distinct from old.scoring_snapshot
    or new.snapshot_version is distinct from old.snapshot_version
    or new.shuffle_seed is distinct from old.shuffle_seed
    or new.current_token_nonce is distinct from old.current_token_nonce
    or new.anchor_nonce is distinct from old.anchor_nonce
    or new.mode is distinct from old.mode
    or new.lever is distinct from old.lever
    or new.difficulty_level is distinct from old.difficulty_level
    or new.time_limit is distinct from old.time_limit
    or new.opened_at is distinct from old.opened_at
    or new.expires_at is distinct from old.expires_at
    or new.token_event_id is distinct from old.token_event_id
    or new.serve_event_id is distinct from old.serve_event_id
  then
    raise exception 'board attempt identity, expiry and scoring snapshot are immutable';
  end if;
  return new;
end;
$$;

create trigger board_attempts_snapshot_immutable
before update on board_attempts
for each row execute function reject_board_attempt_snapshot_mutation();

create function reject_board_attempt_progress_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'acknowledged board progress is immutable';
end;
$$;

create trigger board_attempt_progress_immutable
before update or delete on board_attempt_progress
for each row execute function reject_board_attempt_progress_mutation();

-- SAFE POST-APPLY VERIFICATION -- READ ONLY
--
--   select column_name, data_type, is_nullable, column_default
--   from information_schema.columns
--   where table_schema = 'public'
--     and table_name in ('board_attempts', 'board_attempt_progress')
--   order by table_name, ordinal_position;
--
--   select conname, convalidated, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conrelid in (
--     'board_attempts'::regclass,
--     'board_attempt_progress'::regclass
--   )
--   order by conrelid::regclass::text, conname;
--     -- all constraints above must be present and validated
--
--   select c.relname, i.indisunique, i.indisvalid, i.indisready,
--          pg_get_indexdef(i.indexrelid),
--          pg_get_expr(i.indpred, i.indrelid) as predicate
--   from pg_index i
--   join pg_class c on c.oid = i.indexrelid
--   where c.relname in (
--     'board_attempts_one_open_uidx',
--     'events_board_attempt_token_uidx',
--     'events_board_attempt_served_uidx',
--     'board_attempt_progress_event_uidx'
--   )
--   order by c.relname;
--     -- expect four valid/ready unique indexes
--
--   select count(*) as board_attempts from board_attempts;
--   select count(*) as progress_rows from board_attempt_progress;
--     -- both remain 0 immediately after apply
--
--   select tgname, tgrelid::regclass
--   from pg_trigger
--   where not tgisinternal
--     and tgname in (
--       'board_attempts_snapshot_immutable',
--       'board_attempt_progress_immutable'
--     )
--   order by tgname;
--     -- expect both triggers
