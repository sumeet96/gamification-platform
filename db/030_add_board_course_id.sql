-- Migration 030: crossword_boards.course_id, connection_boards.course_id --
-- scopes the two pooled board tables to the course they were composed for.
--
-- APPLIED 20 Aug 2026 against the live pilot database, with sign-off.
-- Verified on apply: 9 crossword_boards rows and 3 connection_boards rows
-- backfilled to course 8, zero rows left with course_id null in either table.
-- A full replay immediately afterwards was a clean no-op (the guard below
-- returns early once nothing is left to backfill), so idempotency is
-- demonstrated rather than assumed.
--
-- WHY NOW
--
-- Content serving is moving off sources.subject (a derived, lossy string --
-- see db/027's header for why: upload-actions.ts's
-- `courseJoinCode.replace(/[^a-zA-Z0-9_-]/g, '')` collapses distinct join
-- codes like "DT 2026" and "DT2026" onto the same subject) onto a real
-- course_id. db/027 already gave sources that column, and content_items
-- reaches it by join (content_items.source_id not null references
-- sources(id)).
--
-- The pooled board tables cannot reach a course that way. crossword_boards
-- rows with scope='subject' (db/029) have source_id NULL BY DESIGN -- a
-- pooled board spans every deck in the subject, so there is no single
-- source to join through. connection_boards never had a source_id at all;
-- db/011 already scoped it to the whole subject via connection_groups, not
-- a source. Both tables need course_id directly, or the pooled boards --
-- which is all of crossword and all of connections -- become unreachable by
-- course once subject stops being the scoping key.
--
-- THE BACKFILL WINDOW, AGAIN
--
-- Same situation db/027 named: today there is exactly one course (id 8,
-- 'DT-2026'), so every existing board's course is unambiguous. A second
-- course (Business Gamification) is about to be created. Once it has boards
-- of its own, "which course does this board belong to" stops being
-- derivable from the data -- it would have to be guessed or asked, and
-- guessing wrong silently mis-scopes a board (and everything joined to it
-- through events) for the rest of the pilot. The backfill below targets the
-- one known course (id 8) directly, the same way db/027 did, and refuses
-- outright rather than guess if that stops being true -- see GUARD below.
--
-- COLUMN TYPE
--
-- courses.id is bigint (confirmed live via information_schema, see
-- PREFLIGHT). course_id here matches: bigint, with an FK to courses(id).
--
-- NULLABLE, DELIBERATELY
--
-- Neither board table's authoring path (neon-functions/content-processor.ts
-- for crossword, the equivalent Connections composition path) currently
-- passes a course_id on insert -- that wiring is a separate, not-yet-written
-- change, out of scope for this file. A NOT NULL here would make every
-- board insert fail outright the moment this migration applies, darkening
-- both games. course_id therefore stays optional, same posture db/027 took
-- for sources.course_id and for the identical reason.
--
-- BACKFILL
--
-- Sets course_id = 8 on every existing row in both tables (live AND
-- retired) that doesn't already carry one. Retired boards get backfilled
-- too, not just live ones: a retired board is still a row events may point
-- to (events.board_id / question_id, no FK, see db/011/db/013), and losing
-- its course attribution would make "which course was this played in"
-- unanswerable for any student who played it before it was retired. Only
-- rows with course_id still null are touched, so re-running this file after
-- a first successful apply is a no-op (both UPDATEs match zero rows).
--
-- GUARD: REFUSE RATHER THAN GUESS
--
-- The count-of-courses check only runs if there is actual backfill work
-- left to do (some row still has course_id null). This matters for
-- re-runnability across the closing window described above: if this file
-- is applied successfully today (one course, guard passes, all rows
-- backfilled to 8) and is re-applied later after a second course exists,
-- both UPDATEs would already be no-ops -- the guard must not fire in that
-- case, or a correctly-completed migration would start failing on replay.
-- The guard is there for the one scenario it exists to catch: applying
-- this file for the FIRST time after a second course has already been
-- created, where naively backfilling to course 8 would silently mis-scope
-- boards that may belong to the other course. In that case it raises and
-- does nothing -- the backfill then needs a human to state the actual
-- per-board mapping, not a guess encoded here.
--
-- WHAT THIS FILE DELIBERATELY DOES NOT DO
--
-- * No NOT NULL on either course_id (above).
-- * No index on either course_id. Both tables are tiny (crossword_boards: 9
--   rows total, 3 live; connection_boards: 3 rows, all live), so an index
--   would buy nothing measurable yet.
--   SUPERSEDED IN PART, same day: the course_id-filtered serving queries DO
--   now exist (app/api/crossword/board and app/api/connections/board filter
--   `course_id` alongside `retired_at is null`). The index was still not
--   added, deliberately, on row count alone -- not because the query is
--   absent. Revisit when either table grows: the shapes to consider are
--   (course_id, retired_at), or (course_id, scope) for crossword_boards.
-- * SUPERSEDED, same day: this bullet said the two board-authoring paths
--   were not wired to populate course_id on insert. They now are, in the
--   same change set that added the serving filter. Kept here rather than
--   deleted so a reader of the original text knows it was overtaken, not
--   quietly dropped. What it warned about still holds in one respect --
--   until neon-functions/content-processor.ts is redeployed with
--   `npx neonctl deploy`, the OLD function code is still composing boards
--   and still inserts course_id NULL, which the serving filter then makes
--   invisible. Deploy the Neon function BEFORE the Vercel app, never after.
--   The original wording follows: that is required before this column is anything
--   more than a backfilled snapshot, and is out of scope for a schema-only
--   migration.
--
-- PREFLIGHT (read-only, run 20 Aug 2026 against the live Neon database):
--   * courses held exactly 1 row: id 8, name 'Digital Transformation',
--     join_code 'DT-2026'.
--   * courses.id is bigint.
--   * Neither crossword_boards nor connection_boards had a course_id
--     column.
--   * crossword_boards held 9 rows total: 3 live, 6 retired (scope: 8
--     'subject', 1 'source').
--   * connection_boards held 3 rows total, all live.
--   * Every row in both tables carries subject 'DT-2026' -- consistent
--     with there being exactly one course, not evidence that subject is a
--     safe key (see WHY NOW above).

