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
