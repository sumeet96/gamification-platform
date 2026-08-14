-- Migration 023: widen content_items_retired_reason_check with 'pre-pilot-reset'.
--
-- APPLIED to Neon project withered-lab-66603855 (Gamification-pilot, the pilot
-- baseline environment) on 14 Aug 2026. Verified after: the constraint carries
-- the five-value IN-list below, and this file moved no rows -- content_items
-- stood at 35 total / 22 active / 13 retired both before and after the
-- redefinition.
--
-- The bulk retire in the footer was then run as a separate step, in a
-- transaction asserting 0 active rows before COMMIT: 22 items moved to
-- 'pre-pilot-reset', leaving 0 active / 35 retired (22 pre-pilot-reset, 13
-- superseded). The single pre-existing events row (a session_start from 12 Aug
-- with a null question_id) was untouched, as an UPDATE on content_items cannot
-- reach it.
--
-- NOT yet applied to the actual pilot database, which does not exist yet.
--
-- Additive/redefinition only: no column dropped or narrowed, no row touched, no
-- UPDATE in this file. Postgres has no `alter constraint`, so widening an
-- allowlist is always a drop-and-re-add of the same named CHECK -- see db/010,
-- whose pattern this follows exactly. Every currently-stored value stays valid
-- under the wider list, so the ADD cannot fail on existing data.
--
-- WHAT'S BEING ADDED, AND WHY
--
-- 'pre-pilot-reset' -- the row was withdrawn wholesale when the content bank was
--                      cleared ahead of the first deployment, so the bank could
--                      be re-seeded through the instructor review UI rather than
--                      inherited from development. The item is not individually
--                      judged defective; it is simply not part of the pilot bank.
--
-- WHY THIS IS NOT 'superseded'
--
-- 'superseded' means a specific row was replaced by a regenerated item for the
-- same concept -- a per-item editorial judgement. A bulk pre-deployment clear is
-- a different event and is not per-item: nothing has replaced these rows, and
-- nobody looked at them one by one. db/010 records that the allowlist exists so
-- `group by retired_reason` stays analyzable for the paper's methods section.
-- Folding an infrastructure reset into 'superseded' would inflate that count
-- with rows no one ever assessed, and the methods section could no longer
-- distinguish "we judged these items unfit" from "we started the bank over".
-- That distinction is the whole reason the column is an allowlist.
--
-- Not added here: anything not named above. The next reason still gets its own
-- db/0NN migration, following this same pattern.

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'content_items_retired_reason_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      drop constraint content_items_retired_reason_check;
  end if;

  alter table content_items
    add constraint content_items_retired_reason_check
    check (
      retired_reason is null
      or retired_reason in (
        'chart-title-term',
        'superseded',
        'under-determined',
        'trivia',
        'pre-pilot-reset'
      )
    );
end $$;

-- Verify after running (read-only, safe to run anytime):
--   select conname, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conname = 'content_items_retired_reason_check';
--     -- expect the five-value IN-list above
--
--   select retired_reason, count(*)
--   from content_items
--   where retired_at is not null
--   group by retired_reason;
--     -- expect unchanged by THIS file: a constraint redefinition moves no rows.
--
-- The bulk retire itself is a separate, deliberate step -- it is not in this
-- migration, because migrations here do not touch rows:
--   begin;
--   update content_items
--      set retired_at = now(), retired_reason = 'pre-pilot-reset'
--    where retired_at is null;
--   -- confirm 0 active before committing:
--   select count(*) filter (where retired_at is null) as active from content_items;
--   commit;
