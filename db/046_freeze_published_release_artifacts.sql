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
