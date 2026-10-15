-- Schema for the adaptive learning game (Neon Postgres).
-- Apply with:  psql "$DATABASE_URL" -f db/schema.sql   (or paste into the Neon SQL editor)
--
-- This file is the canonical "current shape" snapshot. Changes ship as numbered
-- migrations under db/ (see db/001_add_students.sql for the first one) and are
-- folded into this file so it stays true without needing to replay history.

-- Questions generated from source material (a book PDF). Falls back to the seed
-- bank in lib/game/questions.ts when this table is empty.
create table if not exists questions (
  id          text primary key,
  source      text,                                   -- e.g. the PDF / book name
  topic       text,
  difficulty  int  not null check (difficulty between 1 and 5),
  prompt      text not null,
  options     jsonb not null,                         -- string[]
  answer      int  not null,                          -- index into options
  format      text not null default 'plain'
                check (format in ('plain', 'latex', 'markdown')),
                                                        -- added in db/002_add_question_format.sql;
                                                        -- the renderer switches on this
  created_at  timestamptz default now()
);

-- Authenticated students (added in db/001_add_students.sql). Opaque `id` keeps
-- email out of the event log entirely, so the research dataset carries no
-- direct identifier.
create table if not exists students (
  id             text primary key,          -- opaque identifier, e.g. 's_' || encoded random. NOT the email.
  email          text not null,             -- app normalizes (lowercases) before insert; see unique index below
  password_hash  text not null,             -- scrypt output, format "salt:hash" as hex
  name           text,
  phone          text,
  -- Age covariate for the research. MANDATORY at signup since 29 Aug 2026
  -- (lib/identity/student-profile.ts enforces it in both the form and the route).
  -- The column stays NULLABLE on purpose: rows created before that date, and the
  -- pre-pilot test students, legitimately have no value, and migrations here are
  -- additive only -- a NOT NULL would fail against them. Absence therefore means
  -- "enrolled before the field was required", not "declined to answer".
  dob            date,
  gender         text,
  education      text,
  learning_goals text,
  -- Institution-issued roll number, e.g. 'G25111'. Added by db/025. Stored
  -- ALREADY NORMALISED by lib/identity/roll-number.ts. Nullable on purpose:
  -- presence is guaranteed structurally by the signup statement, which selects
  -- it from the claimed roster row, so NOT NULL would only add a way for a
  -- future seed or demo account to fail hard. See db/025 for the full argument.
  roll_number    text,
  consented_at   timestamptz,               -- null means consent not given; never defaulted
  created_at     timestamptz default now()
);

-- Case-insensitive uniqueness backstop — see db/001_add_students.sql for why
-- this is an expression index rather than a plain `unique` on the column.
create unique index if not exists students_email_lower_idx on students (lower(email));

-- One roll number, one person, case-insensitively (db/025). This is what stops
-- one human minting several accounts with plus-addressed emails and drawing an
-- independent experimental arm on each. Partial so rows without a roll number
-- do not collide with each other.
create unique index if not exists students_roll_number_upper_idx
  on students (upper(roll_number))
  where roll_number is not null;

-- Exists purely to be a valid target for course_roster's composite foreign key
-- (db/025). id is already the primary key, so this constrains nothing new.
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

-- Per-interaction event log — the research dataset (per-question grain + round/session markers).
create table if not exists events (
  id                bigserial primary key,
  session_id        text not null,
  student_id        text references students(id),     -- from auth (login/signup); nullable, still populated per-request
  event_type        text not null,                    -- session_start | round_start | question_answered | round_continue | round_stop
  game_type         text,                             -- 'quiz' (future: crossword, word-search, ...)
  mode              text,                             -- rapid | normal
  lever             text,                             -- adaptive | time | none | unresolved -- see
                                                        -- events_lever_check below (db/041) for the
                                                        -- full vocabulary; 'none' (genuinely
                                                        -- unassigned/no lever) and 'unresolved'
                                                        -- (arm lookup failed) must never be collapsed
  round             int,
  question_id       text,
  difficulty_level  int,
  time_limit        int,                              -- seconds allowed (time mode)
  time_taken_ms     int,
  is_correct        boolean,
  points_delta      int,                              -- net delta for this answer (+20 / -10)
  negative_applied  boolean,
  net_after         int,
  created_at        timestamptz default now()
);

create index if not exists events_session_idx        on events (session_id);
create index if not exists events_type_idx            on events (event_type);
create index if not exists events_student_idx         on events (student_id);
create index if not exists events_session_round_idx   on events (session_id, round);

-- events.course_id is added further down, by db/031_add_events_course_id.sql
-- (folded in below the courses table, which it references and which is
-- defined much later in this file -- see that block for the full comment).
-- db/032_add_events_course_attribution_check.sql adds a CHECK tying it to
-- student_id. APPLIED AND VALIDATED -- confirmed live against Neon 21 Aug
-- 2026 (see the comment beside events.course_id's fold-in below for the
-- exact probe and result) -- and folded in as executable DDL at that same
-- location, the guarded ADD CONSTRAINT ... NOT VALID + VALIDATE CONSTRAINT
-- pair db/032 itself runs.

-- The following events columns were added in db/004_add_event_metrics.sql, all
-- nullable and additive. question_id (above) is unchanged; content_item_id
-- coexists as the forward path to content_items.
--   selected_option    int   -- which option the student picked (misconception analysis)
--   content_item_id    text  -- forward path to content_items(id)
--   adapt_granularity  text  -- item | board -- whether the lever could fire at this grain
--   boards_completed   int   -- the 1-indexed ordinal of the board being completed by THIS
--                                event (1, 2, 3, ...), written by app/games/match/page.tsx and
--                                app/api/match/submit/route.ts. db/004's original comment
--                                ("boards completed so far", i.e. a count-before) is WRONG and
--                                superseded by this line and by db/007_add_board_dedupe.sql --
--                                an analyst using the old prose would be off by one in exactly
--                                the lever-fired-vs-never-fired analysis this column exists for.
--   cognitive_level    text  -- denormalized from content_items, for accuracy-by-level without a join
alter table events
  add column if not exists selected_option int,
  add column if not exists content_item_id text,
  add column if not exists adapt_granularity text,
  add column if not exists boards_completed int,
  add column if not exists cognitive_level text;

-- db/007_add_board_dedupe.sql: free-text answer, for games whose response is
-- not an MCQ option index. Holds the free-text answer a student actually gave
-- when `selected_option` (an int) cannot represent it -- match-the-following
-- placements today; fill-in-the-blanks and choose-the-right-word later.
-- Nullable, additive, never written by the MCQ quiz path.
alter table events add column if not exists submitted_text text;

-- db/007_add_board_dedupe.sql: makes match-the-following board-submit dedupe
-- atomic. The board_complete row's `question_id` column is repurposed to hold
-- the board token's nonce (see app/api/match/submit/route.ts); this unique
-- partial index makes the INSERT itself the concurrency lock, closing a race
-- where N parallel POSTs carrying the same valid token could all pass a
-- check-then-insert dedupe on the Neon HTTP driver (no transaction) and all
-- score. The `where` clause is mandatory: `question_id` also holds the
-- literal string 'seed-fallback' on many question_answered rows
-- (app/api/answer/route.ts) and ordinary repeated question ids across
-- sessions, so a non-partial unique index on this column would fail to build
-- and would break the quiz's seed-fallback path.
create unique index if not exists events_board_nonce_uidx
  on events (question_id)
  where event_type = 'board_complete';

-- db/008_add_answer_dedupe.sql: APPLIED 1 Aug 2026 to Neon project
-- ancient-brook-62806105. CORRECTION, 6 Aug 2026 (db/011 preflight): this
-- comment previously said "NOT YET APPLIED -- blocked on 11 duplicate
-- choose-word rows". That was stale -- db/008's own header already recorded
-- the block being cleared and the index applied the same day, and
-- `pg_indexes` confirms `events_answer_commit_uidx` exists live. The
-- duplicate-row preflight query below returns zero rows today.
--
-- Makes the quiz's and choose-word's answer-commit dedupe atomic, closing the
-- same class of race db/007 closed for match's board-submit: a
-- SELECT-then-INSERT dedupe is not atomic on the Neon HTTP driver (no
-- transaction), so N concurrent POSTs for the same question can all pass the
-- check and all score. boards_completed is in the key because match
-- legitimately repeats a content_item_id within one (session_id, round) when
-- the same term appears on more than one board -- omitting it would make the
-- index reject match's real data. NULLS NOT DISTINCT (Postgres 15+; this
-- server is 18.4) is required so a NULL student_id (unauthenticated) or NULL
-- boards_completed (quiz / choose-word, which never write it) still collapse
-- correctly instead of each being treated as distinct.
create unique index if not exists events_answer_commit_uidx
  on events (session_id, round, content_item_id, student_id, boards_completed)
  nulls not distinct
  where event_type = 'question_answered' and content_item_id is not null;

