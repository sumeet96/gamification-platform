-- Migration 055: Section-based timer assignment and dedicated per-section leaderboards
--
-- Supersedes individual within-section random assignment and arm-based leaderboards.
-- Rationale: docs/meeting/2026-10-10_supervisor-section-timer-decision.md
-- Decision: DECISIONS.md ("Section-based timer assignment and dedicated per-section leaderboards")
--
-- READ-ONLY PREFLIGHT (run against live Neon before applying):
--   select count(*) from course_roster;
--   select count(*) from course_enrollments;
--   select count(*) from leaderboard_snapshots;
--   select count(*) from leaderboard_exposures;
--   select distinct course_id, section from course_roster where section is not null;

-- 1. Create course_section_settings table to persist instructor-selected timer arm per section
create table if not exists course_section_settings (
  course_id bigint not null references courses(id) on delete cascade,
  section text not null,
  timer_arm text not null default 'time-tight',
  updated_at timestamptz not null default now(),
  constraint course_section_settings_pkey primary key (course_id, section),
  constraint course_section_settings_timer_arm_check check (timer_arm in ('time-tight', 'time-off')),
  constraint course_section_settings_section_not_empty check (btrim(section) <> '')
);

-- 2. Seed initial settings for existing course sections (Section A -> time-tight, Section B -> time-off)
insert into course_section_settings (course_id, section, timer_arm)
select distinct course_id, section,
  case when section = 'Section B' then 'time-off' else 'time-tight' end
from course_roster
where section is not null and btrim(section) <> ''
on conflict (course_id, section) do nothing;

-- 3. Relax leaderboard_exposures enrollment FK to (student_id, course_id) so enrollment arm updates succeed
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'leaderboard_exposures_enrollment_fkey'
      and conrelid = 'leaderboard_exposures'::regclass
  ) then
    alter table leaderboard_exposures drop constraint leaderboard_exposures_enrollment_fkey;
  end if;
end $$;

alter table leaderboard_exposures
  add constraint leaderboard_exposures_enrollment_fkey
  foreign key (student_id, course_id)
  references course_enrollments (student_id, course_id);

alter table leaderboard_exposures
  add column if not exists section text;

-- 4. Backfill existing enrollments to match the section's configured timer arm
update course_enrollments ce
set experimental_arm = s.timer_arm
from course_roster cr
join course_section_settings s on s.course_id = cr.course_id and s.section = cr.section
where cr.course_id = ce.course_id
  and cr.claimed_by = ce.student_id;

-- 5. Add section column to leaderboard_snapshots and update natural key
alter table leaderboard_snapshots
  add column if not exists section text;

do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'leaderboard_snapshots_natural_key'
      and conrelid = 'leaderboard_snapshots'::regclass
  ) then
    alter table leaderboard_snapshots drop constraint leaderboard_snapshots_natural_key;
  end if;
end $$;

alter table leaderboard_snapshots
  add constraint leaderboard_snapshots_natural_key
  unique nulls not distinct (course_id, section, experimental_arm, boundary_at, scoring_version);

create index if not exists leaderboard_snapshots_course_section_latest_idx
  on leaderboard_snapshots (course_id, section, boundary_at desc);

-- 6. Update assign_timer_arm_for_roster to read the section's setting from course_section_settings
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
  v_arm           text;
begin
  select r.section
  into v_section
  from course_roster r
  where r.course_id = p_course_id
    and r.roll_number = p_roll_number;

  if not found then
    raise exception 'roster row not found for course % and roll number %',
      p_course_id, p_roll_number;
  end if;

  if v_section is null or btrim(v_section) = '' then
    return 'time-tight';
  end if;

  select timer_arm
  into v_arm
  from course_section_settings
  where course_id = p_course_id
    and section = v_section;

  if v_arm is not null then
    return v_arm;
  end if;

  -- Default fallback if section not yet in course_section_settings: Section B -> time-off, others -> time-tight
  v_arm := case when v_section = 'Section B' then 'time-off' else 'time-tight' end;

  insert into course_section_settings (course_id, section, timer_arm)
  values (p_course_id, v_section, v_arm)
  on conflict (course_id, section) do nothing;

  return v_arm;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--   select * from course_section_settings order by course_id, section;
--   select ce.course_id, cr.section, ce.experimental_arm, count(*)
--   from course_enrollments ce
--   join course_roster cr on cr.course_id = ce.course_id and cr.claimed_by = ce.student_id
--   group by 1, 2, 3 order by 1, 2, 3;
