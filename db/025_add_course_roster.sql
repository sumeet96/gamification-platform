-- Migration 025: roll-number identity. Adds students.roll_number and the
-- course_roster allowlist that signup claims against.
--
-- APPLIED to Neon project withered-lab-66603855 (Gamification-pilot, the pilot
-- baseline environment) on 15 Aug 2026, and re-run immediately afterwards to
-- confirm idempotence. Verified after: students.roll_number is text/nullable;
-- course_roster exists with the nine constraints listed at the foot; both
-- partial unique indexes carry their WHERE clauses; and this file moved no rows
-- -- students 0, course_enrollments 0, courses 0, events 1 both before and
-- after (that single event is an anonymous session_start with a null
-- student_id, unrelated to this migration).
--
-- Then exercised against the REAL schema inside a rolled-back transaction, 11
-- checks, all passing: the three-write claim CTE succeeds; students.roll_number
-- arrives from the claim rather than a parameter; a second claim on the same
-- roll returns zero rows and creates no orphan student; an unrostered roll
-- returns zero rows; a same-course second claim is blocked by
-- course_roster_claimed_by_idx (23505); a CROSS-COURSE attempt by one student
-- to claim another student's roll is blocked by
-- course_roster_claimed_by_roll_fkey (23503); and the normalisation CHECK
-- rejects 'g25111', 'G25-111' and '' (23514). The database was left empty.
--
-- Additive only: one nullable column, three indexes, one unique constraint,
-- one new table. No column is dropped or narrowed, no existing row is read or
-- written, and there is no UPDATE or DELETE in this file.
--
-- Every statement is idempotent, so re-running is safe -- but idempotent is not
-- the same as convergent, and the difference matters. `create table if not
-- exists` SKIPS SILENTLY if a table of that name already exists with a
-- different shape; it does not correct it. The verify block at the foot
-- therefore checks column types and nullability, not merely that the objects
-- exist, because "it ran without error" would otherwise be compatible with a
-- wrong schema left behind by an earlier partial run.
--
-- WHY THIS EXISTS
--
-- Student signup requires an email and a shared course join code. `students`
-- is unique on lower(email) only, so one person can create unlimited accounts
-- using plus-addressing (me+1@gmail.com, me+2@gmail.com, ...), each of which
-- is a distinct string, passes the index, and draws its OWN experimental arm
-- on course_enrollments.experimental_arm.
--
-- That is not merely an abuse problem. It puts one human in BOTH arms of a
-- between-subjects design, makes N unverifiable (the paper will claim 110; the
-- true figure is unknowable), and is undetectable after the fact because
-- nothing links two accounts back to one person. It is the same class of
-- unfixable-at-analysis error that differential attrition would have been, and
-- DECISIONS.md rejected a no-timer control precisely to avoid that class.
--
-- Email verification does NOT fix it: a verified me+1@gmail.com is a real,
-- deliverable, verified address. Roll numbers do, because they are
-- institution-issued, finite, and one-to-one with humans.
--
-- Separately, the join code is a shared secret: anyone who obtains it can
-- enroll without being in the class. The roster closes that too, since a
-- stranger would also need a roll number that is on the list and unclaimed.
--
-- WHY roll_number LIVES ON students, NOT ON course_enrollments
--
-- The attack is one human minting many accounts. course_enrollments cannot
-- stop that: it is keyed (student_id, course_id), and a second students row
-- with a plus-addressed email is a different student_id, so a per-enrollment
-- roll number would accept the same roll twice as two different people. A
-- per-course roster claim would block the second claim ON THAT COURSE, which
-- looks sufficient while exactly one course exists -- and silently stops being
-- sufficient the moment the instructor creates a second one (a rehearsal
-- course, a second section). The same person then claims their roll in both
-- and exists twice, with two independent arm draws. That is the precise
-- failure this migration exists to prevent, reintroduced by a schema shape
-- nobody would think to re-check.
--
-- On students, the invariant is unconditional: one roll number, one person,
-- one row. Roll numbers embed the joining year (G25111 = programme letters +
-- 25 + serial), so cross-cohort collision is not a concern, which is what
-- makes global uniqueness safe rather than merely convenient.
--
-- WHY roll_number IS NULLABLE, DELIBERATELY
--
-- The database is empty today, so NOT NULL would be free to add and is still
-- the wrong call. Presence is already guaranteed structurally by the signup
-- statement: the students row is inserted `select ... from claim`, taking its
-- roll_number from the claimed roster row, so that path physically cannot
-- produce a null. A blanket NOT NULL therefore buys nothing on top of the
-- insert's shape, and adds a way for a future seed, demo or
-- instructor-created account to fail hard at an inconvenient moment.
-- Uniqueness does the real work; presence is a property of the one insert
-- path. This is the "an over-strict guard destroys yield as surely as a loose
-- one lets bad data through" rule from AGENTS.md, applied to schema.
--
-- The unique index is PARTIAL (`where roll_number is not null`) for the same
-- reason -- so any future row without a roll number does not collide with
-- another such row.
--
-- VERIFIED BEFORE WRITING THIS FILE (spike, 15 Aug 2026)
--
-- Run in a throwaway `spike_a0` schema against this database, then dropped;
-- `public` was neither read nor written. Four things reasoning alone should
-- not settle, all confirmed:
--
--   1. The claimed_by foreign key to a students row inserted BY THE SAME
--      STATEMENT resolves correctly, with `deferrable initially deferred`.
--   2. `insert into students (...) select $1, ..., c.roll_number from claim c`
--      infers parameter types correctly through the Neon HTTP driver. This
--      needed checking because existing signup uses `values (...)`, which is a
--      different inference path.
--   3. On a genuine concurrent double claim (two sessions, one uncommitted),
--      the loser BLOCKS on the row lock, then returns ZERO ROWS rather than
--      raising -- so `where claimed_by is null` is itself the lock and no
--      application-level "is it claimed?" read is needed or wanted.
--   4. NeonDbError.constraint carries the unique INDEX name
--      ('students_roll_number_upper_idx'), distinct from
--      'students_email_lower_idx', so 23505 can be branched on it rather than
--      by string-matching .detail.
--
-- WHY THE CLAIM IS TIED TO THE STUDENT'S OWN ROLL NUMBER
--
-- claimed_by alone would let a student holding one roll claim a roster row for
-- a DIFFERENT roll. Not reachable through signup today -- that path inserts the
-- student and the claim in one statement, taking roll_number from the claimed
-- row -- but it becomes reachable the moment an "enroll an existing account in
-- a second course" flow exists, which is a named future capability. Student
-- G25111 could then claim G25222 on course 2: the primary key permits it
-- (different roll), course_roster_claimed_by_idx permits it (different course),
-- the pair CHECK permits it, and students_roll_number_upper_idx is never
-- consulted. The real G25222 is locked out of the study with no trace.
--
-- The composite foreign key below makes that unrepresentable rather than
-- merely unreached. It needs a unique key on students (id, roll_number) to
-- point at; id is already the primary key, so that constraint is free in
-- practice and exists only to be a valid FK target. Both are additive and
-- essentially free on an empty table, and neither can be added cheaply once
-- 110 enrollments exist -- the same one-time-window argument that motivates
-- doing any of this now.
--
-- Note the FK is MATCH SIMPLE (the default): when claimed_by is null the
-- constraint is not enforced at all, which is exactly right for an unclaimed
-- roster row whose roll_number is non-null.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- * No NOT NULL on students.roll_number (above).
-- * No backfill. There is nothing to backfill; if that ever changes, a
--   backfill is a separate, non-additive decision.
-- * No database-side protection against DELETING a claimed roster row. Only
--   the application refuses that (its delete carries `and claimed_by is null`).
--   course_roster is the REFERENCING side of its foreign keys, so no ON DELETE
--   clause here governs `delete from course_roster` -- that always succeeds.
--   Do not read the FKs below as a guarantee they do not provide.
-- * No sources.course_id. The review queue being unfiltered by course is a
--   real, separate defect (see docs/CURRENT_STATE.md); folding a migration for
--   it into this one would couple two unrelated reviews.
-- * No change to login. Login stays email-only.