-- db/034_add_answer_commit_session_uidx.sql: DRAFT, NOT YET APPLIED -- see
-- that file for the full write-up and the read-only preflight already run
-- against live Neon (0 existing (session_id, round, content_item_id) dupes
-- under ANY student_id, 0 dupes under this narrower key, 181 events rows
-- total, the 13 pre-pilot null-student_id rows are all session_start, none
-- question_answered). ADDITIVE alongside events_answer_commit_uidx above, not
-- a replacement of it -- dropping student_id from the key is what closes the
-- gap where a preserve-anonymously row (student_id null, course_id null,
-- since commit 4271ea9) and a same-item real-student_id row for the same
-- (session_id, round) read as different keys to the OLD index and both
-- insert, double-scoring the item. The app's `on conflict` clauses keep
-- targeting the OLD index's column list until a separate, later change
-- switches them to this one -- see that file's APPLY ORDER section.
--
-- DELIBERATELY NOT FOLDED IN HERE AS EXECUTABLE DDL, unlike every other
-- applied index in this file -- same treatment db/032's CHECK constraint got
-- before ITS gate cleared. db/034 carried its own explicit apply-order gate
-- (that file's corrected APPLY ORDER section): the app's 23505-as-'conflict'
-- classification (lib/game/answer-commit.ts's insertAnswerAtomic) had to be
-- deployed and confirmed live BEFORE this index is created, because creating
-- it first would have converted the very race it targets into a hard 500
-- plus a lost event. THAT GATE IS NOW CLEARED -- the 23505-as-'conflict'
-- handling shipped in commit bc05688, confirmed present in the deployed
-- lib/game/answer-commit.ts. What has NOT happened is the index itself:
-- confirmed against live Neon 21 Aug 2026 that `select indexname from
-- pg_indexes where tablename = 'events' and indexname =
-- 'events_answer_commit_session_uidx'` returns zero rows. A human still
-- needs to run the `create unique index` statement in that file against
-- live Neon; nothing about the app-side gate clearing does that for them.
-- `docs/architecture/data-layer.md` names this file
-- canonical; a future preflight or a `psql "$DATABASE_URL" -f db/schema.sql`
-- reader must not be able to conclude this index already exists live from
-- reading this file, and inlining the `create unique index` statement here
-- (even behind an `if not exists` guard) would let it draw exactly that
-- wrong conclusion -- and, worse, `psql -f` would actually create it,
-- unordered, the next time this file is applied. This comment stays in the
-- present tense on purpose, unlike a past-tense "was applied" that would
-- misstate the live database's actual state. Once db/034 is confirmed
-- applied against live Neon, replace this comment with the folded-in
-- `create unique index if not exists events_answer_commit_session_uidx`
-- statement -- see db/034_add_answer_commit_session_uidx.sql directly for the
-- exact statement.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_adapt_granularity_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_adapt_granularity_check
      check (adapt_granularity is null or adapt_granularity in ('item', 'board'));
  end if;
end $$;

-- db/041_add_lever_check.sql: events.lever's vocabulary was settled 1 Sep
-- 2026 (DECISIONS.md, "events.lever is a three-value vocabulary, not two")
-- but nothing enforced it until this constraint. Four values (plus NULL):
-- 'adaptive' (parked lever, not dead -- AGENTS.md -- reachable via the Lever
-- type even though no live arm maps to it today), 'time', 'none' (genuinely
-- no lever -- Connections always, or an arm resolving to 'time-off'/
-- unassigned), and 'unresolved' (the arm LOOKUP ITSELF failed server-side --
-- the four scoring routes' `resolvedArm?.lever ?? 'unresolved'` fallback).
-- 'none' and 'unresolved' must never be collapsed -- "genuinely unassigned"
-- and "we could not find out" are different rows for analysis. See that
-- file for the full write-up and the write-path inventory that justifies
-- this exact four-value list.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_lever_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_lever_check
      check (lever is null or lever in ('adaptive', 'time', 'none', 'unresolved'));
  end if;
end $$;

-- Documents uploaded for content generation (db/003_add_content_items.sql).
-- Multi-tenant/subject-scoped from day one (PROJECT_MAP §1.5), even though the
-- upload UI itself is deferred past the pilot.
create table if not exists sources (
  id           text primary key,
  subject      text not null,
  title        text not null,
  filename     text,
  checksum     text,
  page_count   int,
  uploaded_by  text,
  status       text not null default 'pending',   -- pending | processing | ready | failed
  created_at   timestamptz default now()
);
-- sources.course_id is added further down, by db/027_add_sources_course_id.sql
-- (folded in below the courses table, which it references and which is
-- defined much later in this file -- see that block for the full comment).

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sources_status_check'
      and conrelid = 'sources'::regclass
  ) then
    alter table sources
      add constraint sources_status_check
      check (status in ('pending', 'processing', 'ready', 'failed'));
  end if;
end $$;

-- sources.games_* is added further down by db/028_add_source_games_status.sql
-- (folded in here so the canonical file stays true) -- tracks the second
-- pipeline stage (board building: crossword + Connections) separately from
-- sources.status above, which keeps meaning content-generation state only.
-- null games_status means "never attempted"; the 9 pre-existing sources and
-- any source whose build was never triggered read this way, deliberately not
-- backfilled. games_lease_id is the token a board-building worker must
-- include on every conditional-UPDATE status write (with a 15-minute
-- staleness escape hatch), so a stalled worker that finishes late cannot
-- clobber a newer run's status.
alter table sources add column if not exists games_status text;
alter table sources add column if not exists games_built_at timestamptz;
alter table sources add column if not exists games_lease_id text;
alter table sources add column if not exists games_report jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sources_games_status_check'
      and conrelid = 'sources'::regclass
  ) then
    alter table sources
      add constraint sources_games_status_check
      check (games_status is null or games_status in (
        'pending', 'building', 'ready', 'partial', 'failed'
      ));
  end if;
end $$;

-- The normalized content-primitive layer every game reads and every generator
-- writes (db/003_add_content_items.sql, PROJECT_MAP §3 K-1). Two kinds for the
-- pilot roster: mcq (quiz) and term_definition (match, fill, choose, Wordle).
--
-- `empirical_p` and `cognitive_level` are deliberately separate columns.
-- `cognitive_level` is a generation control (what kind of thinking the item
-- demands), not a difficulty ordering. `empirical_p` (observed facility,
-- backed by `p_responses`) is the ONLY difficulty that exists in this system.
-- Collapsing the two is the mistake that produced the non-discriminating
-- difficulty scale on `questions` -- do not merge them later.
create table if not exists content_items (
  id               text primary key,
  source_id        text not null references sources(id),
  subject          text not null,
  topic            text,
  page             int,
  kind             text not null,                         -- mcq | term_definition
  cognitive_level  text,                                   -- recall | apply | discriminate | deduce | transfer
  recipe           text,                                   -- groups items generated the same way, for pooled facility calibration
  empirical_p      real,                                    -- observed facility; null until response data arrives
  p_responses      int not null default 0,
  generator_model  text,
  created_at       timestamptz default now(),

  -- mcq-only, nullable
  stem             text,
  options          jsonb,
  answer           int,

  -- term_definition-only, nullable
  term             text,
  clue             text,
  example_sentence text,
  variants         jsonb not null default '[]'::jsonb,
  distractors      jsonb not null default '[]'::jsonb,

  -- db/009_add_item_retirement.sql: soft-withdraw a bad item without
  -- deleting it -- events.content_item_id may already reference it, and the
  -- event log is append-only research data. NULL retired_at means live/
  -- servable. retired_at and retired_reason are a matched pair (a reason
  -- with no timestamp or vice versa is rejected); retired_reason is a
  -- growable allowlist, not free text, so the paper's methods section can
  -- `group by` it. As of db/010: 'chart-title-term', 'superseded',
  -- 'under-determined', 'trivia' ('trivia' is human-judgement-only, never
  -- an automated threshold -- see db/010 for why). Widening the allowlist
  -- further is a later migration that drops and re-adds the same named
  -- CHECK, not a destructive change.
  retired_at       timestamptz,
  retired_reason   text
);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_items_kind_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      add constraint content_items_kind_check
      check (kind in ('mcq', 'term_definition'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_items_cognitive_level_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      add constraint content_items_cognitive_level_check
      check (cognitive_level is null or cognitive_level in ('recall', 'apply', 'discriminate', 'deduce', 'transfer'));
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_items_mcq_complete_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      add constraint content_items_mcq_complete_check
      check (
        kind <> 'mcq'
        or (stem is not null and options is not null and answer is not null)
      );
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_items_term_definition_complete_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      add constraint content_items_term_definition_complete_check
      check (
        kind <> 'term_definition'
        or (term is not null and clue is not null)
      );
  end if;
end $$;

create index if not exists content_items_subject_kind_idx on content_items (subject, kind);
create index if not exists content_items_source_idx       on content_items (source_id);
create index if not exists content_items_topic_idx        on content_items (topic);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'content_items_retired_consistency_check'
      and conrelid = 'content_items'::regclass
  ) then
    alter table content_items
      add constraint content_items_retired_consistency_check
      check ((retired_at is null) = (retired_reason is null));
  end if;
end $$;

-- db/010_widen_retirement_reasons.sql widened this from ('chart-title-term')
-- to four values via drop-and-re-add (Postgres has no `alter constraint`);
-- db/023_add_pre_pilot_reset_reason.sql added the fifth; db/026_add_corrected_
-- retirement_reason.sql added the sixth. See those files for why each reason
-- was added.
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

-- db/009_add_item_retirement.sql: "live items only" is on every
-- item-selection query (quiz, choose-the-right-word, match); kind leads
-- because all three filter on it, subject follows because the quiz and
-- match both filter on it too (a (kind, subject) partial index still serves
-- a kind-only lookup via the leading-column prefix).
create index if not exists content_items_live_idx
  on content_items (kind, subject)
  where retired_at is null;

-- db/011_add_connections.sql: APPLIED -- confirmed live against Neon 21 Aug
-- 2026 (connection_groups: 18 rows, connection_group_members: 72,
-- connection_boards: 3, connection_board_groups: 12; all four tables' live
-- columns, indexes and constraints match this block). See that file for the
-- full preflight, cardinality-invariant verification queries, and the
-- FK-for-events.board_id evaluation. Package A5, the Connections
-- game: hand-authored boards of 4 groups x 4 term_definition tiles each,
-- server-scored, lever: 'none' for this build (no clock, no difficulty --
-- confirmed by the user 6 Aug 2026).
--
-- No board_token column on connection_boards -- docs/NEXT_SESSION_BUILD_
-- BRIEF.md §5 lists one and it is wrong; a per-serve nonce persisted on the
-- row would be a static, reused secret. The nonce is minted per serve
-- (lib/auth/board-token.ts) and lives only in the response payload and the
-- one events row it authorizes, same as match's board_complete/question_id.
create table if not exists connection_groups (
  id             text primary key,
  subject        text not null,
  label          text not null,               -- category name revealed on solve
  created_at     timestamptz default now(),
  retired_at     timestamptz,                  -- retire, never delete -- see db/011
  retired_reason text                          -- 'ambiguous' | 'superseded' | 'member-retired'
);

create table if not exists connection_group_members (
  group_id        text not null references connection_groups(id),
  content_item_id text not null references content_items(id),
  ordinal         int  not null check (ordinal between 0 and 3),

  primary key (group_id, ordinal),
  unique (group_id, content_item_id)
);

-- "Exactly 4 members per group" and (below) "exactly 4 groups per board,
-- no tile in two groups of the same board" are AUTHORING-TIME invariants,
-- checked by the board-authoring script and its tests, not by the database
-- -- Postgres cannot express "exactly N" declaratively without a trigger,
-- and this project does not use triggers. The constraints above bound each
-- table at AT MOST 4 rows per parent. See db/011 for the ready-to-run
-- verification queries (empty result = healthy).
create index if not exists connection_group_members_item_idx
  on connection_group_members (content_item_id);

-- connection_boards.course_id is added further down, by
-- db/030_add_board_course_id.sql (folded in below the courses table, which
-- it references and which is defined much later in this file -- see that
-- block for the full comment).
create table if not exists connection_boards (
  id             text primary key,
  subject        text not null,
  -- Nullable and unwritten in this build -- no term_definition row has a
  -- difficulty value yet (all 113 live DT rows null as of db/011's
  -- preflight), and Connections ships without the difficulty lever. Kept as
  -- a column so switching the lever on later is a data change, not a
  -- migration.
  difficulty     int check (difficulty is null or difficulty between 1 and 5),
  created_at     timestamptz default now(),
  retired_at     timestamptz,                  -- retire, never delete -- see db/011
  retired_reason text                          -- 'ambiguous' | 'superseded' | 'member-retired'
);

create table if not exists connection_board_groups (
  board_id  text not null references connection_boards(id),
  group_id  text not null references connection_groups(id),
  ordinal   int  not null check (ordinal between 0 and 3),

  primary key (board_id, ordinal),
  unique (board_id, group_id)
);

create index if not exists connection_board_groups_group_idx
  on connection_board_groups (group_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'connection_groups_retired_consistency_check'
      and conrelid = 'connection_groups'::regclass
  ) then
    alter table connection_groups
      add constraint connection_groups_retired_consistency_check
      check ((retired_at is null) = (retired_reason is null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'connection_groups_retired_reason_check'
      and conrelid = 'connection_groups'::regclass
  ) then
    alter table connection_groups
      add constraint connection_groups_retired_reason_check
      check (retired_reason is null or retired_reason in ('ambiguous', 'superseded', 'member-retired'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'connection_boards_retired_consistency_check'
      and conrelid = 'connection_boards'::regclass
  ) then
    alter table connection_boards
      add constraint connection_boards_retired_consistency_check
      check ((retired_at is null) = (retired_reason is null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'connection_boards_retired_reason_check'
      and conrelid = 'connection_boards'::regclass
  ) then
    alter table connection_boards
      add constraint connection_boards_retired_reason_check
      check (retired_reason is null or retired_reason in ('ambiguous', 'superseded', 'member-retired'));
  end if;
end $$;

create index if not exists connection_groups_live_idx
  on connection_groups (subject)
  where retired_at is null;

create index if not exists connection_boards_live_idx
  on connection_boards (subject)
  where retired_at is null;

-- db/011_add_connections.sql: events columns for Connections, additive,
-- nullable, never backfilled. board_id is intentionally NOT a foreign key --
-- see db/011 for the full evaluation; the short version is that events
-- already has one exactly analogous precedent (content_item_id, db/004,
-- never given a references clause) and the log is deliberately decoupled
-- from strict referential integrity on its forward-pointing columns.
-- mistakes_made/groups_solved/deselect_count/shuffle_count are board-grained
-- AGGREGATES written once on board_complete -- tile taps, deselects,
-- shuffles and timer ticks are NOT logged as their own rows (§7 of
-- docs/NEXT_SESSION_BUILD_BRIEF.md); do not "improve" this into per-tap rows.
-- shuffle_seed/one_away/group_ordinal were added in an in-place amendment to
-- db/011 (same day, before that file was ever applied) after the first draft
-- packed all three into submitted_text as an ad-hoc blob instead of first-
-- class columns -- see db/011's header for the full story. shuffle_seed is
-- bigint, not int: it is a full UNSIGNED 32-bit sha256-derived value
-- (range 0..4294967295), which overflows Postgres's SIGNED 32-bit `integer`
-- on roughly half of all possible digests.
alter table events
  add column if not exists board_id text,
  add column if not exists shuffle_seed bigint,       -- board_served only
  add column if not exists guess_hash text,
  add column if not exists one_away boolean,            -- guess_submitted only
  add column if not exists mistakes_made int,
  add column if not exists groups_solved int,
  add column if not exists deselect_count int,
  add column if not exists shuffle_count int,
  add column if not exists is_forced boolean,
  add column if not exists group_ordinal int,           -- group_solved only
  add column if not exists terminal_reason text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_terminal_reason_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_terminal_reason_check
      -- 'timeout' deliberately excluded -- no clock in this build. See
      -- db/011 for why baking a mechanic-shape assumption into the schema
      -- now would be premature.
      check (terminal_reason is null or terminal_reason in ('solved', 'budget', 'abandoned'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'events_group_ordinal_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_group_ordinal_check
      check (group_ordinal is null or group_ordinal between 0 and 3);
  end if;
end $$;

create index if not exists events_board_id_idx
  on events (board_id)
  where board_id is not null;

-- Guess idempotency + concurrency lock, same shape as db/007's
-- events_board_nonce_uidx and db/008's events_answer_commit_uidx: the
-- INSERT is the lock. guess_hash is sha256 of the four guessed tile ids,
-- sorted ascending. The key is (question_id, guess_hash) -- question_id
-- holds the board token's per-serve nonce on guess_submitted rows, the same
-- column-repurposing match uses on board_complete -- NOT (session_id,
-- board_id, guess_hash): least-recently-served board selection reorders but
-- never excludes, so a session legitimately replays the same board_id, and
-- a keyed-on-board_id index would wrongly reject a genuine repeat correct
-- guess on a fresh serve. round/boards_completed were rejected as the fix
-- because both are client-supplied and forgeable. See db/011 for the full
-- writeup. board_complete dedupe needs no new index -- it reuses
-- events_board_nonce_uidx (db/007), which cannot collide with this index
-- since the two are partial on mutually exclusive event_type values.
create unique index if not exists events_guess_submitted_uidx
  on events (question_id, guess_hash)
  nulls not distinct
  where event_type = 'guess_submitted';

-- db/033_add_group_solved_unique_index.sql: APPLIED -- confirmed live against
-- Neon 21 Aug 2026 (`select indexname, indexdef from pg_indexes where
-- tablename = 'events' and indexname = 'events_group_solved_uidx'` returns
-- exactly the index folded in below, definition matching this file's `create
-- unique index` verbatim). See that file for the full write-up, the
-- read-only preflight probes run before applying (0 existing duplicates, 4
-- pre-pilot group_solved rows, none null in either column, 133 events rows
-- total at the time), and the apply order this file's header records (landed
-- before the app deploy that switches lib/games/connections-group-solved.ts
-- to `on conflict ... do nothing` against this index; independent of
-- db/031/db/032's own ordering).
-- Same shape as events_guess_submitted_uidx immediately above: the INSERT
-- becomes the lock via ON CONFLICT, closing a proven gap where
-- insertGroupSolvedIfMissing's `with lock as (select
-- pg_advisory_xact_lock(...)), already as (...) ...` CTE was dead code --
-- Postgres prunes an unreferenced, non-data-modifying CTE at plan time, so
-- the lock never executed and the shipped statement was a bare
-- `insert ... where not exists (...)`, which cannot close a
-- read-then-write race between two concurrent requests for the same
-- (question_id, group_ordinal). question_id holds the board token's
-- per-serve nonce on group_solved rows (same repurposing as
-- events_guess_submitted_uidx above), so no session_id component is needed
-- for the same reason that index's own comment gives.
create unique index if not exists events_group_solved_uidx
  on events (question_id, group_ordinal)
  nulls not distinct
  where event_type = 'group_solved';

-- db/013_add_crossword.sql: APPLIED -- confirmed live against Neon 21 Aug
-- 2026 (crossword_boards: 9 rows, crossword_entries: 163; both tables' live
-- columns, indexes and constraints match this block). See that file for the
-- full preflight, the authoring-time-invariant verification queries, and the
-- FK evaluations. Board/grid AUTHORING persistence for package A6, the
-- crossword game (GAME_REGISTRY's sixth tile -- `enabled: false` when this
-- comment was first written; confirmed `enabled: true` in
-- lib/games/registry.ts as of this update, live since 20 Aug 2026 per
-- AGENTS.md). Originally shipped with no events columns because crossword's
-- scoring economics and lever were undesigned at the time -- both are now
-- designed (GridPoints, 7 Aug 2026; lever stays deliberately unconsumed), so
-- db/014_add_crossword_events.sql (also APPLIED, see its own marker below,
-- folded in below the crossword_boards/crossword_entries tables) adds the
-- events-side columns and event_type.
--
-- Flatter than Connections -- no group layer. Each grid entry maps 1:1 to
-- one content_items row (the term whose fragment was placed), per
-- game4-rfc-prompt.md section 4.2's fragment-entry method, so this is a
-- single board -> entry table rather than Connections' board -> group ->
-- member split.
--
-- crossword_boards.course_id is added further down, by
-- db/030_add_board_course_id.sql (folded in below the courses table, which
-- it references and which is defined much later in this file -- see that
-- block for the full comment).
create table if not exists crossword_boards (
  id             text primary key,
  subject        text not null,
  -- The deck a board was built from -- same grain content_items.source_id
  -- uses, and a real FK to sources(id) for the same reason that column is
  -- one. Not 'subject': scripts/spike-crossword-density.mjs's live
  -- measurement found source_id (9-33 terms/deck), not subject (125 terms),
  -- is the real board unit, same "a board never spans two subjects" logic
  -- as Connections. See db/013 for the fuller reasoning.
  --
  -- NULLABLE since db/029: that measurement did not survive contact with the
  -- real corpus, which runs 7-17 terms/deck against a 6-entry floor, so boards
  -- may now be pooled across every deck in a subject. A pooled board has no
  -- single deck to name, and inventing a "representative" one would be a lie
  -- the FK then enforces. Read this column together with `scope` below -- they
  -- are constrained to agree.
  source_id      text references sources(id),
  -- Grid bounding box -- informs the mobile pan-and-zoom viewport, computed
  -- once at authoring time rather than re-derived from every entry on render.
  width          int not null check (width > 0),
  height         int not null check (height > 0),
  created_at     timestamptz default now(),
  retired_at     timestamptz,                  -- retire, never delete -- see db/013
  retired_reason text,                         -- 'fragment-collision' | 'member-retired' | 'superseded'
  -- db/029. 'source' = legacy per-deck board, source_id set. 'subject' =
  -- pooled board spanning the whole subject, source_id null. Defaults to
  -- 'source' so every pre-029 row classifies correctly without a backfill.
  -- Pooled boards REPLACE per-source ones in serving; the old rows are
  -- retired as 'superseded' once a replacement exists, never deleted.
  -- Composition rules (20 terms, <=30% one deck, <=20% repeated) live in
  -- scripts/lib/crossword-pool.mjs, not here.
  scope          text not null default 'source'
);

-- db/029. Separate do-block rather than inline CHECKs so re-running this file
-- against a live database is idempotent, same pattern as connection_groups
-- below. The pairing check is what keeps `scope` and `source_id` from
-- disagreeing: written as an equality of two booleans so BOTH directions are
-- one constraint -- a pooled board can never acquire a source, and a per-deck
-- board can never lose one.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_scope_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_scope_check
      check (scope in ('source', 'subject'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_scope_source_pairing_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_scope_source_pairing_check
      check ((scope = 'source') = (source_id is not null));
  end if;
end $$;

create index if not exists crossword_boards_subject_scope_idx
  on crossword_boards (subject, scope);

create table if not exists crossword_entries (
  board_id        text not null references crossword_boards(id),
  content_item_id text not null references content_items(id),   -- real FK, unlike events' forward-pointing columns -- see db/013
  -- Fragment-specific contextualizing clue (e.g. "the C in CAGE Distance
  -- Framework"), NOT content_items.clue (the full definitional sentence for
  -- the whole term) -- game4-rfc-prompt.md §4.2, settled. Minted by the
  -- authoring script, one per entry, never reused from content_items.clue.
  -- Added same-day amendment to db/013, before that migration was applied.
  clue            text not null,
  -- The actual grid string, e.g. "EMPATHY" -- NOT always equal to
  -- content_items.term (a fragment or constituent-expansion part of it).
  fragment        text not null,
  x               int not null,
  y               int not null,
  direction       text not null check (direction in ('H', 'V')),
  -- Not bounded to 0..3 like Connections' ordinals -- a board can carry as
  -- many entries as the placer fits (live spikes measured up to ~30 on a
  -- single-deck board).
  ordinal         int not null,

  primary key (board_id, ordinal),
  unique (board_id, content_item_id)   -- a term cannot supply two entries on the same board
);

-- "No two entries may occupy the same (x,y) with conflicting letters" and
-- "every entry's fragment must actually derive from its linked term" are
-- AUTHORING-TIME invariants, enforced by the placement algorithm and its
-- tests, not by the database -- see db/013 for the ready-to-run read-only
-- verification queries (empty result = healthy).
create index if not exists crossword_entries_item_idx
  on crossword_entries (content_item_id);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_retired_consistency_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_retired_consistency_check
      check ((retired_at is null) = (retired_reason is null));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_retired_reason_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_retired_reason_check
      check (retired_reason is null or retired_reason in ('fragment-collision', 'member-retired', 'superseded'));
  end if;
end $$;

create index if not exists crossword_boards_live_idx
  on crossword_boards (subject)
  where retired_at is null;

-- db/014_add_crossword_events.sql: APPLIED -- confirmed live against Neon
-- 21 Aug 2026: all four aggregate columns below exist on events, and
-- `select event_type, count(*) from events group by event_type` shows one
-- live 'check_spent' row, so the event_type has actually been written, not
-- merely allowlisted. See that file for the full preflight and reasoning.
-- Events-side
-- counterpart to db/013 above: one new client-emittable event_type
-- ('check_spent', added to CLIENT_EMITTABLE_EVENT_TYPES in
-- lib/log/logEvent.ts -- see that file's comment on the entry for why the
-- crossword submit route must write it via its own direct insert, not
-- through POST /api/events) plus four new aggregate columns for
-- board_complete rows, mirroring Connections' mistakes_made/groups_solved
-- pattern (db/011) rather than a per-tap approach.
--
-- check_spent needs NO new columns -- it reuses content_item_id (db/004)
-- and is_correct (both already exist on events) plus the existing board_id/
-- question_id-as-nonce convention.
--
-- terminal_reason needs NO widening for crossword -- db/011's
-- events_terminal_reason_check already permits 'solved' and 'abandoned'
-- (crossword's only two values; there is no crossword equivalent of
-- Connections' 'budget', confirmed against GridPoints' full docstring in
-- lib/games/registry.ts -- see db/014 for the full reasoning).
alter table events
  add column if not exists checks_used int,             -- board_complete only
  add column if not exists entries_correct int,          -- board_complete only
  add column if not exists entries_wrong int,             -- board_complete only
  add column if not exists entries_not_attempted int;    -- board_complete only

-- db/015_add_crossword_time_lever.sql: APPLIED 8 Aug 2026 to Neon project
-- ancient-brook-62806105. crossword's time-lever slice: server-authoritative
-- elapsed time for a board_complete row, milliseconds, computed from the
-- board_served event's own created_at, never from anything client-supplied.
-- `time_taken_ms` (above) stays the CLIENT-reported duration, unmodified, for
-- research comparison -- never used for scoring. `time_limit` (above, base
-- events table, no migration needed) starts carrying crossword's resolved
-- full-bonus window (seconds) in this same slice; only this one column was
-- genuinely new. See db/015 for the full "why a new column" reasoning.
alter table events
  add column if not exists server_time_taken_ms int;    -- board_complete only, crossword

-- db/016_add_events_question_id_index.sql: APPLIED 8 Aug 2026 to Neon project
-- ancient-brook-62806105, same session, adversarial-review hardening pass
-- (LOW 5). A plain, non-partial index on question_id -- neither of the two
-- existing question_id indexes above (events_board_nonce_uidx,
-- events_guess_submitted_uidx) covers a lookup that isn't scoped to their own
-- specific event_type, and crossword's board_served/check_spent lookups
-- (lib/games/crossword-serve-anchor.ts, added this same session) are exactly
-- that: an unindexed, unbounded scan of a growing partition on every board
-- serve and completion at pilot scale (120 students x 20 sessions).
create index if not exists events_question_id_idx on events (question_id);

-- db/017_add_crossword_check_correction.sql: APPLIED 8 Aug 2026 to Neon
-- project ancient-brook-62806105. Read-only preflight confirmed neither
-- column pre-existed and no collision; applied and verified present,
-- nullable, no rows backfilled (additive-only, 0 rows affected as expected).
-- check_spent-only. Per-cell auto-correction detail for the check mechanic's
-- move from entry-level to per-letter feedback with full auto-correction
-- (app/api/crossword/submit/route.ts's `check` handler,
-- lib/games/crossword.ts's checkEntryCells): how many cells were server-
-- corrected, and exactly which positions, so a crossing entry that inherits
-- a corrected shared letter for free stays detectable at analysis time
-- rather than silently overstating recall.
alter table events
  add column if not exists corrected_cell_count int,   -- check_spent only, crossword
  add column if not exists corrected_cells jsonb;       -- check_spent only, crossword: [{"x":.,"y":.}, ...]

-- db/018_add_crossword_check_ordinal.sql: APPLIED 8 Aug 2026 to Neon project
-- ancient-brook-62806105. Read-only preflight confirmed neither the column
-- nor the index pre-existed and no existing check_spent row has a null
-- question_id (the only way two pre-existing rows could ever collide on this
-- index); applied and verified present (column nullable integer, index
-- live), 0 check_spent rows carry a non-null check_ordinal yet (expected --
-- crossword's `check` route had not shipped this column's writer at
-- preflight time). MED 3 (two independent adversarial reviews of the
-- per-letter-check diff): makes the check_spent INSERT itself the lock
-- against a select-then-insert race that had turned into an answer-key leak,
-- not just a budget overrun, once `check` started returning per-letter
-- auto-correction (db/017). `check_ordinal` is a per-nonce ordinal (how many
-- check_spent rows already exist for this token's own nonce, +1); the
-- partial unique index rejects a concurrent duplicate outright rather than
-- let two racing requests both win. See that migration file and
-- app/api/crossword/submit/route.ts's 'check' handler for the full reasoning
-- on why `question_id` (nonce), not (student_id, board_id), is the correct
-- scope for this specific lock.
--
-- SUPERSEDED 9 Aug 2026 (db/020, second-opinion review, HIGH finding): keying
-- this lock to `question_id` (the REQUESTING call's own token nonce) let a
-- client defeat it by cheaply minting fresh nonces (repeated board GETs)
-- before any check committed -- each concurrent request then raced under its
-- own distinct, uncontested nonce and never collided. This column and index
-- are NOT dropped (additive-only) and stay harmless (question_id still
-- records which token redeemed a given check), but db/020's
-- `check_anchor_nonce`/`events_crossword_check_anchor_ordinal_uidx` below are
-- what the route actually locks against now.
alter table events
  add column if not exists check_ordinal int;   -- check_spent only, crossword

create unique index if not exists events_crossword_check_ordinal_uidx
  on events (question_id, check_ordinal)
  where event_type = 'check_spent';

-- db/019_add_crossword_check_tier.sql: APPLIED 8 Aug 2026 to Neon project
-- ancient-brook-62806105. Read-only preflight confirmed neither the column
-- nor the constraint pre-existed and found 8 pre-existing check_spent rows
-- (pre-pilot dev/live-verification data, not real research data); applied
-- and verified present (column nullable text, constraint live), all 8
-- existing check_spent rows read check_tier = null as expected (additive, no
-- backfill). Ships with the two-tier check-mechanic rework: 3 SOFT checks
-- (mask only, no correctLetter, no forced-wrong penalty) then 3 HARD checks
-- (full auto-correction, forces the entry wrong permanently), then exhausted
-- -- app/api/crossword/submit/route.ts's `check` handler,
-- lib/games/crossword.ts's checkTierForOrdinal. An explicit column rather
-- than inferring the tier from `corrected_cells` (db/017): a soft check of a
-- fully-correct entry and a hard check of a fully-correct entry both have
-- zero corrected cells, so emptiness alone cannot distinguish tier from
-- correctness. Also load-bearing for scoring: checkedWrongEntriesSinceAnchor
-- (lib/games/crossword-serve-anchor.ts) now filters to check_tier = 'hard'
-- before permanently flagging an entry wrong at completion -- a soft check
-- must never do that.
alter table events
  add column if not exists check_tier text;   -- check_spent only, crossword: 'soft' | 'hard'

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'events_check_tier_check'
      and conrelid = 'events'::regclass
  ) then
    alter table events
      add constraint events_check_tier_check
      check (check_tier is null or check_tier in ('soft', 'hard'));
  end if;
end $$;

-- db/020_fix_crossword_check_lock_key.sql: APPLIED 9 Aug 2026 to Neon
-- project ancient-brook-62806105. Read-only preflight confirmed neither the
-- column nor the index pre-existed and found 20 pre-existing check_spent
-- rows; applied and verified present (column nullable text, index live), 0
-- check_spent rows carry a non-null check_anchor_nonce yet (expected --
-- crossword's `check` route had not shipped this column's writer at
-- preflight time). SUPERSEDES db/018's `(question_id, check_ordinal)` lock
-- (second-opinion review, HIGH finding): that lock was keyed to the
-- REQUESTING call's own board-token nonce, on the mistaken assumption that a
-- concurrent burst could only ever race under one live nonce -- a client can
-- in fact mint many fresh, distinct nonces cheaply (repeated board GETs)
-- before any check commits, and each one raced db/018's index
-- uncontested. `check_anchor_nonce` is keyed to the serve CYCLE's own anchor
-- nonce instead (lib/games/crossword-serve-anchor.ts's
-- resolveCrosswordServeAnchor -- the SAME anchor the check budget gate
-- already reads), which every concurrently-minted nonce in one cycle
-- resolves to identically, so a burst now collides on one ordinal via this
-- index rather than each winning independently. db/018's own column/index
-- are NOT dropped (additive-only) and stay harmless but inert for locking
-- purposes -- see that block's own superseded note above and
-- app/api/crossword/submit/route.ts's 'check' handler for the full
-- reasoning.
alter table events
  add column if not exists check_anchor_nonce text;   -- check_spent only, crossword

create unique index if not exists events_crossword_check_anchor_ordinal_uidx
  on events (check_anchor_nonce, check_ordinal)
  where event_type = 'check_spent';

-- db/021_add_crossword_check_claim.sql: APPLIED 9 Aug 2026 to Neon project
-- ancient-brook-62806105. Read-only preflight confirmed the column did not
-- pre-exist (40 pre-existing board_served rows); applied and verified
-- present (integer, not null, default 0), 0 board_served rows carry a
-- non-zero value yet (expected -- the route's own writer had not shipped at
-- apply time). SUPERSEDES db/018/db/020 as the OPERATIVE check-budget gate
-- (escalated review, HIGH finding): those two made the check_spent INSERT
-- itself a lock against same-ordinal collisions, but the GATE deciding
-- whether a request reaches that insert -- "read checksUsedBefore, compare
-- to budget, derive tier from checksUsedBefore + 1"
-- (app/api/crossword/submit/route.ts) -- was still a bare, unlocked SELECT.
-- A unique index only rejects requests that compute the IDENTICAL ordinal,
-- which requires simultaneous reads; a normal STAGGERED burst has each
-- request read a slightly higher live count than the last and each compute
-- its OWN distinct ordinal, so none collide and all commit past budget --
-- and since `tier` was derived from that same stale snapshot, a burst
-- arriving after the 3 soft checks were spent could have every request
-- independently compute `tier = 'hard'` for a different entry, an
-- answer-key oracle bounded only by burst size, not the stated 3-hard-check
-- budget.
--
-- `checks_claimed` lives on the serve cycle's own anchor `board_served` row
-- (the same row lib/games/crossword-serve-anchor.ts's
-- resolveCrosswordServeAnchor already resolves for the pre-existing budget/
-- tier logic) and is claimed with ONE statement -- `update events set
-- checks_claimed = checks_claimed + 1 where id = <anchor row id> and
-- checks_claimed < <budget> returning checks_claimed` -- so Postgres's own
-- row lock on that single UPDATE closes the read-then-write gap entirely:
-- both the ordinal and the tier are derived from what THIS statement
-- returns, never from a prior SELECT. db/018's `check_ordinal` and db/020's
-- `check_anchor_nonce` are NOT dropped (additive-only) and are still written
-- on every check_spent row for audit-trail purposes, but `checks_claimed` is
-- the column that now actually gates the budget. See
-- app/api/crossword/submit/route.ts's "FOURTH FIX" header and this
-- migration's own file for the full writeup.
alter table events
  add column if not exists checks_claimed int not null default 0;   -- board_served only, crossword: atomic check-budget claim counter

-- db/022_add_instructors_and_courses.sql:
-- Instructors: the users who upload content and review questions.
create table if not exists instructors (
  id             text primary key,
  email          text not null,
  password_hash  text not null,
  name           text not null,
  created_at     timestamptz default now()
);

create unique index if not exists instructors_email_lower_idx on instructors (lower(email));

-- Courses: cohorts students join via a shared join_code.
create table if not exists courses (
  id             bigserial primary key,
  instructor_id  text not null references instructors(id),
  name           text not null,
  join_code      text not null,
  created_at     timestamptz default now()
);

create unique index if not exists courses_join_code_lower_idx on courses (lower(join_code));

-- db/027_add_sources_course_id.sql: scopes an uploaded source to the course it
-- was uploaded for, so the (currently unfiltered-by-course) instructor review
-- queue can filter on it. Nullable on purpose -- the CLI content pipeline
-- (scripts/generate-questions.mjs, scripts/generate-terms.mjs) creates sources
-- rows with no course context at all, and a NOT NULL here would make those
-- inserts fail. bigint to match courses.id (bigserial). db/027 backfilled the
-- 9 pre-existing rows to course 8, the one course that existed at the time --
-- see that file for why the backfill key is the known course id, not
-- sources.subject (a lossy derivative of join_code, upload-actions.ts:27).
-- Placed here, after courses, rather than beside sources' own definition
-- above, because it references courses(id) and this file is applied
-- top-to-bottom on a fresh database.
alter table sources
  add column if not exists course_id bigint references courses(id);

-- db/030_add_board_course_id.sql: scopes the two POOLED board tables to the
-- course they were composed for. sources.course_id (immediately above)
-- doesn't cover these -- crossword_boards rows with scope='subject' (db/029)
-- have source_id NULL by design (a pooled board spans every deck, so there
-- is no single source to join through), and connection_boards never had a
-- source_id at all. Nullable and bigint for the same reasons as
-- sources.course_id above: neither board-authoring path currently passes a
-- course_id on insert, and courses.id is bigserial. db/030 backfilled every
-- pre-existing row (live AND retired) in both tables to course 8, the one
-- course that existed at the time, guarded to refuse rather than guess if
-- more than one course exists when it runs -- see that file. Placed here,
-- after courses and beside sources.course_id, for the same top-to-bottom
-- ordering reason.
alter table crossword_boards
  add column if not exists course_id bigint references courses(id);

alter table connection_boards
  add column if not exists course_id bigint references courses(id);

-- db/031_add_events_course_id.sql: attributes each event row to the course
-- it was generated in -- events is the research dataset (see its own comment
-- above), and until this migration no row in it could be joined to a course
-- at all. Nullable and bigint for the same reasons as sources.course_id and
-- crossword_boards/connection_boards.course_id above: courses.id is
-- bigserial, and events.student_id is itself nullable (app/api/events/
-- route.ts deliberately writes student_id = null when a tab's
-- client_student_id disagrees with the session cookie, rather than
-- discarding the row -- see db/032's header), so any row with no student
-- has no course_enrollments row to attribute a course from either. db/031
-- backfilled every pre-existing student-attributed row by joining
-- course_enrollments on student_id (`order by enrolled_at asc limit 1`,
-- matching lib/auth/current-student.ts:104's own tiebreak for a student
-- holding more than one enrollment), refusing outright rather than guess if
-- more than one course exists when it runs, or if any student-attributed
-- event's student turns out to have no enrollment row at all -- see that
-- file. Indexed (events_course_idx, below), unlike sources'/the board
-- tables' course_id: events is the table research queries actually filter
-- and group by course on, not a small serving-filter table.
alter table events
  add column if not exists course_id bigint references courses(id);

create index if not exists events_course_idx on events (course_id);

-- db/032_add_events_course_attribution_check.sql: an event attributed to a
-- student is always attributed to a course -- student and course are
-- attributed together or not at all, never half. NOT a bare `course_id not
-- null`: that would silently break the student_id = null downgrade path
-- above (a row with neither is still valid; only student_id set with
-- course_id null is rejected).
--
-- APPLIED AND VALIDATED -- confirmed live against Neon 21 Aug 2026:
-- `select conname, pg_get_constraintdef(oid), convalidated from pg_constraint
-- where conrelid = 'events'::regclass and conname = 'events_course_attribution'`
-- returns one row, `CHECK (((student_id IS NULL) OR (course_id IS NOT
-- NULL)))`, `convalidated = true`. The app that populates course_id on
-- insert shipped and was confirmed writing it before this was applied, per
-- that file's own apply-order gate. Folded in below as the same guarded
-- ADD CONSTRAINT ... NOT VALID + VALIDATE CONSTRAINT pair that
-- db/032_add_events_course_attribution_check.sql itself runs, so re-running
-- this file against a database that already has the constraint is a no-op
-- (matches that file's own idempotency guard on `pg_constraint` by name).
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

-- db/042_add_stale_board_expiry.sql: server-owned identity and lifecycle for
-- each served Match, Connections or Crossword board. A client round number is
-- metadata, not terminal identity; `id` is minted by the server and is also
-- the round-instance identity referenced by terminal events. This table starts
-- empty and events.board_attempt_id/occurred_at are nullable, so migration 042
-- does not rewrite or infer historical attempts. `completion_event_id` is an
-- auditable bigint pointer without an FK: events points back to board_attempts,
-- and a second FK would create an unnecessary cycle in finalization order.
-- See db/042 for the full preflight and post-apply verification queries.
create table if not exists board_attempts (
  id                  text primary key,
  student_id          text        not null references students(id),
  course_id           bigint      not null references courses(id),
  session_id          text        not null,
  game_type           text        not null,
  client_round        int         not null,
  board_ordinal       int         not null,
  board_id            text,
  served_item_ids     text[]      not null default '{}'::text[],
  shuffle_seed        bigint,
  current_token_nonce text        not null,
  anchor_nonce        text        not null,
  mode                text,
  lever               text,
  difficulty_level    int,
  time_limit          int,
  -- db/043: immutable, versioned game-specific answer mapping, board
  -- geometry and serve-time scoring constants. Server-only; never serialize.
  scoring_snapshot    jsonb       not null,
  snapshot_version    int         not null default 1,
  -- Latest fully acknowledged snapshot in board_attempt_progress. Progress
  -- contents may change (placements/removals); this counter only increases.
  current_progress_version int    not null default 0,
  -- Auditable links to the issue/serve rows created atomically with this
  -- attempt. No outbound FK, matching completion_event_id's cycle rationale.
  token_event_id      bigint      not null,
  serve_event_id      bigint      not null,
  opened_at           timestamptz not null default now(),
  expires_at          timestamptz not null,
  last_activity_at    timestamptz not null default now(),
  state               text        not null default 'open',
  finalization_id     text,
  terminal_reason     text,
  terminal_source     text,
  terminal_at         timestamptz,
  completion_event_id bigint,   -- deliberately not an FK; see above
  round_stop_event_id bigint,   -- required only for abandoned/expired terminals

  constraint board_attempts_game_type_check
    check (game_type in ('match', 'connections', 'crossword')),
  constraint board_attempts_client_round_check
    check (client_round > 0),
  constraint board_attempts_board_ordinal_check
    check (board_ordinal > 0),
  constraint board_attempts_lever_check
    check (lever is null or lever in ('adaptive', 'time', 'none', 'unresolved')),
  constraint board_attempts_difficulty_level_check
    check (difficulty_level is null or difficulty_level between 1 and 5),
  constraint board_attempts_time_limit_check
    check (time_limit is null or time_limit >= 0),
  constraint board_attempts_expiry_check
    check (expires_at > opened_at),
  constraint board_attempts_activity_check
    check (last_activity_at >= opened_at),
  constraint board_attempts_state_check
    check (state in ('open', 'finalizing', 'closed')),
  -- db/043 supersedes the rejected intermediate-state sketch without
  -- destructively replacing migration 042's already-applied CHECK.
  constraint board_attempts_no_finalizing_check
    check (state <> 'finalizing'),
  constraint board_attempts_snapshot_check
    check (
      jsonb_typeof(scoring_snapshot) = 'object'
      and snapshot_version = 1
      and scoring_snapshot ->> 'gameType' = game_type
      and scoring_snapshot ->> 'schemaVersion' = snapshot_version::text
    ),
  constraint board_attempts_progress_version_check
    check (current_progress_version >= 0),
  -- Operational attempt lifecycle only: a normal Match submit is
  -- `submitted`. events_terminal_reason_check remains unchanged, and the
  -- corresponding Match event row continues to store NULL.
  constraint board_attempts_terminal_reason_check
    check (terminal_reason is null or terminal_reason in ('submitted', 'solved', 'budget', 'abandoned')),
  constraint board_attempts_terminal_source_check
    check (terminal_source is null or terminal_source in ('client', 'pagehide', 'expiry', 'superseded')),
  constraint board_attempts_finalization_state_check
    check (
      (state = 'open' and finalization_id is null)
      or (state in ('finalizing', 'closed') and finalization_id is not null)
    ),
  constraint board_attempts_terminal_state_check
    check (
      (
        state in ('open', 'finalizing')
        and terminal_reason is null
        and terminal_source is null
        and terminal_at is null
        and completion_event_id is null
      )
      or (
        state = 'closed'
        and terminal_reason is not null
        and terminal_source is not null
        and terminal_at is not null
        and completion_event_id is not null
      )
    ),
  constraint board_attempts_lifecycle_event_links_check
    check (
      (state = 'open' and round_stop_event_id is null)
      or (
        state = 'closed'
        and (
          (terminal_reason = 'abandoned' and round_stop_event_id is not null)
          or (terminal_reason <> 'abandoned' and round_stop_event_id is null)
        )
      )
    )
);

-- Logical serve-request idempotency only; board_attempts.id remains the
-- server-owned terminal identity.
create unique index if not exists board_attempts_identity_uidx
  on board_attempts (student_id, session_id, game_type, client_round, board_ordinal);

create unique index if not exists board_attempts_current_token_nonce_uidx
  on board_attempts (current_token_nonce);

create unique index if not exists board_attempts_anchor_nonce_uidx
  on board_attempts (anchor_nonce);

create index if not exists board_attempts_open_expiry_idx
  on board_attempts (expires_at)
  where state = 'open';

-- db/043: rotated client telemetry cannot create a parallel live board.
create unique index if not exists board_attempts_one_open_uidx
  on board_attempts (student_id, course_id, game_type)
  where state = 'open';

alter table events
  add column if not exists board_attempt_id text references board_attempts(id),
  add column if not exists occurred_at timestamptz;

create unique index if not exists events_board_attempt_complete_uidx
  on events (board_attempt_id)
  where event_type = 'board_complete' and board_attempt_id is not null;

create unique index if not exists events_board_attempt_round_stop_uidx
  on events (board_attempt_id)
  where event_type = 'round_stop' and board_attempt_id is not null;

create unique index if not exists events_board_attempt_token_uidx
  on events (board_attempt_id)
  where event_type = 'board_token_issued' and board_attempt_id is not null;

create unique index if not exists events_board_attempt_served_uidx
  on events (board_attempt_id)
  where event_type = 'board_served' and board_attempt_id is not null;

-- db/043: every acknowledged Match placement state, Connections derived
-- state, or Crossword grid state is immutable at its version and linked to a
-- server-authored board_progress event. The attempt's counter is the hot-path
-- latest-version pointer; history stays available for audit/reconstruction.
create table if not exists board_attempt_progress (
  attempt_id      text        not null references board_attempts(id),
  version         int         not null,
  snapshot        jsonb       not null,
  event_id        bigint      not null references events(id),
  acknowledged_at timestamptz not null default now(),

  primary key (attempt_id, version),
  constraint board_attempt_progress_version_check check (version > 0),
  constraint board_attempt_progress_snapshot_check
    check (jsonb_typeof(snapshot) = 'object')
);

create unique index if not exists board_attempt_progress_event_uidx
  on board_attempt_progress (event_id);

-- db/043: freeze everything that can change how a served board is rendered,
-- validated or scored. Lifecycle/progress counters and terminal audit fields
-- remain writable through their serialized CTEs.
create or replace function reject_board_attempt_snapshot_mutation()
returns trigger
language plpgsql
as $$
begin
  if new.student_id is distinct from old.student_id
    or new.course_id is distinct from old.course_id
    or new.session_id is distinct from old.session_id
    or new.game_type is distinct from old.game_type
    or new.client_round is distinct from old.client_round
    or new.board_ordinal is distinct from old.board_ordinal
    or new.board_id is distinct from old.board_id
    or new.served_item_ids is distinct from old.served_item_ids
    or new.scoring_snapshot is distinct from old.scoring_snapshot
    or new.snapshot_version is distinct from old.snapshot_version
    or new.shuffle_seed is distinct from old.shuffle_seed
    or new.current_token_nonce is distinct from old.current_token_nonce
    or new.anchor_nonce is distinct from old.anchor_nonce
    or new.mode is distinct from old.mode
    or new.lever is distinct from old.lever
    or new.difficulty_level is distinct from old.difficulty_level
    or new.time_limit is distinct from old.time_limit
    or new.opened_at is distinct from old.opened_at
    or new.expires_at is distinct from old.expires_at
    or new.token_event_id is distinct from old.token_event_id
    or new.serve_event_id is distinct from old.serve_event_id
  then
    raise exception 'board attempt identity, expiry and scoring snapshot are immutable';
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'board_attempts_snapshot_immutable'
      and tgrelid = 'board_attempts'::regclass
  ) then
    create trigger board_attempts_snapshot_immutable
    before update on board_attempts
    for each row execute function reject_board_attempt_snapshot_mutation();
  end if;
end $$;

create or replace function reject_board_attempt_progress_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'acknowledged board progress is immutable';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'board_attempt_progress_immutable'
      and tgrelid = 'board_attempt_progress'::regclass
  ) then
    create trigger board_attempt_progress_immutable
    before update or delete on board_attempt_progress
    for each row execute function reject_board_attempt_progress_mutation();
  end if;
end $$;

-- Enrollments: maps students to courses and carries BOTH experimental factors.
--
-- The design is a 2x2 factorial as of 31 Aug 2026 (DECISIONS.md, "The experimental
-- design is a 2x2 factorial"). The two columns below are drawn independently at
-- signup and again at course-join, and are fixed for that student's whole term.
create table if not exists course_enrollments (
  student_id       text not null references students(id),
  course_id        bigint not null references courses(id),
  -- FACTOR A -- the timer. Widened to include 'time-tight' / 'time-generous' by
  -- db/024, then 'time-off' by db/039 when the design moved from a dose contrast
  -- to presence/absence. 'time', 'adaptive' and 'none' are legacy values retained
  -- because narrowing would invalidate existing rows.
  --
  -- 'time-off' is NOT the same as 'none'. normalizeArm maps 'none' to NULL, which
  -- means "never assigned" and is excluded from analysis; 'time-off' is a student
  -- DRAWN into the untimed condition and is half of what the Factor A main effect
  -- is computed from. See db/039's header.
  experimental_arm text not null check (experimental_arm in ('time', 'adaptive', 'none', 'time-tight', 'time-generous', 'time-off')),

  -- FACTOR B -- social comparison (db/040). Nullable WITHOUT a default, on purpose:
  -- 'comparison-hidden' is a drawn control condition, NULL is a row that predates
  -- the factor and was never randomised. A default would silently enrol every
  -- pre-pilot row and every T-808 test pupil into the control group with no draw
  -- behind them. NULL passes a CHECK in Postgres, which is what lets the two
  -- coexist.
  comparison_arm   text check (comparison_arm in ('comparison-shown', 'comparison-hidden')),

  enrolled_at      timestamptz default now(),

  primary key (student_id, course_id)
);

-- Roster allowlist (db/025). The instructor loads the class list; signup CLAIMS
-- an unclaimed entry as part of the same statement that creates the student and
-- the enrollment. `where claimed_by is null` in that UPDATE is itself the lock —
-- a concurrent second claim blocks, then matches zero rows, so no account is
-- created. There is deliberately no application-level "is it claimed?" read in
-- the decision path.
--
-- roll_number is stored ALREADY NORMALISED by lib/identity/roll-number.ts, the
-- same function signup runs on what the student types. If those two diverge, no
-- student can match any roster row.
create table if not exists course_roster (
  course_id    bigint      not null references courses(id),
  roll_number  text        not null,
  full_name    text,
  -- No standalone FK: the composite one below is strictly stronger.
  claimed_by   text,
  claimed_at   timestamptz,
  added_by     text        references instructors(id),
  added_at     timestamptz not null default now(),

  primary key (course_id, roll_number),

  -- A half-written claim must not be representable.
  constraint course_roster_claim_pair_check
    check ((claimed_by is null) = (claimed_at is null)),

  -- The stored key must already be canonical. lib/identity/roll-number.ts emits
  -- exactly [A-Z0-9]+, so this rejects nothing the app can produce -- it catches
  -- a writer that bypasses the normaliser, which would otherwise store an
  -- unmatchable key and lock that student out silently.
  constraint course_roster_roll_number_normalised_check
    check (roll_number ~ '^[A-Z0-9]+$'),

  -- A claim must be BY the student whose own roll number this is, so a student
  -- holding one roll can never claim a roster row for another. MATCH SIMPLE, so
  -- unclaimed rows are exempt.
  constraint course_roster_claimed_by_roll_fkey
    foreign key (claimed_by, roll_number)
    references students (id, roll_number)
    deferrable initially deferred
);

-- One claim per student per course, enforced at the table rather than left as a
-- consequence of students_roll_number_upper_idx.
create unique index if not exists course_roster_claimed_by_idx
  on course_roster (course_id, claimed_by)
  where claimed_by is not null;

-- db/044_add_content_releases_and_leaderboards.sql
-- Migration 044: two-arm section-balanced assignment, selected-source content
-- releases, and immutable leaderboard snapshots.
--
-- ADDITIVE ONLY. Do not apply without the repository isolation check and a
-- fresh read-only live preflight. This migration intentionally preserves the
-- legacy comparison_arm column and every historical content/event row.
--
-- READ-ONLY PREFLIGHT (run on the intended Neon branch before apply):
--
--   show server_version; -- must be PostgreSQL 15+ (`UNIQUE NULLS NOT DISTINCT`)
--   select count(*) as courses from courses;
--   select course_id, count(*) from sources group by course_id order by course_id;
--   select count(*) filter (where course_id is null) as sources_without_course
--   from sources;
--   select count(*) filter (where course_id is null) as crossword_without_course
--   from crossword_boards;
--   select count(*) filter (where course_id is null) as connections_without_course
--   from connection_boards;
--   select experimental_arm, comparison_arm, count(*)
--   from course_enrollments group by 1, 2 order by 1, 2;
--   select course_id,
--     count(*) filter (where full_name is null or btrim(full_name) = '') as missing_names
--   from course_roster group by course_id order by course_id;
--
-- Stop if any existing live content cannot be attributed to a course. The
-- legacy-release backfill below never guesses from sources.subject.

alter table course_roster
  add column if not exists section text;

-- This ledger makes the within-section balance safe even when two signup/join
-- statements begin concurrently. A transaction-level advisory lock documents
-- and serializes the assignment boundary; the row UPSERT is the second,
-- snapshot-safe lock and records the assignment in the same transaction as the
-- caller's enrollment INSERT. If that INSERT fails, this increment rolls back.
create table if not exists course_section_timer_balance (
  course_id         bigint      not null references courses(id),
  section           text,
  time_tight_count  int         not null default 0,
  time_off_count    int         not null default 0,
  last_assigned_arm text        not null,
  updated_at        timestamptz not null default now(),

  constraint course_section_timer_balance_key
    unique nulls not distinct (course_id, section),
  constraint course_section_timer_balance_counts_check
    check (time_tight_count >= 0 and time_off_count >= 0),
  constraint course_section_timer_balance_arm_check
    check (last_assigned_arm in ('time-tight', 'time-off'))
);

create table if not exists course_section_settings (
  course_id bigint not null references courses(id) on delete cascade,
  section text not null,
  timer_arm text not null default 'time-tight',
  updated_at timestamptz not null default now(),
  constraint course_section_settings_pkey primary key (course_id, section),
  constraint course_section_settings_timer_arm_check check (timer_arm in ('time-tight', 'time-off')),
  constraint course_section_settings_section_not_empty check (btrim(section) <> '')
);

-- db/058: Append-only research transition ledger for section treatment changes (F8).
create table if not exists course_section_treatment_history (
  id                           bigserial    primary key,
  course_id                    bigint       not null references courses(id) on delete cascade,
  section                      text         not null,
  timer_arm                    text         not null check (timer_arm in ('time-tight', 'time-off')),
  changed_by                   text         references instructors(id),
  session_label                text,
  active_content_release_id    text,
  effective_from               timestamptz  not null default now(),

  constraint course_section_treatment_history_section_nonempty check (btrim(section) <> '')
);

create index if not exists course_section_treatment_history_course_sec_idx
  on course_section_treatment_history (course_id, section, effective_from desc);

create or replace function reject_treatment_history_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'course_section_treatment_history is an append-only research ledger and cannot be updated or deleted';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'course_section_treatment_history_no_mutation'
      and tgrelid = 'course_section_treatment_history'::regclass
  ) then
    create trigger course_section_treatment_history_no_mutation
    before update or delete on course_section_treatment_history
    for each row execute function reject_treatment_history_mutation();
  end if;
end $$;


create or replace function assign_timer_arm_for_roster(
  p_course_id bigint,
  p_roll_number text,
  p_tie_bit int
)
returns text
language plpgsql
volatile
as $$
declare
  v_section       text;
  v_arm           text;
begin
  select r.section
  into v_section
  from course_roster r
  where r.course_id = p_course_id
    and r.roll_number = p_roll_number;

  if not found then
    raise exception 'roster row not found for course % and roll number %',
      p_course_id, p_roll_number;
  end if;

  if v_section is null or btrim(v_section) = '' then
    return 'time-tight';
  end if;

  -- db/056: assignment and section toggles hold this row through commit.
  -- Return the actual conflict winner and preserve its update timestamp.
  insert into course_section_settings as settings (course_id, section, timer_arm)
  values (p_course_id, v_section,
    case when v_section = 'Section B' then 'time-off' else 'time-tight' end)
  on conflict (course_id, section) do update
    set timer_arm = settings.timer_arm
  returning timer_arm into v_arm;

  return v_arm;
end;
$$;

create table if not exists content_releases (
  id                       text        primary key,
  course_id                bigint      not null references courses(id),
  status                   text        not null default 'candidate',
  selected_source_ids      text[]      not null,
  created_at               timestamptz not null default now(),
  generation_started_at    timestamptz,
  generation_finished_at   timestamptz,
  ready_at                 timestamptz,
  published_at             timestamptz,
  failed_at                timestamptz,
  retired_at               timestamptz,
  failure_reason           text,
  generation_report        jsonb,

  constraint content_releases_id_course_key unique (id, course_id),
  constraint content_releases_status_check check (
    status in ('candidate', 'generating', 'review', 'ready', 'failed', 'retired')
  ),
  constraint content_releases_manifest_nonempty_check
    check (cardinality(selected_source_ids) > 0),
  constraint content_releases_generation_report_check
    check (generation_report is null or jsonb_typeof(generation_report) = 'object')
);

create index if not exists content_releases_course_created_idx
  on content_releases (course_id, created_at desc);

create or replace function validate_content_release_manifest()
returns trigger
language plpgsql
as $$
declare
  v_distinct_count int;
  v_valid_count    int;
begin
  if tg_op = 'UPDATE' and (
    new.id is distinct from old.id
    or new.course_id is distinct from old.course_id
    or new.selected_source_ids is distinct from old.selected_source_ids
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'content release identity and selected-source manifest are immutable';
  end if;

  select count(distinct source_id)::int
  into v_distinct_count
  from unnest(new.selected_source_ids) as selected(source_id);

  if v_distinct_count <> cardinality(new.selected_source_ids) then
    raise exception 'content release selected_source_ids must be unique';
  end if;

  select count(*)::int
  into v_valid_count
  from sources s
  where s.id = any(new.selected_source_ids)
    and s.course_id = new.course_id;

  if v_valid_count <> cardinality(new.selected_source_ids) then
    raise exception 'every selected source must exist and belong to content release course %',
      new.course_id;
  end if;

  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'content_releases_manifest_guard'
      and tgrelid = 'content_releases'::regclass
  ) then
    create trigger content_releases_manifest_guard
    before insert or update on content_releases
    for each row execute function validate_content_release_manifest();
  end if;
end $$;

create or replace function reject_content_release_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'content releases are retained and cannot be deleted';
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'content_releases_no_delete'
      and tgrelid = 'content_releases'::regclass
  ) then
    create trigger content_releases_no_delete
    before delete on content_releases
    for each row execute function reject_content_release_delete();
  end if;
end $$;

create table if not exists content_generation_runs (
  id               text        primary key,
  release_id       text        not null,
  course_id        bigint      not null,
  status           text        not null default 'queued',
  lease_token      text,
  queued_at        timestamptz not null default now(),
  started_at       timestamptz,
  heartbeat_at     timestamptz,
  lease_expires_at timestamptz,
  finished_at      timestamptz,
  report           jsonb,
  error_message    text,

  constraint content_generation_runs_release_fkey
    foreign key (release_id, course_id)
    references content_releases (id, course_id),
  constraint content_generation_runs_status_check
    check (status in ('queued', 'running', 'succeeded', 'failed')),
  constraint content_generation_runs_report_check
    check (report is null or jsonb_typeof(report) = 'object'),
  constraint content_generation_runs_id_course_lease_key
    unique nulls not distinct (id, course_id, lease_token)
);

create unique index if not exists content_generation_runs_one_pending_per_course_uidx
  on content_generation_runs (course_id)
  where status in ('queued', 'running');

create index if not exists content_generation_runs_release_idx
  on content_generation_runs (release_id, queued_at desc);

create table if not exists course_generation_leases (
  course_id          bigint      primary key references courses(id),
  generation_run_id  text        not null,
  lease_token        text        not null,
  acquired_at        timestamptz not null,
  heartbeat_at       timestamptz not null,
  expires_at         timestamptz not null,
  released_at        timestamptz,

  constraint course_generation_leases_run_fkey
    foreign key (generation_run_id, course_id, lease_token)
    references content_generation_runs (id, course_id, lease_token),
  constraint course_generation_leases_token_key unique (lease_token),
  constraint course_generation_leases_time_check
    check (
      heartbeat_at >= acquired_at
      and expires_at > heartbeat_at
      and (released_at is null or released_at >= acquired_at)
    )
);

create table if not exists content_release_game_status (
  release_id      text        not null references content_releases(id),
  game_type       text        not null,
  status          text        not null default 'pending',
  generated_count int         not null default 0,
  reviewed_count  int         not null default 0,
  playable_count  int         not null default 0,
  report           jsonb,
  updated_at       timestamptz not null default now(),

  primary key (release_id, game_type),
  constraint content_release_game_status_game_type_check check (
    game_type in (
      'quiz-normal',
      'quiz-rapid',
      'match',
      'choose-word',
      'connections',
      'crossword'
    )
  ),
  constraint content_release_game_status_state_check check (
    status in ('pending', 'generating', 'review', 'ready', 'blocked', 'failed')
  ),
  constraint content_release_game_status_counts_check check (
    generated_count >= 0 and reviewed_count >= 0 and playable_count >= 0
  ),
  constraint content_release_game_status_report_check
    check (report is null or jsonb_typeof(report) = 'object')
);

alter table courses
  add column if not exists active_content_release_id text,
  add column if not exists leaderboard_approved_at timestamptz,
  add column if not exists leaderboard_approval_reference text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'courses_active_content_release_course_fkey'
      and conrelid = 'courses'::regclass
  ) then
    alter table courses
      add constraint courses_active_content_release_course_fkey
      foreign key (active_content_release_id, id)
      references content_releases (id, course_id)
      not valid;
  end if;
end $$;

alter table courses validate constraint courses_active_content_release_course_fkey;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'courses_leaderboard_approval_pair_check'
      and conrelid = 'courses'::regclass
  ) then
    alter table courses
      add constraint courses_leaderboard_approval_pair_check
      check (
        (leaderboard_approved_at is null)
          = (leaderboard_approval_reference is null)
        and (
          leaderboard_approval_reference is null
          or btrim(leaderboard_approval_reference) <> ''
        )
      ) not valid;
  end if;
end $$;

alter table courses validate constraint courses_leaderboard_approval_pair_check;

alter table content_items
  add column if not exists content_release_id text references content_releases(id);

alter table connection_groups
  add column if not exists content_release_id text references content_releases(id);

alter table connection_boards
  add column if not exists content_release_id text references content_releases(id);

alter table crossword_boards
  add column if not exists content_release_id text references content_releases(id);

-- Create one immutable release for each existing course-backed library. This
-- keeps DT-2026 reachable when serving begins filtering through the active
-- release pointer. A course created after this migration remains NULL until a
-- reviewed replacement is published.
insert into content_releases (
  id,
  course_id,
  status,
  selected_source_ids,
  created_at,
  generation_finished_at,
  ready_at,
  published_at,
  generation_report
)
select
  'legacy-course-' || s.course_id::text,
  s.course_id,
  'ready',
  array_agg(s.id order by s.id),
  now(),
  now(),
  now(),
  now(),
  jsonb_build_object('kind', 'legacy-backfill', 'migration', '044')
from sources s
where s.course_id is not null
group by s.course_id
on conflict (id) do nothing;

update content_items ci
set content_release_id = 'legacy-course-' || s.course_id::text
from sources s
where ci.source_id = s.id
  and s.course_id is not null
  and ci.content_release_id is null;

update connection_groups cg
set content_release_id = resolved.content_release_id
from (
  select cgm.group_id, min(ci.content_release_id) as content_release_id
  from connection_group_members cgm
  join content_items ci on ci.id = cgm.content_item_id
  group by cgm.group_id
  having count(*) filter (where ci.content_release_id is null) = 0
     and count(distinct ci.content_release_id) = 1
) resolved
where cg.id = resolved.group_id
  and cg.content_release_id is null;

update connection_boards cb
set content_release_id = cr.id
from content_releases cr
where cr.id = 'legacy-course-' || cb.course_id::text
  and cb.content_release_id is null;

update crossword_boards cb
set content_release_id = cr.id
from content_releases cr
where cr.id = 'legacy-course-' || cb.course_id::text
  and cb.content_release_id is null;

update courses c
set active_content_release_id = cr.id
from content_releases cr
where cr.course_id = c.id
  and cr.id = 'legacy-course-' || c.id::text
  and c.active_content_release_id is null;

create or replace function validate_active_content_release()
returns trigger
language plpgsql
as $$
declare
  v_game_count  int;
  v_ready_count int;
begin
  if new.active_content_release_id is null
    or new.active_content_release_id is not distinct from old.active_content_release_id
  then
    return new;
  end if;

  if not exists (
    select 1 from content_releases cr
    where cr.id = new.active_content_release_id
      and cr.course_id = new.id
      and cr.status = 'ready'
  ) then
    raise exception 'active content release must be ready and belong to its course';
  end if;

  select count(*)::int,
         count(*) filter (where status = 'ready')::int
  into v_game_count, v_ready_count
  from content_release_game_status
  where release_id = new.active_content_release_id;

  if v_game_count <> 6 or v_ready_count <> 6 then
    raise exception 'active content release requires all six enabled games ready';
  end if;

  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'courses_active_content_release_ready_guard'
      and tgrelid = 'courses'::regclass
  ) then
    create trigger courses_active_content_release_ready_guard
    before update of active_content_release_id on courses
    for each row execute function validate_active_content_release();
  end if;
end $$;

create or replace function publish_content_release(
  p_course_id bigint,
  p_release_id text
)
returns text
language plpgsql
as $$
declare
  v_previous_release_id text;
  v_release_status      text;
  v_selected_source_ids text[];
  v_source_cap          int;
  v_mcq_generated       int;
  v_mcq_reviewed        int;
  v_match_generated     int;
  v_match_reviewed      int;
  v_word_generated      int;
  v_word_reviewed       int;
  v_connections_total   int;
  v_connections_ready   int;
  v_crossword_total     int;
  v_crossword_ready     int;
begin
  select c.active_content_release_id
  into v_previous_release_id
  from courses c
  where c.id = p_course_id
  for update;

  if not found then
    raise exception 'course % does not exist', p_course_id;
  end if;

  select r.status, r.selected_source_ids
  into v_release_status, v_selected_source_ids
  from content_releases r
  where r.id = p_release_id
    and r.course_id = p_course_id
  for update;

  if not found then
    raise exception 'content release % does not belong to course %',
      p_release_id, p_course_id;
  end if;

  if v_release_status not in ('review', 'ready') then
    raise exception 'content release % is not awaiting review publication', p_release_id;
  end if;

  if cardinality(v_selected_source_ids) < 2 then
    raise exception 'crossword publication requires at least two selected sources';
  end if;

  -- Publication is rare and correctness is the boundary: hold review and
  -- authoring tables stable until the ready rows, pointer swap and retirement
  -- commit together. Without these locks an approval withdrawal or late board
  -- edit could race the readiness aggregates below.
  lock table content_items,
    connection_groups,
    connection_group_members,
    connection_boards,
    connection_board_groups,
    crossword_boards,
    crossword_entries
  in share mode;

  v_source_cap := case cardinality(v_selected_source_ids)
    when 2 then 10
    when 3 then 7
    else 6
  end;

  select
    count(*) filter (where ci.kind = 'mcq')::int,
    count(*) filter (
      where ci.kind = 'mcq'
        and ci.reviewed_at is not null
        and ci.retired_at is null
    )::int,
    count(*) filter (
      where ci.kind = 'term_definition'
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
    )::int,
    count(*) filter (
      where ci.kind = 'term_definition'
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
        and ci.reviewed_at is not null
        and ci.retired_at is null
    )::int,
    count(*) filter (
      where ci.kind = 'term_definition'
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
        and jsonb_array_length(ci.distractors) >= 3
    )::int,
    count(*) filter (
      where ci.kind = 'term_definition'
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
        and jsonb_array_length(ci.distractors) >= 3
        and ci.reviewed_at is not null
        and ci.retired_at is null
    )::int
  into
    v_mcq_generated,
    v_mcq_reviewed,
    v_match_generated,
    v_match_reviewed,
    v_word_generated,
    v_word_reviewed
  from content_items ci
  where ci.content_release_id = p_release_id;

  select
    count(*)::int,
    count(*) filter (
      where
        (select count(*) from connection_board_groups bg where bg.board_id = b.id) = 4
        and not exists (
          select 1
          from connection_board_groups bg
          left join connection_group_members gm on gm.group_id = bg.group_id
          where bg.board_id = b.id
          group by bg.group_id
          having count(gm.content_item_id) <> 4
        )
        and (
          select count(distinct gm.content_item_id)
          from connection_board_groups bg
          join connection_groups cg on cg.id = bg.group_id
          join connection_group_members gm on gm.group_id = bg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where bg.board_id = b.id
            and cg.content_release_id = p_release_id
            and cg.retired_at is null
            and btrim(cg.label) <> ''
            and ci.content_release_id = p_release_id
            and ci.reviewed_at is not null
            and ci.retired_at is null
        ) = 16
        and not exists (
          select 1
          from connection_board_groups bg
          join connection_groups cg on cg.id = bg.group_id
          join connection_group_members gm on gm.group_id = bg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where bg.board_id = b.id
            and (
              cg.content_release_id is distinct from p_release_id
              or cg.retired_at is not null
              or btrim(cg.label) = ''
              or ci.content_release_id is distinct from p_release_id
              or ci.reviewed_at is null
              or ci.retired_at is not null
            )
        )
    )::int
  into v_connections_total, v_connections_ready
  from connection_boards b
  where b.content_release_id = p_release_id
    and b.course_id = p_course_id
    and b.retired_at is null;

  select
    count(*)::int,
    count(*) filter (
      where
        (
          select count(*)
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and ci.content_release_id = p_release_id
            and btrim(ce.clue) <> ''
            and btrim(ce.fragment) <> ''
            and ci.reviewed_at is not null
            and ci.retired_at is null
        ) >= 6
        and (
          select count(distinct ci.source_id)
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and ci.content_release_id = p_release_id
            and ci.reviewed_at is not null
            and ci.retired_at is null
        ) >= 2
        and not exists (
          select 1
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and (
              ci.content_release_id is distinct from p_release_id
              or btrim(ce.clue) = ''
              or btrim(ce.fragment) = ''
              or ci.reviewed_at is null
              or ci.retired_at is not null
            )
        )
        and not exists (
          select 1
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
          group by ci.source_id
          having count(*) > v_source_cap
        )
    )::int
  into v_crossword_total, v_crossword_ready
  from crossword_boards b
  where b.content_release_id = p_release_id
    and b.course_id = p_course_id
    and b.retired_at is null;

  if v_mcq_reviewed < 1
    or v_match_reviewed < 6
    or v_word_reviewed < 1
    or v_connections_ready < 1
    or v_crossword_ready < 1
  then
    raise exception 'content release % is not reviewed and playable in all six enabled games',
      p_release_id;
  end if;

  insert into content_release_game_status (
    release_id,
    game_type,
    status,
    generated_count,
    reviewed_count,
    playable_count,
    report,
    updated_at
  ) values
    (p_release_id, 'quiz-normal', 'ready', v_mcq_generated, v_mcq_reviewed, v_mcq_reviewed, jsonb_build_object('status', 'ready'), now()),
    (p_release_id, 'quiz-rapid', 'ready', v_mcq_generated, v_mcq_reviewed, v_mcq_reviewed, jsonb_build_object('status', 'ready'), now()),
    (p_release_id, 'match', 'ready', v_match_generated, v_match_reviewed, v_match_reviewed, jsonb_build_object('status', 'ready'), now()),
    (p_release_id, 'choose-word', 'ready', v_word_generated, v_word_reviewed, v_word_reviewed, jsonb_build_object('status', 'ready'), now()),
    (p_release_id, 'connections', 'ready', v_connections_total, v_connections_ready, v_connections_ready, jsonb_build_object('status', 'ready'), now()),
    (p_release_id, 'crossword', 'ready', v_crossword_total, v_crossword_ready, v_crossword_ready,
      jsonb_build_object('status', 'ready', 'selectedSourceCount', cardinality(v_selected_source_ids), 'perSourceCap', v_source_cap), now())
  on conflict (release_id, game_type) do update
  set status = excluded.status,
      generated_count = excluded.generated_count,
      reviewed_count = excluded.reviewed_count,
      playable_count = excluded.playable_count,
      report = excluded.report,
      updated_at = excluded.updated_at;

  update content_releases
  set status = 'ready',
      generation_finished_at = coalesce(generation_finished_at, now()),
      ready_at = coalesce(ready_at, now()),
      published_at = coalesce(published_at, now()),
      failed_at = null,
      failure_reason = null
  where id = p_release_id
    and course_id = p_course_id;

  update courses
  set active_content_release_id = p_release_id
  where id = p_course_id;

  if v_previous_release_id is not null
    and v_previous_release_id <> p_release_id
  then
    update content_releases
    set status = 'retired',
        retired_at = coalesce(retired_at, now())
    where id = v_previous_release_id
      and course_id = p_course_id;
  end if;

  return p_release_id;
end;
$$;

create index if not exists content_items_release_live_idx
  on content_items (content_release_id, kind)
  where retired_at is null;

create index if not exists connection_groups_release_live_idx
  on connection_groups (content_release_id)
  where retired_at is null;

create index if not exists connection_boards_release_live_idx
  on connection_boards (content_release_id)
  where retired_at is null;

create index if not exists crossword_boards_release_live_idx
  on crossword_boards (content_release_id)
  where retired_at is null;

create or replace function enforce_content_release_membership()
returns trigger
language plpgsql
as $$
declare
  v_release_id text;
begin
  if tg_table_name = 'content_items' then
    v_release_id := new.content_release_id;
    if tg_op = 'UPDATE'
      and old.content_release_id is not null
      and new.content_release_id is distinct from old.content_release_id
    then
      raise exception 'content item release association is immutable once set';
    end if;
    if v_release_id is not null and not exists (
      select 1 from content_releases cr
      where cr.id = v_release_id
        and new.source_id = any(cr.selected_source_ids)
    ) then
      raise exception 'content item source is outside its selected release manifest';
    end if;
  elsif tg_table_name = 'connection_groups' then
    v_release_id := new.content_release_id;
    if tg_op = 'UPDATE'
      and old.content_release_id is not null
      and new.content_release_id is distinct from old.content_release_id
    then
      raise exception '% release association is immutable once set', tg_table_name;
    end if;
    if v_release_id is not null and not exists (
      select 1 from content_releases cr where cr.id = v_release_id
    ) then
      raise exception 'connection group content release does not exist';
    end if;
  elsif tg_table_name in ('connection_boards', 'crossword_boards') then
    v_release_id := new.content_release_id;
    if tg_op = 'UPDATE'
      and old.content_release_id is not null
      and new.content_release_id is distinct from old.content_release_id
    then
      raise exception '% release association is immutable once set', tg_table_name;
    end if;
    if v_release_id is not null and not exists (
      select 1 from content_releases cr
      where cr.id = v_release_id
        and cr.course_id = new.course_id
    ) then
      raise exception '% course does not match its content release', tg_table_name;
    end if;
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'content_items_release_guard' and tgrelid = 'content_items'::regclass) then
    create trigger content_items_release_guard
    before insert or update of content_release_id, source_id on content_items
    for each row execute function enforce_content_release_membership();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'connection_groups_release_guard' and tgrelid = 'connection_groups'::regclass) then
    create trigger connection_groups_release_guard
    before insert or update of content_release_id on connection_groups
    for each row execute function enforce_content_release_membership();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'connection_boards_release_guard' and tgrelid = 'connection_boards'::regclass) then
    create trigger connection_boards_release_guard
    before insert or update of content_release_id, course_id on connection_boards
    for each row execute function enforce_content_release_membership();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crossword_boards_release_guard' and tgrelid = 'crossword_boards'::regclass) then
    create trigger crossword_boards_release_guard
    before insert or update of content_release_id, course_id on crossword_boards
    for each row execute function enforce_content_release_membership();
  end if;
end $$;

create or replace function enforce_release_scoped_authoring()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'connection_group_members' then
    if not exists (
      select 1
      from connection_groups cg
      join content_items ci on ci.id = new.content_item_id
      where cg.id = new.group_id
        and cg.content_release_id is not distinct from ci.content_release_id
    ) then
      raise exception 'connection group member must come from the group content release';
    end if;
  elsif tg_table_name = 'connection_board_groups' then
    if not exists (
      select 1
      from connection_boards cb
      join connection_groups cg on cg.id = new.group_id
      where cb.id = new.board_id
        and cb.content_release_id is not distinct from cg.content_release_id
    ) then
      raise exception 'connection board group must come from the board content release';
    end if;
  elsif tg_table_name = 'crossword_entries' then
    if not exists (
      select 1
      from crossword_boards cb
      join content_items ci on ci.id = new.content_item_id
      where cb.id = new.board_id
        and cb.content_release_id is not distinct from ci.content_release_id
    ) then
      raise exception 'crossword entry must come from the board content release';
    end if;
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'connection_group_members_release_guard' and tgrelid = 'connection_group_members'::regclass) then
    create trigger connection_group_members_release_guard
    before insert or update of group_id, content_item_id on connection_group_members
    for each row execute function enforce_release_scoped_authoring();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'connection_board_groups_release_guard' and tgrelid = 'connection_board_groups'::regclass) then
    create trigger connection_board_groups_release_guard
    before insert or update of board_id, group_id on connection_board_groups
    for each row execute function enforce_release_scoped_authoring();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'crossword_entries_release_guard' and tgrelid = 'crossword_entries'::regclass) then
    create trigger crossword_entries_release_guard
    before insert or update of board_id, content_item_id on crossword_entries
    for each row execute function enforce_release_scoped_authoring();
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'course_enrollments_student_course_arm_key'
      and conrelid = 'course_enrollments'::regclass
  ) then
    alter table course_enrollments
      add constraint course_enrollments_student_course_arm_key
      unique (student_id, course_id, experimental_arm);
  end if;
end $$;

create table if not exists leaderboard_snapshots (
  id                 text        primary key,
  course_id          bigint      not null references courses(id),
  experimental_arm   text        not null,
  boundary_at        timestamptz not null,
  cutoff_at          timestamptz not null,
  cutoff_event_id    bigint,
  scoring_version    text        not null,
  standings          jsonb       not null,
  entry_count        int         not null,
  captured_at        timestamptz not null default now(),
  capture_snapshot   text,
  expected_sections  jsonb,
  created_at         timestamptz not null default now(),

  constraint leaderboard_snapshots_id_course_key unique (id, course_id),
  constraint leaderboard_snapshots_id_course_arm_key
    unique (id, course_id, experimental_arm),
  constraint leaderboard_snapshots_arm_check
    check (experimental_arm in ('time-tight', 'time-off')),
  constraint leaderboard_snapshots_standings_check
    check (jsonb_typeof(standings) = 'array'),
  constraint leaderboard_snapshots_entry_count_check
    check (entry_count >= 0 and entry_count = jsonb_array_length(standings)),
  constraint leaderboard_snapshots_scoring_version_check
    check (btrim(scoring_version) <> ''),
  constraint leaderboard_snapshots_cutoff_check
    check (cutoff_at = boundary_at),
  constraint leaderboard_snapshots_expected_sections_check
    check (expected_sections is null or jsonb_typeof(expected_sections) = 'array'),
  section            text,
  constraint leaderboard_snapshots_natural_key
    unique nulls not distinct (course_id, section, experimental_arm, boundary_at, scoring_version)
);

create index if not exists leaderboard_snapshots_latest_idx
  on leaderboard_snapshots (course_id, experimental_arm, boundary_at desc);

create table if not exists leaderboard_exposures (
  id          bigserial   primary key,
  snapshot_id text        not null,
  student_id  text        not null,
  course_id   bigint      not null,
  experimental_arm text   not null,
  session_id  text,
  shown_at    timestamptz not null default now(),

  constraint leaderboard_exposures_snapshot_fkey
    foreign key (snapshot_id, course_id, experimental_arm)
    references leaderboard_snapshots (id, course_id, experimental_arm),
  section          text,
  constraint leaderboard_exposures_enrollment_fkey
    foreign key (student_id, course_id)
    references course_enrollments (student_id, course_id),
  constraint leaderboard_exposures_arm_check
    check (experimental_arm in ('time-tight', 'time-off'))
);

create index if not exists leaderboard_exposures_student_shown_idx
  on leaderboard_exposures (student_id, shown_at desc);

create index if not exists leaderboard_exposures_snapshot_idx
  on leaderboard_exposures (snapshot_id, shown_at);

create or replace function validate_leaderboard_exposure()
returns trigger
language plpgsql
as $$
begin
  if not exists (
    select 1 from courses c
    where c.id = new.course_id
      and c.leaderboard_approved_at is not null
      and c.leaderboard_approval_reference is not null
  ) then
    raise exception 'leaderboard exposure requires documented course approval';
  end if;
  return new;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'leaderboard_exposures_approval_guard' and tgrelid = 'leaderboard_exposures'::regclass) then
    create trigger leaderboard_exposures_approval_guard
    before insert on leaderboard_exposures
    for each row execute function validate_leaderboard_exposure();
  end if;
end $$;

create or replace function reject_immutable_research_record_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception '% rows are immutable', tg_table_name;
end;
$$;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'leaderboard_snapshots_immutable' and tgrelid = 'leaderboard_snapshots'::regclass) then
    create trigger leaderboard_snapshots_immutable
    before update or delete on leaderboard_snapshots
    for each row execute function reject_immutable_research_record_mutation();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'leaderboard_exposures_immutable' and tgrelid = 'leaderboard_exposures'::regclass) then
create trigger leaderboard_exposures_immutable
    before update or delete on leaderboard_exposures
    for each row execute function reject_immutable_research_record_mutation();
  end if;
end $$;

-- db/045_quiz_serve_anchor.sql
-- Requires db/044. Server-owned quiz markers snapshot the eligible item and
-- release at serve time; a five-minute bucket limits repeat serves while a
-- one-open index prevents banking during the 24-hour answer lifetime.
create table if not exists quiz_serve_anchors (
  nonce              text        primary key,
  student_id         text        not null references students(id),
  course_id          bigint      not null references courses(id),
  content_item_id    text        not null references content_items(id),
  game_type          text        not null,
  content_release_id text        not null,
  answer_index       int         not null,
  option_count       int         not null,
  difficulty_level   int,
  serve_bucket       text        not null,
  session_id         text        not null,
  client_round       int,
  lever              text        not null,
  time_limit         int,
  deadline_at        timestamptz,
  served_at          timestamptz not null default now(),
  expires_at         timestamptz not null,
  consumed_at        timestamptz,
  consumed_event_id  bigint      unique references events(id),
  invalidated_at     timestamptz,
  constraint quiz_serve_anchors_release_fkey
    foreign key (content_release_id, course_id)
    references content_releases (id, course_id),
  constraint quiz_serve_anchors_game_check
    check (game_type in ('quiz-normal', 'quiz-rapid')),
  constraint quiz_serve_anchors_answer_check
    check (option_count > 0 and answer_index >= 0 and answer_index < option_count),
  constraint quiz_serve_anchors_time_check
    check (
      expires_at > served_at
      and lever in ('adaptive', 'time', 'none')
      and (
        (lever = 'time' and time_limit > 0 and deadline_at is not null)
        or (lever <> 'time' and time_limit is null and deadline_at is null)
      )
    ),
  constraint quiz_serve_anchors_consumption_check
    check ((consumed_at is null) = (consumed_event_id is null)),
  constraint quiz_serve_anchors_terminal_check
    check (not (consumed_event_id is not null and invalidated_at is not null)),
  constraint quiz_serve_anchors_bucket_key
    unique (student_id, course_id, content_item_id, serve_bucket)
);

create unique index if not exists quiz_serve_anchors_one_open_uidx
  on quiz_serve_anchors (student_id, course_id, content_item_id)
  where consumed_event_id is null and invalidated_at is null;

create index if not exists quiz_serve_anchors_event_idx
  on quiz_serve_anchors (consumed_event_id)
  where consumed_event_id is not null;

create or replace function commit_quiz_answer(
  p_nonce text, p_student_id text, p_course_id bigint, p_selected int,
  p_correct_points int, p_wrong_points int
)
returns table (
  outcome text, is_correct boolean, correct_index int,
  points_delta int, net_after int
)
language plpgsql
as $$
declare
  v_anchor quiz_serve_anchors%rowtype;
  v_event_id bigint;
  v_correct boolean;
  v_points int;
  v_net int;
  v_lever text;
  v_time_limit int;
  v_time_taken_ms int;
begin
  select a.* into v_anchor
  from quiz_serve_anchors a
  where a.nonce = p_nonce
    and a.student_id = p_student_id
    and a.course_id = p_course_id
  for update;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  if v_anchor.consumed_event_id is not null then
    return query
      select 'replay'::text, e.is_correct, v_anchor.answer_index,
             e.points_delta, e.net_after
      from events e
      where e.id = v_anchor.consumed_event_id
        and e.event_type = 'question_answered'
        and e.student_id = p_student_id
        and e.course_id = p_course_id;
    if not found then
      return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    end if;
    return;
  end if;

  if v_anchor.invalidated_at is not null or v_anchor.expires_at <= clock_timestamp() then
    return query select 'expired'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  if not exists (
    select 1
    from content_releases cr
    join content_items ci
      on ci.id = v_anchor.content_item_id
     and ci.content_release_id = cr.id
    where cr.id = v_anchor.content_release_id
      and cr.course_id = v_anchor.course_id
      and cr.published_at is not null
  ) then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  if p_selected is not null
    and (p_selected < 0 or p_selected >= v_anchor.option_count)
  then
    return query select 'invalid-selection'::text, null::boolean,
                        v_anchor.answer_index, null::int, null::int;
    return;
  end if;

  perform 1
  from course_enrollments ce
  where ce.student_id = p_student_id
    and ce.course_id = p_course_id
  for update of ce;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  v_lever := v_anchor.lever;
  v_time_limit := v_anchor.time_limit;
  v_time_taken_ms := least(
    2147483647,
    greatest(0, floor(extract(epoch from (clock_timestamp() - v_anchor.served_at)) * 1000))
  )::int;

  v_correct := p_selected is not null
    and p_selected = v_anchor.answer_index
    and (v_anchor.deadline_at is null or clock_timestamp() <= v_anchor.deadline_at);
  v_points := case when v_correct then p_correct_points else p_wrong_points end;
  select coalesce(sum(e.points_delta), 0)::int + v_points
  into v_net
  from events e
  where e.event_type = 'question_answered'
    and e.student_id = p_student_id
    and e.course_id = p_course_id
    and e.game_type = v_anchor.game_type
    and e.session_id = v_anchor.session_id
    and e.round is not distinct from v_anchor.client_round;

  insert into events (
    session_id, student_id, course_id, event_type, game_type, mode, lever,
    round, content_item_id, selected_option, difficulty_level,
    adapt_granularity, time_limit, time_taken_ms, is_correct, points_delta,
    negative_applied, net_after
  ) values (
    v_anchor.session_id, p_student_id, p_course_id, 'question_answered',
    v_anchor.game_type,
    case when v_anchor.game_type = 'quiz-rapid' then 'rapid' else 'normal' end,
    v_lever, v_anchor.client_round, v_anchor.content_item_id, p_selected,
    v_anchor.difficulty_level, 'item', v_time_limit, v_time_taken_ms,
    v_correct, v_points, not v_correct, v_net
  ) returning id into v_event_id;

  update quiz_serve_anchors
  set consumed_at = now(), consumed_event_id = v_event_id
  where nonce = v_anchor.nonce;

  return query select 'inserted'::text, v_correct, v_anchor.answer_index,
                      v_points, v_net;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--
--   select c.id, c.active_content_release_id, cr.selected_source_ids
--   from courses c left join content_releases cr
--     on cr.id = c.active_content_release_id order by c.id;
--   select count(*) filter (where content_release_id is null) from content_items;
--   select count(*) filter (where content_release_id is null) from connection_groups;
--   select count(*) filter (where content_release_id is null) from connection_boards;
--   select count(*) filter (where content_release_id is null) from crossword_boards;
--   select course_id,
--     count(*) filter (where full_name is null or btrim(full_name) = '') as missing_names,
--     count(*) filter (where section is null or btrim(section) = '') as missing_sections
--   from course_roster group by course_id order by course_id;
--   select proname, proargtypes::regtype[] from pg_proc
--   where proname in ('assign_timer_arm_for_roster', 'publish_content_release')
--   order by proname;
--   select indexname, indexdef from pg_indexes where indexname in (
--     'content_generation_runs_one_pending_per_course_uidx',
--     'content_items_release_live_idx',
--     'leaderboard_snapshots_latest_idx',
--     'leaderboard_exposures_student_shown_idx'
--   ) order by indexname;

-- db/046_freeze_published_release_artifacts.sql

-- Published releases are immutable evidence and must remain usable by issued attempts.
-- Candidate authoring is allowed; publication serializes with these row checks.
create or replace function reject_published_release_artifact_mutation()
returns trigger language plpgsql as $$
declare
  row_data jsonb;
  old_data jsonb;
  artifact_release_id text;
  old_artifact_release_id text;
  release_published_at timestamptz;
begin
  row_data := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  old_data := case when tg_op = 'UPDATE' then to_jsonb(old) else null end;

  if tg_table_name in ('content_items', 'connection_groups', 'connection_boards', 'crossword_boards') then
    artifact_release_id := coalesce(old_data->>'content_release_id', row_data->>'content_release_id');
  elsif tg_table_name = 'connection_group_members' then
    select content_release_id into artifact_release_id
    from connection_groups where id = row_data->>'group_id';
  elsif tg_table_name = 'connection_board_groups' then
    select content_release_id into artifact_release_id
    from connection_boards where id = row_data->>'board_id';
  elsif tg_table_name = 'crossword_entries' then
    select content_release_id into artifact_release_id
    from crossword_boards where id = row_data->>'board_id';
  else
    raise exception 'Unsupported release artifact table: %', tg_table_name;
  end if;

  -- A child-row UPDATE could move a link away from a published parent. Check
  -- that former parent as well as the new one before allowing the mutation.
  if tg_op = 'UPDATE' and tg_table_name = 'connection_group_members' then
    select content_release_id into old_artifact_release_id
    from connection_groups where id = old_data->>'group_id';
  elsif tg_op = 'UPDATE' and tg_table_name = 'connection_board_groups' then
    select content_release_id into old_artifact_release_id
    from connection_boards where id = old_data->>'board_id';
  elsif tg_op = 'UPDATE' and tg_table_name = 'crossword_entries' then
    select content_release_id into old_artifact_release_id
    from crossword_boards where id = old_data->>'board_id';
  end if;

  if old_artifact_release_id is not null and old_artifact_release_id is distinct from artifact_release_id then
    select published_at into release_published_at
    from content_releases where id = old_artifact_release_id for share;
    if release_published_at is not null then
      raise exception 'Published release % artifacts are immutable', old_artifact_release_id
        using errcode = 'check_violation';
    end if;
  end if;

  if artifact_release_id is not null then
    select published_at into release_published_at
    from content_releases where id = artifact_release_id for share;
    if release_published_at is not null then
      -- Facility statistics are observational and do not change served content.
      if tg_table_name = 'content_items' and tg_op = 'UPDATE'
        and (to_jsonb(new) - 'empirical_p' - 'p_responses')
          = (to_jsonb(old) - 'empirical_p' - 'p_responses') then
        return new;
      end if;
      raise exception 'Published release % artifacts are immutable', artifact_release_id
        using errcode = 'check_violation';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

-- Exposure is a per-student, per-snapshot fact. A browser retry must not
-- manufacture additional research events for the same rendered standing.
create unique index if not exists leaderboard_exposures_snapshot_student_uidx
  on leaderboard_exposures (snapshot_id, student_id);

do $$
declare
  artifact_table text;
  trigger_name text;
begin
  foreach artifact_table in array array[
    'content_items', 'connection_groups', 'connection_group_members',
    'connection_boards', 'connection_board_groups',
    'crossword_boards', 'crossword_entries'
  ] loop
    trigger_name := artifact_table || '_published_release_freeze';
    if not exists (
      select 1 from pg_trigger
      where tgrelid = artifact_table::regclass and tgname = trigger_name and not tgisinternal
    ) then
      execute format('create trigger %I before insert or update or delete on %I for each row execute function reject_published_release_artifact_mutation()',
        trigger_name, artifact_table);
    end if;
  end loop;
end $$;


-- Migration 047: server-owned Choose Word timer deadline and atomic scoring.
--
-- Requires db/035 (word nonce markers) and db/031 (events.course_id). Additive
-- only. Apply before deploying the routes that reference answer_deadline_at
-- and commit_word_answer. Do not apply merely because this file exists.
--
-- READ-ONLY PREFLIGHT:
--   select to_regclass('public.events'); -- must be non-NULL
--   select indexname from pg_indexes
--   where indexname in ('events_answer_nonce_uidx', 'events_serve_bucket_uidx');

alter table events
  add column if not exists answer_deadline_at timestamptz,
  add column if not exists answer_expires_at timestamptz,
  add column if not exists answer_consumed_at timestamptz,
  add column if not exists answer_consumed_event_id bigint references events(id),
  add column if not exists answer_invalidated_at timestamptz;

-- One open marker per student/course/item closes cross-bucket banking while
-- allowing an untimed marker to remain valid for 24 hours. Legacy markers
-- have lever NULL and are deliberately outside this index.
create unique index if not exists events_word_one_open_marker_uidx
  on events (student_id, course_id, content_item_id, game_type)
  where event_type = 'board_token_issued'
    and game_type = 'choose-word'
    and lever in ('time', 'none')
    and answer_consumed_at is null
    and answer_invalidated_at is null;

-- The signed token nonce equals the marker question_id after this migration's
-- app change. One function call is one PostgreSQL transaction through Neon:
-- it locks that marker, returns a committed replay first, checks the marker's
-- five-minute authorization lifetime with the wall clock, applies the stored
-- treatment deadline, and inserts the scored event exactly once.
create or replace function commit_word_answer(
  p_nonce text,
  p_actor_key text,
  p_course_id bigint,
  p_item_id text,
  p_submitted_text text,
  p_mode text,
  p_difficulty_level int,
  p_answer_correct boolean,
  p_correct_points int,
  p_wrong_points int
)
returns table (
  outcome text,
  is_correct boolean,
  points_delta int,
  net_after int
)
language plpgsql
as $$
declare
  v_marker events%rowtype;
  v_existing events%rowtype;
  v_correct boolean;
  v_points int;
  v_net int;
  v_time_taken_ms int;
  v_event_id bigint;
begin
  -- A committed retry remains replayable even when the marker or treatment
  -- deadline has since elapsed. The stored outcome is never regraded.
  select e.* into v_existing
  from events e
  where e.event_type = 'question_answered'
    and e.answer_nonce = p_nonce
    and e.actor_key = p_actor_key
  order by e.id desc
  limit 1;

  if found then
    return query select 'replay'::text, v_existing.is_correct,
                        v_existing.points_delta, v_existing.net_after;
    return;
  end if;

  select s.* into v_marker
  from events s
  where s.event_type = 'board_token_issued'
    and s.game_type = 'choose-word'
    and s.question_id = p_nonce
    and s.student_id = p_actor_key
    and s.course_id = p_course_id
    and s.content_item_id = p_item_id
  for update;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int;
    return;
  end if;

  -- A concurrent redemption may have committed while this call waited for
  -- the marker lock. Read it again after acquiring the lock.
  select e.* into v_existing
  from events e
  where e.event_type = 'question_answered'
    and e.answer_nonce = p_nonce
    and e.actor_key = p_actor_key
  order by e.id desc
  limit 1;

  if found then
    return query select 'replay'::text, v_existing.is_correct,
                        v_existing.points_delta, v_existing.net_after;
    return;
  end if;

  if v_marker.answer_invalidated_at is not null
    or v_marker.answer_consumed_at is not null
    or v_marker.answer_expires_at is null
    or v_marker.answer_expires_at <= clock_timestamp()
  then
    return query select 'invalid'::text, null::boolean, null::int, null::int;
    return;
  end if;

  if not (
    (v_marker.lever = 'time' and v_marker.time_limit > 0 and v_marker.answer_deadline_at is not null)
    or
    (v_marker.lever = 'none' and v_marker.time_limit is null and v_marker.answer_deadline_at is null)
  ) then
    return query select 'invalid'::text, null::boolean, null::int, null::int;
    return;
  end if;

  -- Serialize the running-net derivation for every answer in this enrollment.
  perform 1
  from course_enrollments ce
  where ce.student_id = p_actor_key and ce.course_id = p_course_id
  for update of ce;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int;
    return;
  end if;

  v_time_taken_ms := least(
    2147483647,
    greatest(0, floor(extract(epoch from (clock_timestamp() - v_marker.created_at)) * 1000))
  )::int;
  v_correct := p_answer_correct
    and (v_marker.answer_deadline_at is null or clock_timestamp() <= v_marker.answer_deadline_at);
  v_points := case when v_correct then p_correct_points else p_wrong_points end;

  select coalesce(sum(e.points_delta), 0)::int + v_points into v_net
  from events e
  where e.event_type = 'question_answered'
    and e.student_id = p_actor_key
    and e.course_id = p_course_id
    and e.game_type = 'choose-word'
    and e.session_id = v_marker.session_id
    and e.round is not distinct from v_marker.round;

  insert into events (
    session_id, student_id, course_id, event_type, game_type, mode, lever,
    round, content_item_id, selected_option, submitted_text,
    adapt_granularity, difficulty_level, time_limit, time_taken_ms,
    is_correct, points_delta, negative_applied, net_after, actor_key,
    answer_nonce
  ) values (
    v_marker.session_id, p_actor_key, p_course_id, 'question_answered',
    'choose-word', p_mode, v_marker.lever, v_marker.round, p_item_id, null,
    p_submitted_text, 'item', p_difficulty_level, v_marker.time_limit,
    v_time_taken_ms, v_correct, v_points, not v_correct, v_net,
    p_actor_key, p_nonce
  ) returning id into v_event_id;

  update events
  set answer_consumed_at = clock_timestamp(), answer_consumed_event_id = v_event_id
  where id = v_marker.id;

  return query select 'inserted'::text, v_correct, v_points, v_net;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--   select column_name, data_type from information_schema.columns
--   where table_name = 'events' and column_name like 'answer_%';
--   select indexdef from pg_indexes
--   where indexname = 'events_word_one_open_marker_uidx';
--   select proname, proargtypes::regtype[] from pg_proc
--   where proname = 'commit_word_answer';


-- Migration 048: Match's visible timer is a scoring deadline, not the
-- 30-minute stale-attempt lifecycle expiry. Existing attempts predate this
-- column and remain valid with deadline_at NULL.
--
-- ADDITIVE ONLY. Run the project's required read-only Neon preflight and
-- branch-isolation check immediately before applying this migration.

alter table board_attempts
  add column if not exists deadline_at timestamptz;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'board_attempts'::regclass
      and conname = 'board_attempts_deadline_after_open_check'
  ) then
    alter table board_attempts
      add constraint board_attempts_deadline_after_open_check
      check (deadline_at is null or deadline_at > opened_at) not valid;
  end if;
end $$;

alter table board_attempts
  validate constraint board_attempts_deadline_after_open_check;

-- The bounded expiry worker checks both the lifecycle expiry and this earlier
-- scoring deadline. Time-off rows retain NULL and use the existing index.
create index if not exists board_attempts_open_deadline_idx
  on board_attempts (deadline_at)
  where state = 'open' and deadline_at is not null;

-- db/043 freezes a served attempt's scoring material and timing facts. The
-- new deadline is part of that immutable server-authored snapshot.
create or replace function reject_board_attempt_snapshot_mutation()
returns trigger
language plpgsql
as $$
begin
  if new.student_id is distinct from old.student_id
    or new.course_id is distinct from old.course_id
    or new.session_id is distinct from old.session_id
    or new.game_type is distinct from old.game_type
    or new.client_round is distinct from old.client_round
    or new.board_ordinal is distinct from old.board_ordinal
    or new.board_id is distinct from old.board_id
    or new.served_item_ids is distinct from old.served_item_ids
    or new.scoring_snapshot is distinct from old.scoring_snapshot
    or new.snapshot_version is distinct from old.snapshot_version
    or new.shuffle_seed is distinct from old.shuffle_seed
    or new.current_token_nonce is distinct from old.current_token_nonce
    or new.anchor_nonce is distinct from old.anchor_nonce
    or new.mode is distinct from old.mode
    or new.lever is distinct from old.lever
    or new.difficulty_level is distinct from old.difficulty_level
    or new.time_limit is distinct from old.time_limit
    or new.opened_at is distinct from old.opened_at
    or new.deadline_at is distinct from old.deadline_at
    or new.expires_at is distinct from old.expires_at
    or new.token_event_id is distinct from old.token_event_id
    or new.serve_event_id is distinct from old.serve_event_id
  then
    raise exception 'board attempt identity, expiry and scoring snapshot are immutable';
  end if;
  return new;
end;
$$;

-- SAFE POST-APPLY VERIFICATION -- READ ONLY
--
-- select column_name, data_type, is_nullable
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'board_attempts'
--   and column_name = 'deadline_at';
--
-- select conname, convalidated, pg_get_constraintdef(oid)
-- from pg_constraint
-- where conrelid = 'board_attempts'::regclass
--   and conname = 'board_attempts_deadline_after_open_check';
--
-- select i.indisvalid, i.indisready, pg_get_indexdef(i.indexrelid)
-- from pg_index i join pg_class c on c.oid = i.indexrelid
-- where c.relname = 'board_attempts_open_deadline_idx';


-- Migration 049: one open Quiz item per enrollment and scored abandonment.
-- Apply after 045. A serve recovery path finalizes an expired or mode-switched
-- open item with p_selected NULL. This must remain a wrong scored event, even
-- if the 24-hour authorization lifetime elapsed; non-null late submissions
-- still return expired. The caller validates the original marker and course.
-- Preflight multiple open rows before applying the unique index.

create unique index if not exists quiz_serve_anchors_one_open_enrollment_uidx
  on quiz_serve_anchors (student_id, course_id)
  where consumed_event_id is null and invalidated_at is null;
create or replace function commit_quiz_answer(
  p_nonce text,
  p_student_id text,
  p_course_id bigint,
  p_selected int,
  p_correct_points int,
  p_wrong_points int
)
returns table (
  outcome text,
  is_correct boolean,
  correct_index int,
  points_delta int,
  net_after int
)
language plpgsql
as $$
declare
  v_anchor quiz_serve_anchors%rowtype;
  v_event_id bigint;
  v_correct boolean;
  v_points int;
  v_net int;
  v_lever text;
  v_time_limit int;
  v_time_taken_ms int;
begin
  select a.*
  into v_anchor
  from quiz_serve_anchors a
  where a.nonce = p_nonce
    and a.student_id = p_student_id
    and a.course_id = p_course_id
  for update;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  if v_anchor.consumed_event_id is not null then
    return query
      select 'replay'::text, e.is_correct, v_anchor.answer_index,
             e.points_delta, e.net_after
      from events e
      where e.id = v_anchor.consumed_event_id
        and e.event_type = 'question_answered'
        and e.student_id = p_student_id
        and e.course_id = p_course_id;
    if not found then
      return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    end if;
    return;
  end if;

  if v_anchor.invalidated_at is not null or (v_anchor.expires_at <= clock_timestamp() and p_selected is not null) then
    return query select 'expired'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  -- Validate the immutable, nonce-pinned release/item relationship without
  -- consulting courses.active_content_release_id. A later publication may
  -- retire this release, but published_at remains and the issued attempt stays
  -- valid. Migration 046 freezes the published content itself.
  if not exists (
    select 1
    from content_releases cr
    join content_items ci
      on ci.id = v_anchor.content_item_id
     and ci.content_release_id = cr.id
    where cr.id = v_anchor.content_release_id
      and cr.course_id = v_anchor.course_id
      and cr.published_at is not null
  ) then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  if p_selected is not null
    and (p_selected < 0 or p_selected >= v_anchor.option_count)
  then
    return query select 'invalid-selection'::text, null::boolean,
                        v_anchor.answer_index, null::int, null::int;
    return;
  end if;

  -- Serialize every quiz commit for this enrollment before deriving the
  -- running net. Different item markers lock different rows, so the anchor
  -- lock alone cannot prevent two SUM+INSERT operations from racing.
  perform 1
  from course_enrollments ce
  where ce.student_id = p_student_id
    and ce.course_id = p_course_id
  for update of ce;

  if not found then
    return query select 'invalid'::text, null::boolean, null::int, null::int, null::int;
    return;
  end if;

  v_lever := v_anchor.lever;
  v_time_limit := v_anchor.time_limit;
  v_time_taken_ms := least(
    2147483647,
    greatest(0, floor(extract(epoch from (clock_timestamp() - v_anchor.served_at)) * 1000))
  )::int;

  v_correct := p_selected is not null
    and p_selected = v_anchor.answer_index
    and (v_anchor.deadline_at is null or clock_timestamp() <= v_anchor.deadline_at);
  v_points := case when v_correct then p_correct_points else p_wrong_points end;
  select coalesce(sum(e.points_delta), 0)::int + v_points
  into v_net
  from events e
  where e.event_type = 'question_answered'
    and e.student_id = p_student_id
    and e.course_id = p_course_id
    and e.game_type = v_anchor.game_type
    and e.session_id = v_anchor.session_id
    and e.round is not distinct from v_anchor.client_round;

  insert into events (
    session_id, student_id, course_id, event_type, game_type, mode, lever,
    round, content_item_id, selected_option, difficulty_level,
    adapt_granularity, time_limit, time_taken_ms, is_correct, points_delta,
    negative_applied, net_after
  ) values (
    v_anchor.session_id, p_student_id, p_course_id, 'question_answered',
    v_anchor.game_type,
    case when v_anchor.game_type = 'quiz-rapid' then 'rapid' else 'normal' end,
    v_lever, v_anchor.client_round, v_anchor.content_item_id, p_selected,
    v_anchor.difficulty_level, 'item', v_time_limit, v_time_taken_ms,
    v_correct, v_points, not v_correct, v_net
  )
  returning id into v_event_id;

  update quiz_serve_anchors
  set consumed_at = now(), consumed_event_id = v_event_id
  where nonce = v_anchor.nonce;

  return query select 'inserted'::text, v_correct, v_anchor.answer_index,
                      v_points, v_net;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--   select conname, pg_get_constraintdef(oid)
--   from pg_constraint where conrelid = 'quiz_serve_anchors'::regclass;
--   select indexname, indexdef from pg_indexes
--   where tablename = 'quiz_serve_anchors' order by indexname;
--   select proname, proargtypes::regtype[] from pg_proc
--   where proname = 'commit_quiz_answer';


-- Migration 050: recover one open Choose Word attempt across release changes.
--
-- Apply after db/047. This is additive. Read-only preflight before applying:
--
--   select student_id, course_id, game_type, count(*)
--   from events
--   where event_type = 'board_token_issued'
--     and game_type = 'choose-word'
--     and lever in ('time', 'none')
--     and answer_consumed_at is null
--     and answer_invalidated_at is null
--   group by student_id, course_id, game_type
--   having count(*) > 1;
--
-- This must return zero rows before the index below is created. Do not
-- invalidate or delete duplicate markers to make the preflight pass: each is
-- an issued attempt and needs an explicit recovery decision.

-- db/047 only limited one open marker per *item*. A refresh after a new
-- release could leave an old item open and insert a new one for another item.
-- The global attempt key is enrollment + game, independent of the item,
-- client session label, round, serve bucket, or current active release.
create unique index if not exists events_word_one_open_attempt_uidx
  on events (student_id, course_id, game_type)
  where event_type = 'board_token_issued'
    and game_type = 'choose-word'
    and lever in ('time', 'none')
    and answer_consumed_at is null
    and answer_invalidated_at is null;

-- A request-time recovery can encounter either an elapsed timed item or an
-- expired 24-hour time-off authorization after the client lost its answer
-- POST. Both must record a wrong answer before another item can issue. This
-- function owns that state transition under the marker lock. The time-off
-- lifetime is only a lifecycle bound; it never becomes a visible countdown
-- and it never permits selective omission.
create or replace function expire_elapsed_word_attempt(
  p_actor_key text,
  p_course_id bigint,
  p_wrong_points int
)
returns table (
  outcome text,
  points_delta int,
  net_after int
)
language plpgsql
as $$
declare
  v_marker events%rowtype;
  v_existing events%rowtype;
  v_event_id bigint;
  v_net int;
  v_time_taken_ms int;
begin
  select s.* into v_marker
  from events s
  where s.event_type = 'board_token_issued'
    and s.game_type = 'choose-word'
    and s.student_id = p_actor_key
    and s.course_id = p_course_id
    and s.lever in ('time', 'none')
    and s.answer_consumed_at is null
    and s.answer_invalidated_at is null
  order by s.id asc
  limit 1
  for update;

  if not found then
    return query select 'invalid'::text, null::int, null::int;
    return;
  end if;

  -- A previous commit can be visible on an old marker only if it pre-dates
  -- db/047's consumed-event link. Preserve that outcome rather than creating
  -- a second event, then close the stale marker as part of this transaction.
  select e.* into v_existing
  from events e
  where e.event_type = 'question_answered'
    and e.answer_nonce = v_marker.question_id
    and e.actor_key = p_actor_key
  order by e.id desc
  limit 1;

  if found then
    update events
    set answer_consumed_at = clock_timestamp(), answer_consumed_event_id = v_existing.id
    where id = v_marker.id and answer_consumed_at is null;
    return query select 'replay'::text, v_existing.points_delta, v_existing.net_after;
    return;
  end if;

  if v_marker.lever = 'time' and (
    v_marker.answer_deadline_at is null
    or v_marker.time_limit is null
    or v_marker.time_limit <= 0
  ) then
    return query select 'invalid'::text, null::int, null::int;
    return;
  end if;

  if v_marker.lever = 'none' and (
    v_marker.answer_deadline_at is not null
    or v_marker.time_limit is not null
    or v_marker.answer_expires_at is null
  ) then
    return query select 'invalid'::text, null::int, null::int;
    return;
  end if;

  if (v_marker.lever = 'time' and v_marker.answer_deadline_at > clock_timestamp())
    or (v_marker.lever = 'none' and v_marker.answer_expires_at > clock_timestamp())
  then
    return query select 'pending'::text, null::int, null::int;
    return;
  end if;

  -- Serialize the running net exactly as commit_word_answer does. The marker
  -- lock protects the attempt; this enrollment lock protects SUM + INSERT
  -- across different Word items.
  perform 1
  from course_enrollments ce
  where ce.student_id = p_actor_key and ce.course_id = p_course_id
  for update of ce;

  if not found then
    return query select 'invalid'::text, null::int, null::int;
    return;
  end if;

  v_time_taken_ms := least(
    2147483647,
    greatest(0, floor(extract(epoch from (clock_timestamp() - v_marker.created_at)) * 1000))
  )::int;

  select coalesce(sum(e.points_delta), 0)::int + p_wrong_points into v_net
  from events e
  where e.event_type = 'question_answered'
    and e.student_id = p_actor_key
    and e.course_id = p_course_id
    and e.game_type = 'choose-word'
    and e.session_id = v_marker.session_id
    and e.round is not distinct from v_marker.round;

  insert into events (
    session_id, student_id, course_id, event_type, game_type, mode, lever,
    round, content_item_id, selected_option, submitted_text,
    adapt_granularity, difficulty_level, time_limit, time_taken_ms,
    is_correct, points_delta, negative_applied, net_after, actor_key,
    answer_nonce
  ) values (
    v_marker.session_id, p_actor_key, p_course_id, 'question_answered',
    'choose-word', null, v_marker.lever, v_marker.round,
    v_marker.content_item_id, null, null, 'item', null, v_marker.time_limit,
    v_time_taken_ms, false, p_wrong_points, true, v_net, p_actor_key,
    v_marker.question_id
  ) returning id into v_event_id;

  update events
  set answer_consumed_at = clock_timestamp(), answer_consumed_event_id = v_event_id
  where id = v_marker.id;

  return query select 'expired'::text, p_wrong_points, v_net;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--   select indexname, indexdef from pg_indexes
--   where indexname = 'events_word_one_open_attempt_uidx';
--   select proname, proargtypes::regtype[] from pg_proc
--   where proname = 'expire_elapsed_word_attempt';

-- Migration 059: instructor-reviewed report snapshots and reversible release
-- archiving. Releases and artifacts remain retained; the existing
-- content_releases_no_delete trigger stays authoritative.

alter table content_releases add column if not exists deleted_at timestamptz;

create table if not exists instructor_diagnostic_reports (
  id             text primary key,
  course_id      bigint not null references courses(id),
  report_type    text not null check (report_type in ('student', 'cohort', 'section')),
  target_id      text,
  metrics_json   jsonb not null,
  narrative_json jsonb not null,
  html_content   text not null,
  generated_at   timestamptz not null default now(),
  generated_by   text not null references instructors(id)
);

create index if not exists idx_instructor_reports_lookup
  on instructor_diagnostic_reports (course_id, report_type, target_id);

-- All active-pointer changes, including publication, must restore first.
-- UPDATE holds the course row before this trigger locks the target release,
-- matching archive, publication and reactivation's course-then-release order.
create or replace function reject_archived_active_content_release()
returns trigger
language plpgsql
as $$
declare
  v_archived_at timestamptz;
begin
  if new.active_content_release_id is not null then
    select deleted_at into v_archived_at
    from content_releases
    where id = new.active_content_release_id and course_id = new.id
    for update;
    if v_archived_at is not null then
      raise exception 'cannot activate an archived release; restore it first';
    end if;
  end if;
  return new;
end;
$$;

create or replace trigger courses_reject_archived_active_release
before update of active_content_release_id on courses
for each row
when (new.active_content_release_id is not null
  and old.active_content_release_id is distinct from new.active_content_release_id)
execute function reject_archived_active_content_release();


create or replace function reactivate_content_release(
  p_course_id bigint,
  p_release_id text
)
returns text
language plpgsql
as $$
declare
  v_previous_release_id text;
  v_release_status      text;
  v_published_at        timestamptz;
  v_game_count          int;
  v_terminal_count      int;
  v_quiz_normal_status  text;
  v_quiz_rapid_status   text;
  v_timer_ready_count   int;
begin
  select active_content_release_id
  into v_previous_release_id
  from courses
  where id = p_course_id
  for update;

  if not found then
    raise exception 'course % does not exist', p_course_id;
  end if;

  if v_previous_release_id = p_release_id then
    raise exception 'content release % is already the active release', p_release_id;
  end if;

  select status, published_at
  into v_release_status, v_published_at
  from content_releases
  where id = p_release_id and course_id = p_course_id
  for update;

  if not found then
    raise exception 'content release % does not belong to course %', p_release_id, p_course_id;
  end if;

  if v_published_at is null then
    raise exception 'content release % was never published; cannot reactivate', p_release_id;
  end if;

  select
    count(*)::int,
    count(*) filter (where status in ('ready', 'blocked'))::int,
    max(status) filter (where game_type = 'quiz-normal'),
    max(status) filter (where game_type = 'quiz-rapid'),
    count(*) filter (
      where status = 'ready'
        and game_type in ('quiz-normal', 'match', 'choose-word', 'crossword')
    )::int
  into
    v_game_count,
    v_terminal_count,
    v_quiz_normal_status,
    v_quiz_rapid_status,
    v_timer_ready_count
  from content_release_game_status
  where release_id = p_release_id;

  if v_game_count <> 6 or v_terminal_count <> 6 then
    raise exception 'reactivated release requires exactly six ready/blocked game statuses';
  end if;

  if v_quiz_normal_status is null
    or v_quiz_rapid_status is null
    or v_quiz_normal_status is distinct from v_quiz_rapid_status
  then
    raise exception 'reactivated release requires paired quiz-normal and quiz-rapid statuses';
  end if;

  if v_timer_ready_count < 1 then
    raise exception 'reactivated release requires at least one timer-sensitive game ready';
  end if;

  update content_releases
  set status = 'ready',
      retired_at = null,
      deleted_at = null
  where id = p_release_id and course_id = p_course_id;

  update courses
  set active_content_release_id = p_release_id
  where id = p_course_id;

  if v_previous_release_id is not null and v_previous_release_id <> p_release_id then
    update content_releases
    set status = 'retired',
        retired_at = coalesce(retired_at, now())
    where id = v_previous_release_id and course_id = p_course_id;
  end if;

  return p_release_id;
end;
$$;

-- The historical function name is retained for compatibility. This only
-- changes the reversible archive marker; it never deletes release content.
create or replace function soft_delete_content_release(
  p_course_id bigint,
  p_release_id text,
  p_restore boolean default false
)
returns boolean
language plpgsql
as $$
declare
  v_active_id      text;
  v_release_status text;
begin
  select active_content_release_id
  into v_active_id
  from courses
  where id = p_course_id
  for update;

  if not found then
    raise exception 'course % does not exist', p_course_id;
  end if;

  select status
  into v_release_status
  from content_releases
  where id = p_release_id and course_id = p_course_id
  for update;

  if not found then
    raise exception 'content release % does not belong to course %', p_release_id, p_course_id;
  end if;

  if p_restore then
    update content_releases
    set deleted_at = null
    where id = p_release_id and course_id = p_course_id;
    return true;
  end if;

  if v_active_id = p_release_id then
    raise exception 'cannot archive the currently active release';
  end if;

  if v_release_status not in ('review', 'ready', 'failed', 'retired')
    or exists (
      select 1
      from content_generation_runs r
      where r.release_id = p_release_id
        and r.course_id = p_course_id
        and r.status in ('queued', 'running')
    )
    or exists (
      select 1
      from course_generation_leases l
      join content_generation_runs r
        on r.id = l.generation_run_id
       and r.course_id = l.course_id
       and r.lease_token = l.lease_token
      where r.release_id = p_release_id
        and r.course_id = p_course_id
        and l.released_at is null
        and l.expires_at >= now()
    )
  then
    raise exception 'release % is still being prepared and cannot be archived', p_release_id;
  end if;

  update content_releases
  set deleted_at = coalesce(deleted_at, clock_timestamp())
  where id = p_release_id and course_id = p_course_id;

  return true;
end;
$$;


-- Migration 054: publish one immutable release with a six-game ready/blocked
-- manifest, while permitting unavailable games to remain blocked.
--
-- ADDITIVE FORWARD CHANGE ONLY. This replaces publication/active-pointer
-- functions and adds a freeze trigger; it does not rewrite content, status or
-- event rows. Do not apply without the repository isolation check and a fresh
-- read-only preflight on the intended Neon branch.
--
-- READ-ONLY PREFLIGHT:
--
--   select current_setting('neon.branch_id', true) as branch_id,
--          current_setting('server_version') as server_version;
--   select cr.id, cr.course_id, cr.status, cr.published_at,
--          count(gs.release_id)::int as game_rows,
--          count(gs.release_id) filter (where gs.status in ('ready', 'blocked'))::int
--            as terminal_game_rows
--   from content_releases cr
--   left join content_release_game_status gs on gs.release_id = cr.id
--   group by cr.id, cr.course_id, cr.status, cr.published_at
--   order by cr.course_id, cr.created_at;
--   select c.id, c.active_content_release_id, cr.status, cr.published_at
--   from courses c
--   left join content_releases cr on cr.id = c.active_content_release_id
--   order by c.id;
--
-- Existing active pointers are not rewritten. Stop if any active release does
-- not already have exactly six terminal rows. Historical/legacy releases can
-- lack that manifest; inferring and backfilling it is outside this migration.

create or replace function reject_published_release_game_status_mutation()
returns trigger
language plpgsql
as $$
declare
  v_published_at timestamptz;
begin
  if tg_op in ('UPDATE', 'DELETE') then
    select cr.published_at
    into v_published_at
    from content_releases cr
    where cr.id = old.release_id
    for share;

    if v_published_at is not null then
      raise exception 'Published release % game status is immutable', old.release_id
        using errcode = 'check_violation';
    end if;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    v_published_at := null;
    select cr.published_at
    into v_published_at
    from content_releases cr
    where cr.id = new.release_id
    for share;

    if v_published_at is not null then
      raise exception 'Published release % game status is immutable', new.release_id
        using errcode = 'check_violation';
    end if;
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

do $$
begin
  if not exists (
    select 1
    from pg_trigger
    where tgname = 'content_release_game_status_published_freeze'
      and tgrelid = 'content_release_game_status'::regclass
      and not tgisinternal
  ) then
    create trigger content_release_game_status_published_freeze
    before insert or update or delete on content_release_game_status
    for each row execute function reject_published_release_game_status_mutation();
  end if;
end $$;

create or replace function validate_active_content_release()
returns trigger
language plpgsql
as $$
declare
  v_game_count          int;
  v_terminal_count      int;
  v_quiz_normal_status  text;
  v_quiz_rapid_status   text;
  v_timer_ready_count   int;
begin
  if new.active_content_release_id is null
    or new.active_content_release_id is not distinct from old.active_content_release_id
  then
    return new;
  end if;

  if not exists (
    select 1
    from content_releases cr
    where cr.id = new.active_content_release_id
      and cr.course_id = new.id
      and cr.status = 'ready'
      and cr.published_at is not null
  ) then
    raise exception 'active content release must be published, ready and belong to its course';
  end if;

  select
    count(*)::int,
    count(*) filter (where status in ('ready', 'blocked'))::int,
    max(status) filter (where game_type = 'quiz-normal'),
    max(status) filter (where game_type = 'quiz-rapid'),
    count(*) filter (
      where status = 'ready'
        and game_type in ('quiz-normal', 'match', 'choose-word', 'crossword')
    )::int
  into
    v_game_count,
    v_terminal_count,
    v_quiz_normal_status,
    v_quiz_rapid_status,
    v_timer_ready_count
  from content_release_game_status
  where release_id = new.active_content_release_id;

  if v_game_count <> 6 or v_terminal_count <> 6 then
    raise exception 'active content release requires exactly six ready/blocked game statuses';
  end if;

  if v_quiz_normal_status is null
    or v_quiz_rapid_status is null
    or v_quiz_normal_status is distinct from v_quiz_rapid_status
  then
    raise exception 'active content release requires paired quiz-normal and quiz-rapid statuses';
  end if;

  if v_timer_ready_count < 1 then
    raise exception 'active content release requires at least one timer-sensitive game ready';
  end if;

  return new;
end;
$$;

create or replace function publish_content_release(
  p_course_id bigint,
  p_release_id text
)
returns text
language plpgsql
as $$
declare
  v_previous_release_id       text;
  v_release_status            text;
  v_release_published_at      timestamptz;
  v_selected_source_ids       text[];
  v_source_cap                int;
  v_mcq_generated             int;
  v_mcq_reviewed              int;
  v_mcq_playable              int;
  v_match_generated           int;
  v_match_reviewed            int;
  v_match_playable            int;
  v_word_generated            int;
  v_word_reviewed             int;
  v_word_playable             int;
  v_connections_total         int;
  v_connections_ready         int;
  v_crossword_total           int;
  v_crossword_ready           int;
  v_quiz_status               text;
  v_match_status              text;
  v_word_status               text;
  v_connections_status        text;
  v_crossword_status          text;
begin
  select c.active_content_release_id
  into v_previous_release_id
  from courses c
  where c.id = p_course_id
  for update;

  if not found then
    raise exception 'course % does not exist', p_course_id;
  end if;

  select r.status, r.published_at, r.selected_source_ids
  into v_release_status, v_release_published_at, v_selected_source_ids
  from content_releases r
  where r.id = p_release_id
    and r.course_id = p_course_id
  for update;

  if not found then
    raise exception 'content release % does not belong to course %',
      p_release_id, p_course_id;
  end if;

  if v_release_published_at is not null then
    raise exception 'content release % is already published and immutable', p_release_id;
  end if;

  if v_release_status <> 'review' then
    raise exception 'content release % is not awaiting review publication', p_release_id;
  end if;

  -- Keep the existing selected-source minimum even when Crossword will be
  -- recorded as blocked. The release manifest remains a multi-source course
  -- release, and any ready Crossword board must also obey the source caps.
  if cardinality(v_selected_source_ids) < 2 then
    raise exception 'content release publication requires at least two selected sources';
  end if;

  -- Hold every authoring table stable until readiness, the six-row manifest,
  -- publication timestamp, pointer swap and prior-release retirement commit.
  lock table content_items,
    connection_groups,
    connection_group_members,
    connection_boards,
    connection_board_groups,
    crossword_boards,
    crossword_entries
  in share mode;

  v_source_cap := case cardinality(v_selected_source_ids)
    when 2 then 10
    when 3 then 7
    else 6
  end;

  -- A quiz is ready only when its entire reviewed, non-retired pool can both
  -- render and mint the server-owned scoring anchor. Requiring equality keeps
  -- an invalid reviewed MCQ from entering the GET pool and failing only when
  -- the student attempts to start it.
  select
    count(*) filter (where ci.kind = 'mcq')::int,
    count(*) filter (
      where ci.kind = 'mcq'
        and s.course_id = p_course_id
        and ci.reviewed_at is not null
        and ci.retired_at is null
    )::int,
    count(*) filter (
      where ci.kind = 'mcq'
        and s.course_id = p_course_id
        and ci.reviewed_at is not null
        and ci.retired_at is null
        and btrim(ci.id) <> ''
        and ci.stem is not null
        and btrim(ci.stem) <> ''
        and case when jsonb_typeof(ci.options) = 'array' then
          jsonb_array_length(ci.options) >= 2
          and ci.answer >= 0
          and ci.answer < jsonb_array_length(ci.options)
          and (
            select count(*) = jsonb_array_length(ci.options)
              and count(*) filter (
                where jsonb_typeof(option_value.value) = 'string'
                  and btrim(option_value.value #>> '{}') <> ''
              ) = jsonb_array_length(ci.options)
              and count(distinct option_value.value #>> '{}')
                = jsonb_array_length(ci.options)
            from jsonb_array_elements(
              case when jsonb_typeof(ci.options) = 'array'
                then ci.options else '[]'::jsonb end
            ) as option_value(value)
          )
        else false end
    )::int
  into v_mcq_generated, v_mcq_reviewed, v_mcq_playable
  from content_items ci
  join sources s on s.id = ci.source_id
  where ci.content_release_id = p_release_id;

  select
    count(*) filter (
      where ci.kind = 'term_definition'
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
    )::int,
    count(*) filter (
      where ci.kind = 'term_definition'
        and s.course_id = p_course_id
        and ci.recipe is distinct from 'connections-tile-v1'
        and ci.term is not null and btrim(ci.term) <> ''
        and ci.clue is not null and btrim(ci.clue) <> ''
        and ci.reviewed_at is not null
        and ci.retired_at is null
    )::int
  into v_match_generated, v_match_reviewed
  from content_items ci
  join sources s on s.id = ci.source_id
  where ci.content_release_id = p_release_id;

  -- Choose Word serves the term plus exactly the first three distractors.
  -- A malformed JSON value must be filtered without calling a JSON array
  -- function on it, and bad later distractors do not affect the served slice.
  with word_rows as (
    select
      ci.reviewed_at,
      ci.retired_at,
      case when jsonb_typeof(ci.distractors) = 'array' then
        jsonb_array_length(ci.distractors) >= 3
        and (
          select count(*) = 3
            and count(*) filter (
              where jsonb_typeof(d.value) = 'string'
                and btrim(d.value #>> '{}') <> ''
            ) = 3
            and count(distinct d.value #>> '{}') = 3
            and count(*) filter (where (d.value #>> '{}') = ci.term) = 0
          from jsonb_array_elements(
            case when jsonb_typeof(ci.distractors) = 'array'
              then ci.distractors else '[]'::jsonb end
          )
            with ordinality as d(value, ordinal)
          where d.ordinal <= 3
        )
      else false end as options_valid
    from content_items ci
    join sources s on s.id = ci.source_id
    where ci.content_release_id = p_release_id
      and ci.kind = 'term_definition'
      and s.course_id = p_course_id
      and ci.recipe is distinct from 'connections-tile-v1'
      and ci.term is not null and btrim(ci.term) <> ''
      and ci.clue is not null and btrim(ci.clue) <> ''
  )
  select
    count(*) filter (where options_valid)::int,
    count(*) filter (
      where reviewed_at is not null and retired_at is null
    )::int,
    count(*) filter (
      where reviewed_at is not null and retired_at is null and options_valid
    )::int
  into v_word_generated, v_word_reviewed, v_word_playable
  from word_rows;

  -- Match selects exactly six rows from one content_items.subject. Total rows
  -- across multiple subjects do not make any single board playable.
  select coalesce(max(subject_pool.item_count), 0)::int
  into v_match_playable
  from (
    select ci.subject, count(*)::int as item_count
    from content_items ci
    join sources s on s.id = ci.source_id
    where ci.content_release_id = p_release_id
      and ci.kind = 'term_definition'
      and s.course_id = p_course_id
      and ci.recipe is distinct from 'connections-tile-v1'
      and ci.term is not null and btrim(ci.term) <> ''
      and ci.clue is not null and btrim(ci.clue) <> ''
      and ci.reviewed_at is not null
      and ci.retired_at is null
    group by ci.subject
  ) subject_pool;

  select
    count(*)::int,
    count(*) filter (
      where
        (select count(*) from connection_board_groups bg where bg.board_id = b.id) = 4
        and not exists (
          select 1
          from connection_board_groups bg
          left join connection_group_members gm on gm.group_id = bg.group_id
          where bg.board_id = b.id
          group by bg.group_id
          having count(gm.content_item_id) <> 4
        )
        and (
          select count(distinct gm.content_item_id)
          from connection_board_groups bg
          join connection_groups cg on cg.id = bg.group_id
          join connection_group_members gm on gm.group_id = bg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where bg.board_id = b.id
            and cg.content_release_id = p_release_id
            and cg.retired_at is null
            and btrim(cg.label) <> ''
            and ci.content_release_id = p_release_id
            and ci.kind = 'term_definition'
            and ci.term is not null
            and btrim(ci.term) <> ''
            and ci.reviewed_at is not null
            and ci.retired_at is null
        ) = 16
        and not exists (
          select 1
          from connection_board_groups bg
          join connection_groups cg on cg.id = bg.group_id
          join connection_group_members gm on gm.group_id = bg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where bg.board_id = b.id
            and (
              cg.content_release_id is distinct from p_release_id
              or cg.retired_at is not null
              or cg.label is null
              or btrim(cg.label) = ''
              or ci.content_release_id is distinct from p_release_id
              or ci.kind <> 'term_definition'
              or ci.term is null
              or btrim(ci.term) = ''
              or ci.reviewed_at is null
              or ci.retired_at is not null
            )
        )
    )::int
  into v_connections_total, v_connections_ready
  from connection_boards b
  where b.content_release_id = p_release_id
    and b.course_id = p_course_id
    and b.retired_at is null;

  -- crossword_entries.ordinal is the 0-based authoring key. The serving route
  -- emits computeClueNumbers()'s derived 1-based clue number, so readiness must
  -- validate stored ordinal uniqueness without imposing a positive lower bound.
  select
    count(*)::int,
    count(*) filter (
      where
        (
          select count(*)
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and ci.content_release_id = p_release_id
            and btrim(ce.clue) <> ''
            and btrim(ce.fragment) <> ''
            and ci.kind = 'term_definition'
            and ci.reviewed_at is not null
            and ci.retired_at is null
            and b.width > 0
            and b.height > 0
            and ce.x >= 0
            and ce.y >= 0
            and ce.direction in ('H', 'V')
            and (
              (ce.direction = 'H'
                and ce.y < b.height
                and ce.x + char_length(ce.fragment) <= b.width)
              or (ce.direction = 'V'
                and ce.x < b.width
                and ce.y + char_length(ce.fragment) <= b.height)
            )
        ) >= 6
        and (
          select count(*) = count(distinct ce.content_item_id)
            and count(*) = count(distinct ce.ordinal)
          from crossword_entries ce
          where ce.board_id = b.id
        )
        and (
          select count(distinct ci.source_id)
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and ci.content_release_id = p_release_id
            and ci.reviewed_at is not null
            and ci.retired_at is null
        ) >= 2
        and not exists (
          select 1
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and (
              ci.content_release_id is distinct from p_release_id
              or ci.kind <> 'term_definition'
              or btrim(ce.clue) = ''
              or btrim(ce.fragment) = ''
              or ci.reviewed_at is null
              or ci.retired_at is not null
              or b.width <= 0
              or b.height <= 0
              or ce.x < 0
              or ce.y < 0
              or ce.direction not in ('H', 'V')
              or (ce.direction = 'H' and (
                ce.y >= b.height
                or ce.x + char_length(ce.fragment) > b.width
              ))
              or (ce.direction = 'V' and (
                ce.x >= b.width
                or ce.y + char_length(ce.fragment) > b.height
              ))
            )
        )
        and not exists (
          select 1
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
          group by ci.source_id
          having count(*) > v_source_cap
        )
    )::int
  into v_crossword_total, v_crossword_ready
  from crossword_boards b
  where b.content_release_id = p_release_id
    and b.course_id = p_course_id
    and b.retired_at is null;

  v_quiz_status := case
    when v_mcq_playable >= 1 and v_mcq_playable = v_mcq_reviewed then 'ready'
    else 'blocked'
  end;
  v_match_status := case when v_match_playable >= 6 then 'ready' else 'blocked' end;
  v_word_status := case when v_word_playable >= 1 then 'ready' else 'blocked' end;
  v_connections_status := case when v_connections_ready >= 1 then 'ready' else 'blocked' end;
  v_crossword_status := case when v_crossword_ready >= 1 then 'ready' else 'blocked' end;

  if v_quiz_status <> 'ready'
    and v_match_status <> 'ready'
    and v_word_status <> 'ready'
    and v_crossword_status <> 'ready'
  then
    raise exception 'content release % has no ready timer-sensitive game', p_release_id;
  end if;

  -- Write the complete immutable manifest while published_at is still NULL.
  -- The freeze trigger permits these rows and rejects every later mutation.
  insert into content_release_game_status (
    release_id,
    game_type,
    status,
    generated_count,
    reviewed_count,
    playable_count,
    report,
    updated_at
  ) values
    (p_release_id, 'quiz-normal', v_quiz_status, v_mcq_generated, v_mcq_reviewed, v_mcq_playable,
      jsonb_build_object('status', v_quiz_status, 'eligibleReviewedCount', v_mcq_playable), now()),
    (p_release_id, 'quiz-rapid', v_quiz_status, v_mcq_generated, v_mcq_reviewed, v_mcq_playable,
      jsonb_build_object('status', v_quiz_status, 'eligibleReviewedCount', v_mcq_playable), now()),
    (p_release_id, 'match', v_match_status, v_match_generated, v_match_reviewed, v_match_playable,
      jsonb_build_object('status', v_match_status, 'largestSubjectPool', v_match_playable, 'boardSize', 6), now()),
    (p_release_id, 'choose-word', v_word_status, v_word_generated, v_word_reviewed, v_word_playable,
      jsonb_build_object('status', v_word_status), now()),
    (p_release_id, 'connections', v_connections_status, v_connections_total, v_connections_ready, v_connections_ready,
      jsonb_build_object('status', v_connections_status), now()),
    (p_release_id, 'crossword', v_crossword_status, v_crossword_total, v_crossword_ready, v_crossword_ready,
      jsonb_build_object('status', v_crossword_status, 'selectedSourceCount', cardinality(v_selected_source_ids), 'perSourceCap', v_source_cap), now())
  on conflict (release_id, game_type) do update
  set status = excluded.status,
      generated_count = excluded.generated_count,
      reviewed_count = excluded.reviewed_count,
      playable_count = excluded.playable_count,
      report = excluded.report,
      updated_at = excluded.updated_at;

  update content_releases
  set status = 'ready',
      generation_finished_at = coalesce(generation_finished_at, now()),
      ready_at = coalesce(ready_at, now()),
      published_at = now(),
      failed_at = null,
      failure_reason = null
  where id = p_release_id
    and course_id = p_course_id;

  update courses
  set active_content_release_id = p_release_id
  where id = p_course_id;

  if v_previous_release_id is not null
    and v_previous_release_id <> p_release_id
  then
    update content_releases
    set status = 'retired',
        retired_at = coalesce(retired_at, now())
    where id = v_previous_release_id
      and course_id = p_course_id;
  end if;

  return p_release_id;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--
--   select pg_get_functiondef('public.validate_active_content_release()'::regprocedure);
--   select pg_get_functiondef('public.publish_content_release(bigint,text)'::regprocedure);
--   select pg_get_triggerdef(t.oid)
--   from pg_trigger t
--   where t.tgname = 'content_release_game_status_published_freeze'
--     and not t.tgisinternal;
--
-- REQUIRED ROLLBACK-ONLY CAPABILITY/REJECTION EVIDENCE ON AN ISOLATED BRANCH:
-- run fixture-backed probes inside BEGIN/ROLLBACK that prove (1) a release with
-- one ready timer-sensitive game and five terminal rows publishes atomically,
-- (2) blocked Connections is accepted, (3) split quiz statuses, transitional
-- statuses, fewer/more than six rows and no ready timer game are rejected by
-- the pointer guard, (4) six Match terms split across subjects stay blocked
-- while six in one subject become ready, (5) MCQs with scalar options, blank
-- or duplicate option strings, or out-of-range answers are rejected without
-- a JSON exception and one exact renderable/scorable MCQ is a capability
-- control, (6) Choose Word rows with scalar distractors or blank, duplicate,
-- or term-duplicating first-three distractors are excluded without a JSON
-- exception while one valid term-plus-three row remains playable, (7) a mixed
-- valid/invalid Connections fixture counts only the valid board and invalid-
-- only fixtures with wrong group/member cardinality or blank labels block,
-- (8) a mixed valid/invalid Crossword fixture counts only the valid board and
-- invalid-only fixtures with bad dimensions, bounds, direction, fragment
-- length, source minimum or source cap block, (9) every status
-- INSERT/UPDATE/DELETE after published_at fails, and (10) each probe leaves all
-- public row counts and pointers unchanged.
