import type { NeonQueryFunction } from '@neondatabase/serverless'

export interface SectionTimerSyncOptions {
  instructorId?: string | null
  sessionLabel?: string | null
}

/** The setting row is the shared lock used by enrollment assignment (db/056).
 * READ COMMITTED gives synchronization a fresh view after a waiting upsert,
 * including any enrollment whose assignment held that row until commit.
 * Migration db/058 appends an immutable transition record to
 * course_section_treatment_history to preserve full provenance across sessions (F8). */
export async function synchronizeSectionTimer(
  sql: NeonQueryFunction<false, false>,
  courseId: number,
  section: string,
  timerArm: 'time-tight' | 'time-off',
  options?: SectionTimerSyncOptions,
) {
  await sql.transaction([
    sql`
      insert into course_section_treatment_history (
        course_id, section, timer_arm, changed_by, session_label,
        active_content_release_id, effective_from
      )
      select ${courseId}, ${section}, ${timerArm}, ${options?.instructorId ?? null},
             ${options?.sessionLabel ?? null}, c.active_content_release_id, now()
      from courses c where c.id = ${courseId}
    `,
    sql`
      insert into course_section_settings (course_id, section, timer_arm, updated_at)
      values (${courseId}, ${section}, ${timerArm}, now())
      on conflict (course_id, section) do update
      set timer_arm = excluded.timer_arm, updated_at = now()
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