alter table students
  add column if not exists roll_number text;

-- One roll number, one person, case-insensitively. Partial so that rows
-- without a roll number (seeds, demos) do not collide with each other.
create unique index if not exists students_roll_number_upper_idx
  on students (upper(roll_number))
  where roll_number is not null;

-- Exists purely to be a valid target for course_roster's composite foreign key
-- below. id is already the primary key, so this constrains nothing new.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'students_id_roll_number_key'
      and conrelid = 'students'::regclass
  ) then
    alter table students
      add constraint students_id_roll_number_key unique (id, roll_number);
  end if;
end $$;

-- The allowlist. roll_number is stored ALREADY NORMALISED by
-- lib/identity/roll-number.ts -- the same function signup runs on what the
-- student types. If those two ever diverge, no student can match any roster
-- row, so the normaliser is deliberately a single shared module.
create table if not exists course_roster (
  course_id    bigint      not null references courses(id),
  roll_number  text        not null,
  full_name    text,
  -- No standalone `references students(id)` here: the composite foreign key
  -- below is strictly stronger and already implies it. Two overlapping FKs on
  -- one column is a thing a later reader has to untangle for no benefit.
  claimed_by   text,
  claimed_at   timestamptz,
  added_by     text        references instructors(id),
  added_at     timestamptz not null default now(),

  primary key (course_id, roll_number),

  -- A half-written claim must not be representable.
  constraint course_roster_claim_pair_check
    check ((claimed_by is null) = (claimed_at is null)),

  -- The stored key must already be in canonical form. The app normalises via
  -- lib/identity/roll-number.ts, whose output alphabet is exactly [A-Z0-9]+, so
  -- this rejects nothing the normaliser can produce -- it exists to catch a
  -- writer that BYPASSES it (a seed, a manual fix, a future import). Without
  -- it, storing 'g25-111' or '' fails silently and permanently: the claim is an
  -- exact match, so that student is simply told they are not on the class list,
  -- forever. Loud at write time beats silent at signup.
  constraint course_roster_roll_number_normalised_check
    check (roll_number ~ '^[A-Z0-9]+$'),

  -- A claim must be BY the student whose own roll number this is -- see the
  -- header. MATCH SIMPLE, so unclaimed rows (claimed_by null) are exempt.
  constraint course_roster_claimed_by_roll_fkey
    foreign key (claimed_by, roll_number)
    references students (id, roll_number)
    deferrable initially deferred
);

