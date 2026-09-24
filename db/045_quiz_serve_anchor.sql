-- Migration 045: server-owned, single-use quiz serve anchors.
--
-- Requires db/044 (content releases). ADDITIVE ONLY. Do not apply without the
-- repository isolation check and a fresh read-only preflight. This migration
-- is intentionally not applied by adding it to the repository.
--
-- READ-ONLY PREFLIGHT:
--   select to_regclass('public.content_releases'); -- must be non-NULL
--   select count(*) from events;
--   select column_name from information_schema.columns
--   where table_name = 'quiz_serve_anchors'; -- expect no rows before apply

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

-- The five-minute bucket bounds honest repeat scoring after consumption. The
-- marker itself lives for 24 hours so an untimed student can leave a question
-- open. This second index is what prevents one live nonce being banked in each
-- successive bucket during that longer lifetime.
create unique index if not exists quiz_serve_anchors_one_open_uidx
  on quiz_serve_anchors (student_id, course_id, content_item_id)
  where consumed_event_id is null and invalidated_at is null;

create index if not exists quiz_serve_anchors_event_idx
  on quiz_serve_anchors (consumed_event_id)
  where consumed_event_id is not null;

-- One function call is one PostgreSQL transaction even through the Neon HTTP
-- driver. The row lock serializes concurrent redemption; the event insert and
-- consumed_event_id link either both commit or both roll back. Active release
-- is deliberately not consulted here: the anchor snapshots the item/release
-- that was valid when served, so publication cannot invalidate work in hand.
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

  if v_anchor.invalidated_at is not null or v_anchor.expires_at <= clock_timestamp() then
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
