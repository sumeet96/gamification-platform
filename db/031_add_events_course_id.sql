-- Migration 031: events.course_id -- attributes each event row to the course
-- it was generated in.
--
-- WHY NOW
--
-- events is the research dataset (schema.sql's own comment on the table: "the
-- research dataset"), and today no row in it can be joined to a course at
-- all. db/030 scoped crossword_boards and connection_boards to course_id, and
-- db/027 scoped sources the same way, but the event log -- the table every
-- per-question research question actually reads -- was left behind. That gap
-- closes now, for the same reason db/027 and db/030 both gave: today is the
-- last day the backfill is unambiguous. There is exactly one course (id 8,
-- 'DT-2026'). A second course (Business Gamification) is about to exist, and
-- the instant it does, "which course was this event logged under" stops
-- being derivable from the data -- it would have to be guessed or asked, and
-- guessing wrong silently mis-attributes research rows for the rest of the
-- pilot, which is a far worse failure than mis-scoping a board (db/030) or a
-- source (db/027): those are serving-filter mistakes an instructor can
-- notice; a mis-attributed event is a corrupted data point in the paper that
-- nobody will notice until analysis.
--
-- COLUMN TYPE
--
-- courses.id is bigint (bigserial, db/022; confirmed live via
-- information_schema by db/027's and db/030's preflights, and again here --
-- see PREFLIGHT below). course_id here matches: bigint, with an FK to
-- courses(id). This is events' second FK; its only other one is
-- events.student_id -> students(id) (see AGENTS.md: "events has exactly one
-- FK, to students, which is why a student cannot be deleted while their
-- events exist" -- that sentence is now stale by one FK as of this file, and
-- should be updated wherever it's asserted).
--
-- NULLABLE, DELIBERATELY -- AND NOT JUST FOR THE USUAL REASON
--
-- events.student_id is itself nullable (schema.sql: "nullable, still
-- populated per-request") and app/api/events/route.ts deliberately writes
-- student_id = null when a tab's client_student_id disagrees with the
-- session cookie -- see db/032's header for the full mechanism. Any row with
-- student_id null has no student to join to course_enrollments through, so
-- it cannot be backfilled here even in principle: course_id null is the only
-- honest value for those rows. Separately, this migration does not touch
-- app/api/events/route.ts's insert path at all (that is out of scope for a
-- schema-only file, and another change is wiring it), so EVERY new event
-- written by the currently-deployed app -- student-attributed or not --
-- lands with course_id null until that wiring ships. A NOT NULL here would
-- make every one of those inserts fail outright the moment this migration
-- applies, breaking event logging app-wide. course_id therefore stays
-- optional. db/032's CHECK constraint (applied later, after the app is
-- redeployed) is what later ties student_id and course_id together without
-- ever using NOT NULL -- see that file for why.
--
-- BACKFILL: VIA course_enrollments, NOT A HARDCODED course_id
--
-- Unlike db/027 and db/030, which stamped every unbackfilled row with the
-- literal known course id (8), this backfill joins course_enrollments on
-- student_id and takes that row's course_id. Sources and boards have no
-- student to join through -- a source is uploaded by an instructor, a board
-- is composed for a subject -- so stamping the one known course was the only
-- available key. An event DOES carry a student (when student_id is not
-- null), and that student's own enrollment is a strictly more precise
-- attribution than "the one course that happens to exist right now": it is
-- correct by construction even in a hypothetical where events from more than
-- one course's students were mixed in this table, not merely correct because
-- there is currently nothing else it could be. It also means this backfill
-- would still be correct (for student-attributed rows) even after a second
-- course exists, unlike db/027/db/030's approach -- though the guards below
-- still refuse in that case, because a fresh course changes what "exactly
-- one course" protects against for the UNattributed-by-enrollment case (see
-- next paragraph) and because matching db/027/db/030's refuse-rather-than-
-- guess posture is more valuable than the marginal precision gained by
-- proceeding.
--
-- order by enrolled_at asc limit 1: a student can in principle hold more
-- than one course_enrollments row (the table's PK is (student_id,
-- course_id), not student_id alone). lib/auth/current-student.ts:104
-- (getCurrentStudentCourseId) resolves the same "a student, which course"
-- question at request time with `order by enrolled_at asc limit 1`, and the
-- backfill below uses the identical ordering so a student's events are
-- attributed to the same course the live app would have scoped their
-- session to, deterministically -- not to whichever enrollment row happens
-- to sort first with no ORDER BY, which is what plain SQL would otherwise do
-- and which could silently differ between two runs of this same file.
--
-- GUARD 1: REFUSE RATHER THAN GUESS (before backfill)
--
-- Two checks, both before any row is touched: the course-count check
-- (below) and a dual-enrollment tripwire (in the code, labelled GUARD 1b)
-- that is provably vacuous today -- see its inline comment -- but exists so
-- the ORDER BY tiebreak two paragraphs above is never silently relied on
-- once dual enrollment becomes possible.
--
-- Same shape as db/027/db/030's guard, and the same reason: refusing to run
-- against more than one course beats guessing. Here it additionally protects
-- rows the join can't reach at all -- an event whose student has zero
-- course_enrollments rows would be left at course_id null by the UPDATE
-- regardless of how many courses exist, and with only one course in
-- existence a human reviewing that gap can safely conclude "this student
-- was never enrolled anywhere," which stops being a safe conclusion once a
-- second course exists (it could instead mean "enrolled in the other
-- course, and something about the join is broken"). Refusing to even attempt
-- the backfill once a second course exists keeps that diagnosis unambiguous.
--
-- GUARD 2: PROVE THE BACKFILL WAS COMPLETE (after backfill) -- NEW, not in
-- db/027 or db/030
--
-- db/032 depends on every student-attributed event carrying a course_id --
-- its CHECK constraint is exactly `student_id is null or course_id is not
-- null`. That precondition must be PROVEN here, not assumed, because the
-- join-based backfill (unlike db/027/db/030's blanket stamp) can genuinely
-- leave rows behind: any event whose student_id is not null but who has NO
-- course_enrollments row at all (enrolled nowhere, or a data-integrity gap)
-- will not match the join and will keep course_id null. If db/032 were
-- applied over an unnoticed gap like that, its constraint would immediately
-- fail to validate against live data with no clear diagnostic pointing at
-- which student caused it. This second guard raises with the exact
-- student_id(s) left behind, so that failure surfaces here, at backfill
-- time, with an actionable answer, instead of at db/032's VALIDATE CONSTRAINT
-- step with none.
--
-- INDEX: events_course_idx, UNLIKE db/027's/db/030's UNINDEXED course_id
--
-- sources.course_id and crossword_boards/connection_boards.course_id were
-- deliberately left unindexed (db/027, db/030) because those are small
-- tables (9, 9, 3 rows) whose course_id exists to serve one filtered lookup
-- each -- a query that scans the whole table either way. events is
-- different on both axes: it is the analysis table the paper's queries run
-- against directly, it grows every session (133 rows already, pre-pilot,
-- from 3 dummy students -- a real cohort of ~110 students over a term will
-- be orders of magnitude larger), and the query shape research analysis
-- actually needs is "give me every event for course X" as a first filter
-- before joining to session/question/points -- exactly what course_id
-- exists to answer. An index here is not speculative; it is the query the
-- column was added for.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- * No NOT NULL and no CHECK constraint on course_id -- see NULLABLE above.
--   The CHECK ships separately as db/032, applied only after the app that
--   populates course_id on new inserts is deployed. See that file's header
--   for the full apply-order reasoning.
-- * No touch to app/api/events/route.ts or lib/log/logEvent.ts -- wiring the
--   insert path to populate course_id on new events is a parallel, in-flight
--   change and out of scope for a schema-only migration.
--
-- OPTION CONSIDERED AND REJECTED: `not null default 8`
--
-- `alter table events add column course_id bigint not null default 8
-- references courses(id)` would remove the deploy-order window entirely --
-- no app redeploy to wait for, no interim period where new rows write
-- course_id null. Rejected anyway: it converts a loud omission (an insert
-- that plainly doesn't set course_id, caught by db/032's CHECK once that
-- ships) into a silent wrong value -- every future course's events would
-- default to course 8 unless every insert path remembers to override it,
-- and a missed call site would misattribute real research data with no
-- error, no log line, nothing to grep for. The whole point of db/032's CHECK
-- is a structural guarantee ("attributed together or not at all"); a DEFAULT
-- guesses instead of enforcing, which is exactly the posture db/027/db/030's
-- guards already reject for the analogous board/source backfills. Not
-- reconsidering this without discussing it here first.
--
-- NO NEON FUNCTION DEPLOY REQUIRED FOR THIS CHANGE
--
-- AGENTS.md's standing rule ("deploy the Neon function BEFORE the app,
-- never after") does not apply to this migration. It exists because
-- neon-functions/content-processor.ts composes boards and needs new columns
-- present before it writes rows that depend on them (db/030's case:
-- course_id on crossword_boards/connection_boards). content-processor.ts
-- writes zero rows to events -- confirmed by grep, its only match on the
-- word "events" is a comment at line ~1307, not a write. events is written
-- exclusively by app/api/events/route.ts (a Vercel route, not the Neon
-- function), so this migration's only dependency is the Vercel app
-- redeploy described in db/032's header, not a `npx neonctl deploy`. Stated
-- explicitly so a future reader comparing this change against the standing
-- rule concludes the step was correctly judged inapplicable, not skipped by
-- oversight.
--
-- PREFLIGHT (read-only; expected live state per the task brief -- confirm
-- against Neon before applying):
--   * events has no course_id column.
--   * courses holds exactly 1 row: id 8, join_code 'DT-2026'.
--   * courses.id is bigint.
--   * events holds 133 rows: 120 belonging to 3 dummy students, all of whom
--     are enrolled in course 8 via course_enrollments, plus 13 rows with
--     student_id null which stay course_id null by design (see NULLABLE).
--   * events.student_id is nullable and references students(id) -- events'
--     only FK before this file.
--
-- Suggested read-only preflight, run before applying:
--   select column_name, data_type, is_nullable from information_schema.columns
--   where table_name = 'events' and column_name = 'course_id';
--     -- expect zero rows (column doesn't exist yet)
--   select count(*) from courses;
--     -- expect 1
--   select count(*) from events;
--     -- expect 133
--   select count(*) from events where student_id is not null
--     and student_id not in (select student_id from course_enrollments);
--     -- expect 0 -- if not, guard 2 below will raise and name the gap

alter table events
  add column if not exists course_id bigint references courses(id);

do $$
declare
  events_null_count   int;
  course_count         int;
  orphan_student_count int;
  orphan_students      text;
begin
  -- `student_id is not null` is load-bearing, not a tidy-up. Rows with
  -- student_id null (13 of them live as of 21 Aug 2026 -- the tab-mismatch
  -- downgrade path) keep course_id null FOREVER by design: db/032's CHECK
  -- exempts them precisely because there is no student to join through. So
  -- `count(*) where course_id is null` never reaches 0, even after a fully
  -- successful backfill -- it bottoms out at 13. Counting those rows here
  -- would defeat the early return entirely: a replay after a second course
  -- exists would fall through to the course_count guard below and raise,
  -- reporting an already-completed backfill as a refusal. Scoped this way,
  -- the count reaches 0 exactly when there is genuinely nothing left to do.
  select count(*) into events_null_count
  from events
  where course_id is null and student_id is not null;

  if events_null_count = 0 then
    -- Nothing left to backfill -- either this file already ran to
    -- completion, or events holds no student-attributed rows. No-op
    -- regardless of how many courses exist now; the refuse-rather-than-guess
    -- guard below must not block a replay of an already-completed backfill,
    -- same posture as db/030's equivalent early return.
    return;
  end if;

  select count(*) into course_count from courses;
  if course_count <> 1 then
    raise exception
      'events.course_id backfill refused: expected exactly 1 course at backfill time, found %. This migration attributes each event to its student''s own course_enrollments row rather than a hardcoded course id, but that only removes the ambiguity for rows whose student has an enrollment -- it does not make guessing safe for rows that don''t. With more than one course now in existence, a gap in the join can no longer be safely read as "unenrolled anywhere"; it could instead mean "enrolled in the other course, join is broken." % events row(s) still have course_id null. Backfill by hand once the correct per-event course mapping is known, or investigate why course_count changed before re-running this file.',
      course_count, events_null_count;
  end if;

  -- GUARD 1b: dual-enrollment tripwire. course_enrollments' primary key is
  -- (student_id, course_id) (db/022), not student_id alone, so a student
  -- CAN hold more than one enrollment row -- and with more than one course
  -- about to exist, dual enrollment is the expected near-term case this
  -- whole slice of work exists to handle correctly. With course_count = 1
  -- just proven above, dual enrollment is provably impossible today (a
  -- student can't hold two enrollment rows to the same one course, since
  -- (student_id, course_id) is the PK), so this check costs nothing now and
  -- exists purely as a tripwire for the day it stops being vacuous. It
  -- guards rather than encodes a tiebreak deliberately: the backfill below
  -- already resolves "a student, which course" deterministically via
  -- `order by enrolled_at asc limit 1` (matching
  -- lib/auth/current-student.ts:104), but baking that tiebreak into a
  -- migration would silently fix a rule the application resolver is free to
  -- change later. If this ever fires, the right fix is to re-derive each
  -- affected event's course from session/request context, not to adjust
  -- the ORDER BY here and rerun.
  if exists (
    select 1 from course_enrollments group by student_id having count(*) > 1
  ) then
    raise exception
      'events.course_id backfill refused: at least one student holds more than one course_enrollments row, so "which course does this student''s event belong to" is no longer unambiguous from the enrollment table alone. This migration will not silently pick one via ORDER BY under those conditions. Resolve per-student course attribution by hand (session/request context, not enrollment order) before re-running this file.';
  end if;

  -- order by enrolled_at asc limit 1 mirrors
  -- lib/auth/current-student.ts:104 (getCurrentStudentCourseId), which
  -- resolves the same "a student, which course" question at request time
  -- with the same ordering -- see header for why a student can in principle
  -- hold more than one course_enrollments row and why this must be
  -- deterministic.
  update events e
  set course_id = ce.course_id
  from (
    select distinct on (student_id) student_id, course_id
    from course_enrollments
    order by student_id, enrolled_at asc
  ) ce
  where e.student_id = ce.student_id
    and e.course_id is null;

  -- GUARD 2 (post-backfill): prove no student-attributed event was left
  -- behind. This is the precondition db/032's CHECK constraint depends on --
  -- see this file's header for why it must be proven here, not assumed.
  select count(*), string_agg(distinct student_id, ', ')
  into orphan_student_count, orphan_students
  from events
  where student_id is not null
    and course_id is null;

  if orphan_student_count > 0 then
    raise exception
      'events.course_id backfill incomplete: % student-attributed event row(s) still have course_id null after backfill, for student_id(s): %. Each of these students has no course_enrollments row for the join to match -- either they were never enrolled, or there is a data-integrity gap. db/032''s CHECK constraint (student_id is null or course_id is not null) depends on this being zero; investigate and resolve these students'' enrollment state before applying db/032.',
      orphan_student_count, orphan_students;
  end if;
end $$;

-- events is the analysis table research queries run against directly and
-- will always be filtered/grouped by course first -- see INDEX above for why
-- this gets one where db/027's/db/030's course_id columns deliberately did
-- not.
create index if not exists events_course_idx on events (course_id);

-- Verify after running (read-only, safe to run anytime).
--
--   select column_name, data_type, is_nullable
--   from information_schema.columns
--   where table_name = 'events' and column_name = 'course_id';
--     -- expect one row: bigint, YES (nullable)
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'events'::regclass and contype = 'f';
--     -- expect two foreign keys: the pre-existing student_id -> students(id),
--     -- and the new course_id -> courses(id)
--
--   select indexname from pg_indexes
--   where tablename = 'events' and indexname = 'events_course_idx';
--     -- expect one row
--
--   select course_id, count(*) from events group by course_id;
--     -- expect two rows: course_id 8 with count 120, and a null course_id
--     -- alongside it if any event has student_id null -- expected, see
--     -- NULLABLE above, not a bug)
--
--   select count(*) from events
--   where student_id is not null and course_id is null;
--     -- expect 0 -- this is exactly what guard 2 above already proved; a
--     -- non-zero result here after a successful apply would mean something
--     -- inserted new student-attributed rows between apply and this check
