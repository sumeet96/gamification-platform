-- Migration 024: widen course_enrollments_experimental_arm_check for the
-- time-dose redesign ('time-tight' / 'time-generous').
--
-- NOTE ON TABLE: the handoff describing this change referred to
-- "students.experimental_arm", but no such column exists. The constraint
-- being widened lives on course_enrollments.experimental_arm (added in
-- db/022_add_instructors_and_courses.sql, also mirrored in db/schema.sql),
-- which is where an enrollment's arm is assigned at join time. This
-- migration targets the real column; the discrepancy is flagged here so it
-- is not silently carried forward.
--
-- APPLIED to Neon project withered-lab-66603855 (Gamification-pilot, the pilot
-- baseline environment) on 15 Aug 2026. Verified after: the constraint carries
-- the five-value IN-list below, and this file moved no rows -- course_enrollments
-- stood at one row, arm 'none', both before and after. Before the run the
-- constraint was the original three-value list ('time', 'adaptive', 'none') from
-- db/022, which is why assignExperimentalArm() writing 'time-tight' had been
-- raising 23514 and failing every student signup closed.
--
-- Additive/redefinition only: no column dropped or narrowed, no row
-- touched, no UPDATE in this file. Postgres has no `alter constraint`, so
-- widening an allowlist is always a drop-and-re-add of the same named CHECK
-- -- see db/010 and db/023, whose pattern this follows exactly. Every
-- currently-stored value ('time', 'adaptive', or 'none', per db/022) stays
-- valid under the wider list below, so the ADD cannot fail on existing data.
--
-- WHY A TIME-DOSE CONTRAST, NOT A TIMER / NO-TIMER CONTROL
--
-- The between-arm design is moving from "adaptive difficulty vs. time
-- pressure" to a single lever -- a countdown -- given to every student, at
-- two doses: one arm tighter than the other. It is deliberately not a
-- timer-vs-no-timer control. A no-timer control arm risks DIFFERENTIAL
-- ATTRITION: if the control condition is less engaging than the timed one,
-- control students play fewer rounds and drop out at a higher rate, so by
-- the end of the pilot the arms differ not only in the lever but in *who
-- remained in each arm* -- a selection effect the randomization at
-- enrollment cannot fix and that is invisible until it is too late to
-- correct in analysis. Giving both arms a countdown, just at different
-- doses, keeps both conditions comparably engaging so attrition is not
-- itself a confound.
--
-- WHAT'S BEING ADDED, AND WHY EACH ONE
--
-- 'time-tight'    -- the shorter countdown dose.
-- 'time-generous' -- the longer countdown dose.
--
-- WHY THE OLD VALUES STAY IN THE ALLOWLIST
--
-- 'time', 'adaptive', and 'none' are kept, not because new enrollments will
-- still be assigned them, but because: (a) any row already written with one
-- of these values must remain valid under the widened constraint -- that is
-- the whole point of widen-don't-narrow; and (b) 'adaptive' names the
-- parked adaptive-difficulty lever (DECISIONS.md), which is shelved, not
-- deleted, so the value stays available rather than being reused or
-- reinterpreted for something else. A future migration can narrow the
-- allowlist once every enrollment has been backfilled off the retired
-- values and DECISIONS.md records that the parked lever is finally dropped
-- -- that would be a narrowing migration, called out as destructive and
-- requiring sign-off, and is not this one.
--
-- Not added here: anything not named above. The next arm still gets its own
-- db/0NN migration, following this same pattern.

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
        'time-generous'
      )
    );
end $$;

-- Verify after running (read-only, safe to run anytime):
--   select conname, pg_get_constraintdef(oid)
--   from pg_constraint
--   where conname = 'course_enrollments_experimental_arm_check';
--     -- expect the five-value IN-list above
--
--   select experimental_arm, count(*)
--   from course_enrollments
--   group by experimental_arm;
--     -- expect unchanged from pre-migration: a constraint redefinition
--     -- moves no rows, so this should read the same before and after.
