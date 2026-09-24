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
