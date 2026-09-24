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
