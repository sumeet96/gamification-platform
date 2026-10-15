-- Migration 059: Instructor Performance Reports and Release Archive Management
--
-- ADDITIVE FORWARD CHANGE ONLY:
-- 1. Adds `deleted_at` as the legacy storage marker for reversible release archiving.
-- 2. Adds `instructor_diagnostic_reports` for instructor-reviewed report snapshots.
-- 3. Adds `reactivate_content_release` function to atomically swap the active release to an older published release.
-- 4. Adds `soft_delete_content_release` to archive/restore an inactive terminal release.
--
-- Releases and their artifacts remain retained. The existing no-delete trigger is
-- deliberately preserved, and this migration defines no permanent-purge path.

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


-- Atomic reactivation of a previously published release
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

  -- 1. Un-retire the target release
  update content_releases
  set status = 'ready',
      retired_at = null,
      deleted_at = null
  where id = p_release_id and course_id = p_course_id;

  -- 2. Swap the active pointer
  update courses
  set active_content_release_id = p_release_id
  where id = p_course_id;

  -- 3. Retire previous active release if any
  if v_previous_release_id is not null and v_previous_release_id <> p_release_id then
    update content_releases
    set status = 'retired',
        retired_at = coalesce(retired_at, now())
    where id = v_previous_release_id and course_id = p_course_id;
  end if;

  return p_release_id;
end;
$$;

-- Archive / restore. The historical function name is retained for compatibility,
-- but this is a reversible visibility marker and never deletes release content.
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
  -- Match reactivation's lock order. Serializing on the course row makes the
  -- active-pointer check authoritative through the archive update.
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

  -- Candidate/generating are non-terminal release states. The run and lease
  -- checks are also required because worker state changes do not use deleted_at.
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
