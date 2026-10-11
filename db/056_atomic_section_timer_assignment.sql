-- F2: assignment must hold the same section row as the instructor toggle.
-- F1: deploy with the application transaction in synchronizeSectionTimer.
-- No backfill, history rewrite, or treatment-period ledger (F8 is separate).
-- Read-only preflight: inspect pg_get_functiondef for the existing signature
-- and the settings PK/checks. Verify isolated capability/race probes first.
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
  v_section text;
  v_arm text;
begin
  select r.section into v_section
  from course_roster r
  where r.course_id = p_course_id and r.roll_number = p_roll_number;

  if not found then
    raise exception 'roster row not found for course % and roll number %',
      p_course_id, p_roll_number;
  end if;
  if v_section is null or btrim(v_section) = '' then
    return 'time-tight';
  end if;

  -- A no-op conflict update returns the winner's arm and retains its row lock
  -- until enrollment commits. DO NOTHING + a local default loses this race.
  -- Preserve updated_at: enrolling is not an instructor treatment change.
  insert into course_section_settings as settings (course_id, section, timer_arm)
  values (p_course_id, v_section,
    case when v_section = 'Section B' then 'time-off' else 'time-tight' end)
  on conflict (course_id, section) do update
    set timer_arm = settings.timer_arm
  returning timer_arm into v_arm;
  return v_arm;
end;
$$;
