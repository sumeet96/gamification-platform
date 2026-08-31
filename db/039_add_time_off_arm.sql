-- Migration 039: widen course_enrollments.experimental_arm to accept 'time-off'.
--
-- WHY NOW
--
-- The experimental design became a 2x2 factorial on 31 Aug 2026 (DECISIONS.md,
-- "The experimental design is a 2x2 factorial"). Factor A changed from a DOSE
-- contrast (time-tight vs time-generous, 2x apart) to a PRESENCE/ABSENCE
-- contrast: half the cohort plays against a clock, half plays untimed. Both
-- halves still earn points, and Factor B (social comparison) is crossed with
-- this one.
--
-- 'time-off' is the untimed arm. It must exist in the CHECK before any code
-- draws it -- see WHAT THIS FILE IS GUARDING AGAINST below, which is not
-- hypothetical in this repository.
--
-- WHY A NEW VALUE RATHER THAN REUSING 'none'
--
-- This is the trap this migration exists to avoid, and it is worth stating
-- plainly because the two look interchangeable and are not.
--
-- 'none' is already an accepted CHECK value (db/022, retained by db/024), and
-- lib/game/experimental-arm.ts's normalizeArm() maps it to NULL. NULL means
-- "this student was never assigned" -- an unassigned student plays inert and is
-- cleanly excludable at analysis (DECISIONS.md, 15 Aug).
--
-- A student in the untimed arm is the opposite of unassigned: they were drawn
-- into a live, randomised control condition and their data is exactly what the
-- Factor A comparison rests on. If 'time-off' normalised to NULL, every untimed
-- student would be silently reclassified as "never assigned", the control group
-- would vanish into the exclusion bucket, and the timer main effect would be
-- computed against nothing. Hence a distinct value, and a test in
-- tests/experimental-arm.test.ts pinning it apart from NULL.
--
-- WHAT THIS FILE IS GUARDING AGAINST
--
-- db/024's own header records the failure: assignExperimentalArm() began
-- returning 'time-tight' before the widened CHECK had landed, every insert
-- raised 23514, and student signup failed closed for every student until the
-- migration caught up. The same shape applies here. THIS FILE MUST BE APPLIED
-- TO LIVE NEON BEFORE ANY CODE DRAWS 'time-off'.
--
-- ADDITIVE
--
-- Widen only. Every previously accepted value is retained -- 'time', 'adaptive'
-- and 'none' are legacy, 'time-tight' and 'time-generous' are the outgoing dose
-- arms, and rows already carrying them stay valid. Narrowing is destructive and
-- is not done here: the pre-pilot test rows carrying 'time-tight' are real
-- history, and db/024 already records narrowing as needing its own sign-off.
--
-- Postgres has no `alter constraint`, so this is a guarded drop-and-re-add of
-- the SAME named constraint, exactly as db/024 did. Idempotent: re-running
-- drops and re-adds an identical constraint.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- It does not add the Factor B column -- that is db/040, kept separate so each
-- migration carries one concern and can be reverted independently.
-- It does not retire 'time-tight'/'time-generous' from the CHECK, and it does
-- not touch a single existing row.
--
-- PREFLIGHT (read-only, run against live Neon BEFORE applying):
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'course_enrollments_experimental_arm_check';
--     -- expect the five-value IN-list from db/024
--
--   select experimental_arm, count(*) from course_enrollments group by 1 order by 1;
--     -- expect only pre-pilot test rows; note the distribution before changing anything
--
-- Run scripts/check-isolation.mjs first. This must land on the pilot line
-- (Neon branch `main`), not on `vault-dev`.

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'course_enrollments_experimental_arm_check'
      and conrelid = 'course_enrollments'::regclass
  ) then
    alter table course_enrollments
      drop constraint course_enrollments_experimental_arm_check;
  end if;

  alter table course_enrollments
    add constraint course_enrollments_experimental_arm_check
    check (
      experimental_arm in (
        'time',
        'adaptive',
        'none',
        'time-tight',
        'time-generous',
        'time-off'
      )
    );
end $$;

-- Verify after running (read-only, safe to run anytime):
--   select conname, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conname = 'course_enrollments_experimental_arm_check';
--     -- expect the six-value IN-list above, including 'time-off'
--
--   select experimental_arm, count(*) from course_enrollments group by 1 order by 1;
--     -- expect the SAME distribution as the preflight: this file changes no rows
