-- Migration 032: events_course_attribution CHECK constraint -- ties
-- events.student_id and events.course_id together.
--
-- WHAT THIS MEANS
--
-- An event attributed to a student is always attributed to a course.
-- Student and course are attributed together or not at all -- never half.
-- Concretely: `student_id is null or course_id is not null`. A row is free
-- to carry neither (both null) or both (both set); a row with a student_id
-- but no course_id is the one shape this constraint makes unrepresentable.
--
-- WHY NOT A BARE NOT NULL ON course_id
--
-- app/api/events/route.ts deliberately downgrades a row to student_id = null
-- when the tab's client_student_id disagrees with the session cookie -- the
-- scenario is two students, two browser tabs, one shared/stale session
-- cookie. The route keeps the row rather than dropping it (comment at that
-- file, line ~44: "we downgrade the row to..."), because a discarded event
-- is a silently missing data point in the research dataset, whereas a row
-- with student_id null is visibly unattributed and can be filtered out or
-- inspected later. A bare `course_id not null` would have silently reversed
-- that deliberate behaviour: the moment client_student_id disagreed with the
-- cookie, the insert would fail outright (course_id can't be resolved
-- without a student to look up in course_enrollments either), turning a
-- deliberately-degraded-but-kept row into a dropped request. The CHECK
-- constraint here preserves the existing behaviour instead of overriding
-- it: that downgrade path nulls student_id and course_id together, which is
-- exactly the shape this constraint allows.
--
-- WHY TWO FILES, AND THE APPLY ORDER THAT MATTERS
--
-- db/031 added events.course_id as a nullable, unconstrained column and
-- backfilled it for existing rows. It is safe to apply against the
-- currently-deployed app as-is, because that app's insert path
-- (app/api/events/route.ts) does not populate course_id yet -- new rows
-- simply land with course_id null, same as before db/031 in every respect
-- that matters to the running app.
--
-- This file is NOT safe to apply yet, for exactly that reason. If this
-- constraint lands while the OLD app (the one deployed right now) is still
-- writing student-attributed events with course_id null, every one of those
-- inserts starts violating `student_id is null or course_id is not null`
-- and the app begins throwing on event logging -- silently breaking the
-- research dataset's write path, which is the one thing everything else in
-- this schema exists to protect.
--
-- Apply this file ONLY AFTER the app that populates course_id on insert
-- (the parallel, in-flight change to app/api/events/route.ts /
-- lib/log/logEvent.ts) is deployed to Vercel and confirmed writing
-- course_id on new student-attributed events. Confirm with:
--   select count(*) from events
--   where created_at > now() - interval '10 minutes'
--     and student_id is not null and course_id is null;
--     -- expect 0 once the new app has been live long enough to have
--     -- written at least one event
-- before running this file.
--
-- NOT VALID + VALIDATE CONSTRAINT, NOT A PLAIN ADD CONSTRAINT
--
-- `alter table ... add constraint ... check (...) not valid` adds the
-- constraint and enforces it for all NEW writes immediately, but does not
-- scan/lock the existing table to check old rows -- that happens in the
-- separate `validate constraint` statement, which takes a lesser lock (SHARE
-- UPDATE EXCLUSIVE, not ACCESS EXCLUSIVE) and does not block concurrent
-- reads/writes on events for its duration. events is the write path for
-- every active session; a plain `add constraint ... check (...)` would take
-- the heavier lock while scanning the whole table (thousands of rows by the
-- time this is safe to apply) and briefly stall live event inserts. This is
-- the standard Postgres pattern for adding a validated CHECK to a live,
-- actively-written table without downtime.
--
-- IDEMPOTENT
--
-- Guarded on pg_constraint by name, so re-running this file after a
-- successful apply is a no-op (skips both the ADD and the VALIDATE).
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- * No new column, no backfill -- db/031 already did both. This file is the
--   constraint only, deferred to its own migration precisely so the two
--   apply times can differ (see APPLY ORDER above).
-- * No touch to app/api/events/route.ts or lib/log/logEvent.ts -- populating
--   course_id on insert is the parallel change this file's apply order
--   depends on, not something this file does itself.
--
-- PREFLIGHT before applying this file specifically (in addition to db/031's
-- own preflight, already satisfied if db/031 is applied):
--   * db/031 has been applied (events.course_id exists, backfilled, indexed).
--   * The app deployed to Vercel populates course_id on every new
--     student-attributed event insert -- confirm with the query above.
--   * select count(*) from events where student_id is not null and
--     course_id is null; expect 0 -- if not, `validate constraint` below
--     will fail and name nothing (it isn't diagnostic like db/031's guard),
--     so re-run db/031's own post-backfill guard-2 diagnostic query first to
--     find the offending student_id(s).

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_course_attribution'
      and conrelid = 'events'::regclass
  ) then
    alter table events add constraint events_course_attribution
      check (student_id is null or course_id is not null) not valid;
  end if;
end $$;

alter table events validate constraint events_course_attribution;

-- Verify after running (read-only, safe to run anytime).
--
--   select conname, pg_get_constraintdef(oid), convalidated
--   from pg_constraint
--   where conrelid = 'events'::regclass and conname = 'events_course_attribution';
--     -- expect one row: check ((student_id IS NULL) OR (course_id IS NOT NULL)),
--     -- convalidated = true
--
--   select count(*) from events
--   where student_id is not null and course_id is null;
--     -- expect 0 -- if this were non-zero, the VALIDATE CONSTRAINT statement
--     -- above would already have failed the whole migration
