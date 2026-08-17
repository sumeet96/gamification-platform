-- Migration 028: sources.games_status and friends -- tracks the second
-- pipeline stage (board building: crossword + Connections) separately from
-- sources.status (content generation).
--
-- WHY A SEPARATE STATUS COLUMN
--
-- The upload pipeline is being extended so board building runs as a second
-- stage AFTER content generation finishes. sources.status
-- (pending|processing|ready|failed, db/schema.sql:191/198-209) already means
-- "content generation state" and lib/instructor/upload-status.ts's
-- deriveJobState plus tests/upload-status.test.ts depend on that meaning.
-- Overloading it with board-building states would break that contract and
-- make "did content generation succeed" and "did board building succeed"
-- inseparable in SQL. This file adds a parallel, independently-tracked column
-- instead of touching sources.status at all.
--
-- games_status VALUES
--
--   null      -- never attempted. The 9 existing sources, and any future
--               source whose games stage hasn't been triggered, read this
--               way. No backfill in this file -- see below.
--   pending   -- queued for board building, not yet started.
--   building  -- board-building worker has claimed it and is running.
--   ready     -- all boards built successfully.
--   partial   -- some boards built, some failed (e.g. crossword ready,
--               Connections didn't have enough qualifying terms).
--   failed    -- board building failed outright.
--
-- games_lease_id -- WHY IT EXISTS
--
-- The build stage takes a lock via a conditional UPDATE (claim a row by
-- setting games_status = 'building' where it's currently null/pending/stale),
-- with a 15-minute staleness escape hatch so a crashed worker doesn't hold
-- the lock forever. Without a lease token, a stalled worker that wakes up and
-- finishes late would blindly overwrite a newer run's status with its own
-- (stale) result. Every status write a worker makes must be guarded with
-- `and games_lease_id = $its_token`, so a late write from a superseded lease
-- affects zero rows instead of clobbering the current one.
--
-- games_report -- free-form jsonb for the worker to record what it did (e.g.
-- per-game counts, error messages) without needing more columns per game
-- added later.
--
-- NO BACKFILL, DELIBERATELY
--
-- null must mean "never attempted" for the 9 existing sources, which predate
-- the games pipeline entirely. Writing 'pending' (or any other value) to them
-- would misrepresent history: they were never queued for board building, so
-- there is nothing to backfill. isPipelineTerminal in
-- lib/instructor/upload-status.ts treats a null games_status as terminal
-- (not_attempted) for exactly this reason -- so the dashboard doesn't poll
-- forever waiting for a games stage that was never asked to run.
--
-- ADDITIVE ONLY
--
-- Four nullable columns, `add column if not exists`, no default, no NOT
-- NULL, no data migration, nothing dropped or altered on sources or any
-- other table. Idempotent: re-running is a no-op after the first apply.
--
-- PREFLIGHT (read-only, run before applying; confirmed 17 Aug 2026 against
-- Neon project withered-lab-66603855, Gamification-pilot): sources had no
-- games_status/games_built_at/games_lease_id/games_report columns, no
-- sources_games_status_check constraint, and held exactly 9 rows.
--
-- APPLIED to the same project on 17 Aug 2026. Verified after: all four
-- columns exist and are nullable; sources_games_status_check exists with the
-- five-value IN-list above; all 9 existing rows read games_status IS NULL
-- (no backfill occurred); sources row count unchanged at 9.

alter table sources add column if not exists games_status text;
alter table sources add column if not exists games_built_at timestamptz;
alter table sources add column if not exists games_lease_id text;
alter table sources add column if not exists games_report jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sources_games_status_check'
      and conrelid = 'sources'::regclass
  ) then
    alter table sources
      add constraint sources_games_status_check
      check (games_status is null or games_status in (
        'pending', 'building', 'ready', 'partial', 'failed'
      ));
  end if;
end $$;

-- Verify after running (read-only, safe to run anytime):
--
--   select column_name, data_type, is_nullable
--   from information_schema.columns
--   where table_name = 'sources'
--     and column_name in ('games_status', 'games_built_at', 'games_lease_id', 'games_report');
--     -- expect four rows, all is_nullable = YES
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'sources_games_status_check';
--     -- expect the five-value IN-list above, null allowed
--
--   select games_status, count(*) from sources group by games_status;
--     -- expect one row: games_status null, count 9 -- NO backfill in this file
--
--   select count(*) from sources;
--     -- expect 9, unchanged -- this file only adds columns, it never
--     -- inserts, deletes, or updates a row
