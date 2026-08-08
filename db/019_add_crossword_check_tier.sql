-- Migration 019: explicit tier marker for crossword's check_spent event,
-- shipping alongside the two-tier check-mechanic rework (soft checks 1-3,
-- hard checks 4-6, then exhausted -- see app/api/crossword/submit/route.ts's
-- `check` handler and lib/games/crossword.ts's checkTierForOrdinal).
--
-- WHY A NEW COLUMN, NOT INFERENCE: the build spec is explicit that the tier
-- must be an EXPLICIT marker on the row, not something re-derived later from
-- whether `corrected_cells` (db/017) is empty. A soft check can legitimately
-- have zero corrected cells too (a soft check of a fully-correct entry), so
-- "corrected_cells is empty" cannot distinguish "soft check, correct" from
-- "soft check, wrong" from "hard check, correct" -- three different rows that
-- would otherwise collapse into the same inferred shape. `check_tier` removes
-- the ambiguity outright and lets a later analysis query group on it directly.
--
-- Also load-bearing for scoring correctness, not just research tidiness:
-- lib/games/crossword-serve-anchor.ts's checkedWrongEntriesWithinTtl now
-- filters to tier = 'hard' before flagging an entry permanently wrong at
-- completion (applyCheckedWrongOverride) -- a soft check must NEVER force an
-- entry wrong, per this session's explicit design call. Without a persisted
-- tier, that filter would have nothing durable to key on.
--
-- SUGGESTED PREFLIGHT (read-only, run before applying):
--   select column_name from information_schema.columns
--     where table_name = 'events' and column_name = 'check_tier';
--     -- expect (empty) -- confirms the column is genuinely new.
--   select conname from pg_constraint
--     where conname = 'events_check_tier_check' and conrelid = 'events'::regclass;
--     -- expect (empty) -- confirms the check constraint is genuinely new.
--   select count(*) from events where event_type = 'check_spent';
--     -- context only; every existing check_spent row will read check_tier =
--     -- null after this migration (additive, no backfill) -- these are all
--     -- pre-pilot dev/live-verification rows (crossword's research pilot has
--     -- not started -- mid-Sept 2026), not real research data.
--
-- Additive only: one nullable column, `if not exists` throughout, plus a
-- CHECK constraint guarded by the same do-block existence test the rest of
-- this schema uses (e.g. events_terminal_reason_check, db/011).
-- ---------------------------------------------------------------------------

alter table events
  add column if not exists check_tier text;   -- check_spent only, crossword: 'soft' | 'hard'

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_check_tier_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_check_tier_check
      check (check_tier is null or check_tier in ('soft', 'hard'));
  end if;
end $$;

-- Verification, read-only, safe to run any time after applying:
--   select column_name from information_schema.columns
--     where table_name = 'events' and column_name = 'check_tier';
--     -- expect 1 row
--   select conname from pg_constraint
--     where conname = 'events_check_tier_check' and conrelid = 'events'::regclass;
--     -- expect 1 row
--   select check_tier, count(*) from events
--     where event_type = 'check_spent' group by check_tier;
--     -- expect all pre-existing rows under a null check_tier bucket until the
--     -- rewritten route ships and a check is actually spent
