-- Migration 048: Match's visible timer is a scoring deadline, not the
-- 30-minute stale-attempt lifecycle expiry. Existing attempts predate this
-- column and remain valid with deadline_at NULL.
--
-- ADDITIVE ONLY. Run the project's required read-only Neon preflight and
-- branch-isolation check immediately before applying this migration.

alter table board_attempts
  add column if not exists deadline_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'board_attempts'::regclass
      and conname = 'board_attempts_deadline_after_open_check'
  ) then
    alter table board_attempts
      add constraint board_attempts_deadline_after_open_check
      check (deadline_at is null or deadline_at > opened_at) not valid;
  end if;
end $$;

alter table board_attempts
  validate constraint board_attempts_deadline_after_open_check;

-- The bounded expiry worker checks both the lifecycle expiry and this earlier
-- scoring deadline. Time-off rows retain NULL and use the existing index.
create index if not exists board_attempts_open_deadline_idx
  on board_attempts (deadline_at)
  where state = 'open' and deadline_at is not null;

-- db/043 freezes a served attempt's scoring material and timing facts. The
-- new deadline is part of that immutable server-authored snapshot.
create or replace function reject_board_attempt_snapshot_mutation()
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
    or new.deadline_at is distinct from old.deadline_at
    or new.expires_at is distinct from old.expires_at
    or new.token_event_id is distinct from old.token_event_id
    or new.serve_event_id is distinct from old.serve_event_id
  then
    raise exception 'board attempt identity, expiry and scoring snapshot are immutable';
  end if;
  return new;
end;
$$;

-- SAFE POST-APPLY VERIFICATION -- READ ONLY
--
-- select column_name, data_type, is_nullable
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'board_attempts'
--   and column_name = 'deadline_at';
--
-- select conname, convalidated, pg_get_constraintdef(oid)
-- from pg_constraint
-- where conrelid = 'board_attempts'::regclass
--   and conname = 'board_attempts_deadline_after_open_check';
--
-- select i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid)
-- from pg_index i join pg_class c on c.oid = i.indexrelid
-- where c.relname = 'board_attempts_open_deadline_idx';