-- One claim per student per course, enforced at the table rather than left as
-- a consequence of students_roll_number_upper_idx.
create unique index if not exists course_roster_claimed_by_idx
  on course_roster (course_id, claimed_by)
  where claimed_by is not null;

-- Verify after running (read-only, safe to run anytime).
--
-- These check SHAPE, not just existence, because `create table if not exists`
-- skips silently over a table of the same name with different columns:
--
--   select column_name, data_type, is_nullable
--   from information_schema.columns
--   where table_name = 'students' and column_name = 'roll_number';
--     -- expect one row: text, YES (nullable)
--
--   select column_name, data_type, is_nullable
--   from information_schema.columns
--   where table_name = 'course_roster' order by ordinal_position;
--     -- expect exactly: course_id bigint NO, roll_number text NO,
--     --                 full_name text YES, claimed_by text YES,
--     --                 claimed_at timestamptz YES, added_by text YES,
--     --                 added_at timestamptz NO
--
--   select indexname, indexdef from pg_indexes
--   where indexname in ('students_roll_number_upper_idx', 'course_roster_claimed_by_idx');
--     -- expect both, each carrying its WHERE clause
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid = 'course_roster'::regclass order by conname;
--     -- expect the PK, the course_id and added_by FKs, the composite
--     -- (claimed_by, roll_number) FK marked DEFERRABLE, the pair CHECK, and
--     -- the normalised-alphabet CHECK
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conname = 'students_id_roll_number_key';
--     -- expect UNIQUE (id, roll_number) -- the composite FK's target
--
--   select count(*) from course_roster;
--     -- expect 0: this file creates an empty table and moves no rows
--
--   select count(*) from students where roll_number is not null;
--     -- expect 0: adding a nullable column writes nothing
