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
