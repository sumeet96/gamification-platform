-- Migration 040: add course_enrollments.comparison_arm -- Factor B of the 2x2.
--
-- WHY NOW
--
-- The design became a 2x2 factorial on 31 Aug 2026 (DECISIONS.md, "The
-- experimental design is a 2x2 factorial"). Factor A is the timer (db/039);
-- Factor B is social comparison -- whether a student is shown a ranked standing
-- against classmates. The two are drawn independently per enrollment and fixed
-- for that student's whole term.
--
-- This column must exist before any code draws it. db/024's header records what
-- happens otherwise: a draw that outruns its constraint raises 23514 and fails
-- every student signup closed. Writing to a column that does not exist yet is
-- 42703 with the same outcome.
--
-- A SEPARATE COLUMN, NOT A WIDENED experimental_arm
--
-- The tempting alternative is to fold both factors into one string
-- ('time-off-comparison-shown' and so on). Rejected: it forces armToLever and
-- armToTimeDose from two cases to four with identical dose logic, it breaks
-- db/024's widen-never-narrow story for a column that now means two things at
-- once, and it makes the factorial analysis parse strings to recover the
-- factors it should have been able to read directly. Two factors, two columns,
-- two independent draws, two normalisers.
--
-- NULLABLE, AND DELIBERATELY WITHOUT A DEFAULT
--
-- This is the single most important line in this file.
--
--   'comparison-hidden'  = a student DRAWN into the control condition.
--   NULL                 = a student never assigned at all.
--
-- These must never collapse into each other. The control condition is half of
-- what the Factor B main effect is computed from; unassigned rows are excluded
-- from analysis entirely (the same contract normalizeArm already implements for
-- Factor A -- DECISIONS.md, 15 Aug: "an unassigned student plays inert and is
-- logged as such ... cleanly excludable at analysis instead of quietly
-- polluting" a live arm).
--
-- A `default 'comparison-hidden'` would therefore be actively harmful: every
-- pre-existing enrollment -- the pre-pilot test rows and the T-808 test pupils
-- (db/037, db/038) -- would silently join the control group with no draw behind
-- them, inflating one cell of the factorial with rows that were never
-- randomised. NULL is the honest record for a row that predates the factor.
--
-- Nullable also means this migration is safe to apply before the code that
-- populates it, which is exactly the ordering db/039's header insists on.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- No backfill. No existing enrollment gets a retrospective draw. If a real
-- student enrollment already exists when this is applied, the preflight below
-- will surface it and that is a decision for a human, not a default -- see
-- PREFLIGHT.
-- No index. Reads go through course_enrollments' primary key (student_id,
-- course_id), which already serves resolveActiveEnrollment.
-- No event columns. Recording what a student was SHOWN is a later migration,
-- and is only needed once the exposure ships in weeks 3-5.
--
-- PREFLIGHT (read-only, run against live Neon BEFORE applying):
--
--   select column_name, data_type, is_nullable from information_schema.columns
--    where table_name = 'course_enrollments';
--     -- expect NO comparison_arm row; confirms this has not already run
--
--   select count(*) as enrollments from course_enrollments;
--   select s.roll_number, ce.experimental_arm from course_enrollments ce
--     join students s on s.id = ce.student_id;
--     -- EXPECT ONLY test rows. If a REAL student enrollment is listed, stop:
--     -- that student needs a documented one-off CSPRNG draw rather than a NULL,
--     -- and leaving them NULL silently drops them from the Factor B analysis.
--
-- Run scripts/check-isolation.mjs first. Pilot line (Neon branch `main`) only.

alter table course_enrollments
  add column if not exists comparison_arm text;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'course_enrollments_comparison_arm_check'
      and conrelid = 'course_enrollments'::regclass
  ) then
    alter table course_enrollments
      drop constraint course_enrollments_comparison_arm_check;
  end if;

  -- NULL passes a CHECK in Postgres (unknown, not false), which is what lets
  -- "never assigned" coexist with a constrained vocabulary for assigned rows.
  alter table course_enrollments
    add constraint course_enrollments_comparison_arm_check
    check (
      comparison_arm in (
        'comparison-shown',
        'comparison-hidden'
      )
    );
end $$;

-- Verify after running (read-only, safe to run anytime):
--   select column_name, is_nullable from information_schema.columns
--    where table_name = 'course_enrollments' and column_name = 'comparison_arm';
--     -- expect one row, is_nullable = 'YES'
--
--   select comparison_arm, count(*) from course_enrollments group by 1 order by 1;
--     -- expect every row NULL, and the total unchanged from the preflight
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'course_enrollments_comparison_arm_check';
--     -- expect the two-value IN-list above
