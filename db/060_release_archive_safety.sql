-- Migration 060: serialize reversible release archiving and keep active work visible.
--
-- Read-only preflight on 15 Oct 2026 found migration 059 already installed,
-- including soft_delete_content_release and the enabled content-releases
-- no-delete trigger. This forward repair replaces the archive function and
-- adds an active-pointer guard so publication also refuses archived releases.
-- The legacy purge function is not called by the application and remains
-- unable to delete content_releases while the retention trigger is enabled.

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
  -- reactivate_content_release uses the same course-then-release order. The
  -- course lock makes the active-pointer check authoritative until commit.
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
