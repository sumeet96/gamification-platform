import type { NeonQueryFunction } from '@neondatabase/serverless'

export interface SectionTimerSyncOptions {
  instructorId?: string | null
  sessionLabel?: string | null
}

/** The setting row is the shared lock used by enrollment assignment (db/056).
 * Acquiring this lock first ensures concurrent toggles serialize on the section row
 * before appending treatment history, and clock_timestamp() ensures effective_from
 * reflects true commit ordering rather than transaction-start time (F8). */
export async function synchronizeSectionTimer(
  sql: NeonQueryFunction<false, false>,
  courseId: number,
  section: string,
  timerArm: 'time-tight' | 'time-off',
  options?: SectionTimerSyncOptions,
) {
  await sql.transaction([
    sql`
      insert into course_section_settings (course_id, section, timer_arm, updated_at)
      values (${courseId}, ${section}, ${timerArm}, clock_timestamp())
      on conflict (course_id, section) do update
      set timer_arm = excluded.timer_arm, updated_at = clock_timestamp()
    `,
    sql`
      insert into course_section_treatment_history (
        course_id, section, timer_arm, changed_by, session_label,
        active_content_release_id, effective_from
      )
      select ${courseId}, ${section}, ${timerArm}, ${options?.instructorId ?? null},
             ${options?.sessionLabel ?? null}, c.active_content_release_id, clock_timestamp()
      from courses c where c.id = ${courseId}
    `,
    sql`
      update course_enrollments ce
      set experimental_arm = ${timerArm}
      from course_roster cr
      where cr.course_id = ce.course_id
        and cr.claimed_by = ce.student_id
        and ce.course_id = ${courseId}
        and cr.section = ${section}
    `,
  ], { isolationLevel: 'ReadCommitted' })
}
