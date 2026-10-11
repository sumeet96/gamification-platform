-- db/058_section_treatment_history.sql
-- Finding F8: Immutable transition ledger for section treatment changes.
-- Records every section timer-arm switch (time-tight / time-off), capturing
-- course_id, section, timer_arm, instructor_id, optional session/lecture label,
-- active_content_release_id, and immutable timestamp.
-- This supports within-subject crossover schedules across sessions without
-- overwriting historical condition assignments.

create table if not exists course_section_treatment_history (
  id                           bigserial    primary key,
  course_id                    bigint       not null references courses(id),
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

-- Strictly append-only: reject updates and deletes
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

-- Backfill initial history rows from course_section_settings if not already present
insert into course_section_treatment_history (course_id, section, timer_arm, effective_from)
select css.course_id, css.section, css.timer_arm, css.updated_at
from course_section_settings css
where not exists (
  select 1 from course_section_treatment_history h
  where h.course_id = css.course_id and h.section = css.section
);
