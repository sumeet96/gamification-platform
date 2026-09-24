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
  v_tight_count   int;
  v_off_count     int;
  v_initial_arm   text;
  v_assigned_arm  text;
begin
  if p_tie_bit is null or p_tie_bit not in (0, 1) then
    raise exception 'tie bit must be 0 or 1';
  end if;

  select r.section
  into v_section
  from course_roster r
  where r.course_id = p_course_id
    and r.roll_number = p_roll_number;

  if not found then
    raise exception 'roster row not found for course % and roll number %',
      p_course_id, p_roll_number;
  end if;

  -- Legacy/test roster rows may have section NULL. They form one explicit
  -- NULL stratum (IS NOT DISTINCT FROM below) rather than disappearing from
  -- the counts. Pilot readiness must establish that every real roster row has
  -- a section before signup; the schema stays nullable to preserve history.
  perform pg_advisory_xact_lock(
    hashtextextended(
      'timer-arm:' || p_course_id::text || ':'
        || case when v_section is null then 'null' else 'value:' || v_section end,
      0
    )
  );

  select
    count(*) filter (where ce.experimental_arm = 'time-tight')::int,
    count(*) filter (where ce.experimental_arm = 'time-off')::int
  into v_tight_count, v_off_count
  from course_enrollments ce
  join course_roster r
    on r.course_id = ce.course_id
   and r.claimed_by = ce.student_id
  where ce.course_id = p_course_id
    and r.section is not distinct from v_section;

  v_initial_arm := case
    when v_tight_count < v_off_count then 'time-tight'
    when v_off_count < v_tight_count then 'time-off'
    when p_tie_bit = 0 then 'time-tight'
    else 'time-off'
  end;

  insert into course_section_timer_balance (
    course_id,
    section,
    time_tight_count,
    time_off_count,
    last_assigned_arm
  ) values (
    p_course_id,
    v_section,
    v_tight_count + case when v_initial_arm = 'time-tight' then 1 else 0 end,
    v_off_count + case when v_initial_arm = 'time-off' then 1 else 0 end,
    v_initial_arm
  )
  on conflict on constraint course_section_timer_balance_key do update
  set time_tight_count = greatest(
        course_section_timer_balance.time_tight_count,
        v_tight_count
      ) + case
        when greatest(course_section_timer_balance.time_tight_count, v_tight_count)
           < greatest(course_section_timer_balance.time_off_count, v_off_count)
          or (
            greatest(course_section_timer_balance.time_tight_count, v_tight_count)
              = greatest(course_section_timer_balance.time_off_count, v_off_count)
            and p_tie_bit = 0
          )
        then 1 else 0 end,
      time_off_count = greatest(
        course_section_timer_balance.time_off_count,
        v_off_count
      ) + case
        when greatest(course_section_timer_balance.time_off_count, v_off_count)
           < greatest(course_section_timer_balance.time_tight_count, v_tight_count)
          or (
            greatest(course_section_timer_balance.time_tight_count, v_tight_count)
              = greatest(course_section_timer_balance.time_off_count, v_off_count)
            and p_tie_bit = 1
          )
        then 1 else 0 end,
      last_assigned_arm = case
        when greatest(course_section_timer_balance.time_tight_count, v_tight_count)
           < greatest(course_section_timer_balance.time_off_count, v_off_count)
          or (
            greatest(course_section_timer_balance.time_tight_count, v_tight_count)
              = greatest(course_section_timer_balance.time_off_count, v_off_count)
            and p_tie_bit = 0
          )
        then 'time-tight' else 'time-off' end,
      updated_at = now()
  returning last_assigned_arm into v_assigned_arm;

  return v_assigned_arm;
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
  if tg_table_name = 'connection_group_members' and not exists (
    select 1
    from connection_groups cg
    join content_items ci on ci.id = new.content_item_id
    where cg.id = new.group_id
      and cg.content_release_id is not distinct from ci.content_release_id
  ) then
    raise exception 'connection group member must come from the group content release';
  elsif tg_table_name = 'connection_board_groups' and not exists (
    select 1
    from connection_boards cb
    join connection_groups cg on cg.id = new.group_id
    where cb.id = new.board_id
      and cb.content_release_id is not distinct from cg.content_release_id
  ) then
    raise exception 'connection board group must come from the board content release';
  elsif tg_table_name = 'crossword_entries' and not exists (
    select 1
    from crossword_boards cb
    join content_items ci on ci.id = new.content_item_id
    where cb.id = new.board_id
      and cb.content_release_id is not distinct from ci.content_release_id
  ) then
    raise exception 'crossword entry must come from the board content release';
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
  constraint leaderboard_snapshots_natural_key
    unique (course_id, experimental_arm, boundary_at, scoring_version)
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
  constraint leaderboard_exposures_enrollment_fkey
    foreign key (student_id, course_id, experimental_arm)
    references course_enrollments (student_id, course_id, experimental_arm),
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
