-- Migration 038: make the reserved test pupil per-course (T808C<courseId>),
-- replacing the single global 'T808' seeded by db/037 earlier today.
--
-- WHY db/037 WAS WRONG
--
-- db/037 seeded one roll number, 'T808', onto every course roster. That cannot
-- work, and the reason has nothing to do with test accounts:
--
--   students_roll_number_upper_idx is GLOBAL and partial on non-null roll
--   numbers -- exactly one student may hold any given roll number across the
--   entire database, not one per course. A single 'T808' is therefore welded to
--   whichever course it signs up for FIRST. Signing it up for a second course
--   fails on that index, the whole claim CTE rolls back, and the 'T808' roster
--   rows on every other course are left permanently unclaimable.
--
-- And even without the index, one account still could not test two courses:
-- lib/auth/current-student.ts resolves a student's course with
-- `order by enrolled_at asc limit 1`. A student with two enrollments is served
-- the oldest silently, and their events are stamped with that course_id. One
-- student is one course, everywhere in this app.
--
-- Putting the course id in the roll number gives each course its own test
-- student. They never collide, and they all still match one predicate
-- (lib/identity/test-pupil.ts, TEST_PUPIL_ROLL_PATTERN).
--
-- STILL NO CODE PATH CHANGES
--
-- These remain ordinary unclaimed roster rows. The signup claim CTE is
-- untouched and does not know they exist -- see db/037's header for why a
-- bypass branch in that statement is refused.
--
-- WHAT THIS DOES TO THE db/037 ROW
--
-- It DELETES the legacy 'T808' rows, but only where `claimed_by is null`.
--
-- Deleting a roster row is not the "retire, never delete" rule: that rule is
-- about content_items, whose ids events.content_item_id points at. Nothing in
-- the schema references course_roster -- its only FK points outward, at
-- students -- so an unclaimed row has no dependents and deleting it dangles
-- nothing.
--
-- The `claimed_by is null` guard is the safety. If someone has already signed
-- up as 'T808' between db/037 and this file, that row is LEFT IN PLACE: the
-- delete skips it, the student keeps working, and the query at the bottom
-- reports it so it can be dealt with deliberately (run
-- scripts/reset-test-pupil.mjs, then re-run this file). Silently deleting a
-- claimed roster row would violate course_roster_claimed_by_roll_fkey anyway,
-- but the guard makes the intent explicit rather than relying on the FK to
-- refuse.
--
-- IDEMPOTENT: the insert is `on conflict do nothing`, and the delete matches
-- nothing on a second run.
--
-- PREFLIGHT (read-only, run against live Neon BEFORE applying):
--
--   select id, name, join_code from courses order by id;
--   select course_id, roll_number, claimed_by from course_roster
--    where roll_number = 'T808' or roll_number like 'T808C%'
--    order by course_id, roll_number;
--   select id, roll_number from students where upper(roll_number) like 'T808C%'
--      or upper(roll_number) = 'T808';
--
-- Expect: the courses to seed; the single unclaimed 'T808' row db/037 created;
-- and zero students. A non-null claimed_by, or any student row, means read the
-- "WHAT THIS DOES" note above before applying.
--
-- Run scripts/check-isolation.mjs first. This must land on the pilot line
-- (Neon branch `main`), not on `vault-dev`.

-- 1. Seed the per-course rows. 'T808C' || c.id is built in SQL so the value can
--    never drift from lib/identity/test-pupil.ts's testPupilRoll() -- both are
--    the prefix followed by the course id, with nothing else in between.
insert into course_roster (course_id, roll_number, full_name, added_by)
select
  c.id,
  'T808C' || c.id,
  'T808C' || c.id || ' — reserved test account (not a student)',
  null
from courses c
on conflict (course_id, roll_number) do nothing;

-- 2. Remove the superseded global row, but ONLY where nobody has claimed it.
delete from course_roster
where roll_number = 'T808'
  and claimed_by is null;

-- 3. Report anything left behind, so a claimed legacy row cannot pass unnoticed.
--    Expected result: zero rows.
select course_id, roll_number, claimed_by, claimed_at
from course_roster
where roll_number = 'T808';