alter table crossword_boards
  add column if not exists course_id bigint references courses(id);

alter table connection_boards
  add column if not exists course_id bigint references courses(id);

do $$
declare
  course_count   int;
  cw_null_count  int;
  cb_null_count  int;
begin
  select count(*) into cw_null_count from crossword_boards where course_id is null;
  select count(*) into cb_null_count from connection_boards where course_id is null;

  if cw_null_count = 0 and cb_null_count = 0 then
    -- Nothing left to backfill -- either this file already ran to
    -- completion, or both tables are empty. No-op regardless of how many
    -- courses exist now; the guard below must not block a replay of an
    -- already-completed backfill.
    return;
  end if;

  select count(*) into course_count from courses;
  if course_count <> 1 then
    raise exception
      'crossword_boards/connection_boards.course_id backfill refused: expected exactly 1 course at backfill time, found %. This migration targets the single known course (id 8) explicitly and will not guess which course owns an unbackfilled board. Backfill the remaining % crossword_boards row(s) and % connection_boards row(s) by hand once the correct per-board course mapping is known.',
      course_count, cw_null_count, cb_null_count;
  end if;

  update crossword_boards
  set course_id = 8
  where course_id is null;

  update connection_boards
  set course_id = 8
  where course_id is null;
end $$;

-- Verify after running (read-only, safe to run anytime).
--
--   select column_name, data_type, is_nullable
--   from information_schema.columns
--   where table_name in ('crossword_boards', 'connection_boards')
--     and column_name = 'course_id';
--     -- expect two rows: bigint, YES (nullable), one per table
--
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--   where conrelid in ('crossword_boards'::regclass, 'connection_boards'::regclass)
--     and contype = 'f';
--     -- expect the two new course_id -> courses(id) foreign keys, alongside
--     -- the pre-existing FKs on both tables
--
--   select count(*) from crossword_boards;
--   select count(*) from connection_boards;
--     -- expect 9 and 3 respectively -- this file adds columns and updates
--     -- rows, it never inserts or deletes
--
--   select course_id, count(*) from crossword_boards group by course_id;
--   select course_id, count(*) from connection_boards group by course_id;
--     -- expect one row each: course_id 8, count 9 / count 3
