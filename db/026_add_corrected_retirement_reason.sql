-- Migration 026: widen content_items_retired_reason_check with 'corrected'.
--
-- APPLIED to the pilot database 16 Aug 2026, same discipline as db/010 and
-- db/023, whose pattern this follows exactly. Read-only preflight first
-- confirmed the constraint carried the five pre-existing values, that
-- 'corrected' was absent, and that zero rows had retired_at set -- so no
-- stored value could fail the wider list. After applying, content_items was
-- unchanged at 81 rows, as a constraint redefinition must be. Idempotent:
-- re-running drops and re-adds the same named constraint.
--
-- Additive/redefinition only: no column dropped or narrowed, no row touched,
-- no UPDATE in this file. Postgres has no `alter constraint`, so widening an
-- allowlist is always a drop-and-re-add of the same named CHECK. Every
-- currently-stored value stays valid under the wider list, so the ADD cannot
-- fail on existing data.
--
-- WHAT'S BEING ADDED, AND WHY
--
-- 'corrected' -- the instructor edited the item's wording (stem/options/
--                answer or term/clue) and the item already had events
--                pointing at it, so app/instructor/courses/[id]/actions.ts's
--                updateContentItem retired the original row and inserted a
--                corrected replacement rather than mutating history in
--                place (adversarial review of the question-editing change,
--                16 Aug 2026, HIGH/MED and LOW findings).
--
-- WHY THIS IS NOT 'superseded'
--
-- submitReviews (same file) already writes 'superseded' for a REJECTED item
-- -- the instructor looked at it and decided it should not be served at all.
-- A correction is the opposite editorial judgement: the instructor decided
-- the underlying item IS worth keeping and fixed a defect in its wording.
-- Folding both into 'superseded' would make it impossible for analysis to
-- tell "instructor rejected this" from "instructor corrected and replaced
-- this" by `group by retired_reason` alone -- exactly the distinction db/010
-- created this column to preserve.
--
-- Not added here: anything not named above. The next reason still gets its
-- own db/0NN migration, following this same pattern.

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
        'pre-pilot-reset',
        'corrected'
      )
    );
end $$;

-- Verify after running (read-only, safe to run anytime):
--   select conname, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conname = 'content_items_retired_reason_check';
--     -- expect the six-value IN-list above
--
--   select retired_reason, count(*)
--   from content_items
--   where retired_at is not null
--   group by retired_reason;
--     -- expect unchanged by THIS file: a constraint redefinition moves no rows.
