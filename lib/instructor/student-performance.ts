import { getSql } from '../db/client.ts'
import { parseReportingScope, validateReportingScope, buildScopeQueryString, type ReportingScope } from './reporting-scope.ts'
import { aggregatePerformanceEvidence, type PerformanceEvidence } from './performance-evidence.ts'
export * from './student-performance-stats.ts'
import type { CoursePerformanceData } from './student-performance-stats.ts'

/** One read-only statement supplies all facts from the same MVCC snapshot.
 * Raw events remain server-side; only scoped aggregates reach the instructor UI.
 */
export async function readCoursePerformanceEvidence(sql: NonNullable<ReturnType<typeof getSql>>, courseId: number, instructorId: string, asOf: string): Promise<PerformanceEvidence> {
  const [row] = await sql`
    with owned as (
      select id, name, active_content_release_id from courses where id = ${courseId} and instructor_id = ${instructorId}
    ), roster as (
      select cr.roll_number as "rollNumber", coalesce(cr.full_name,'—') as name, cr.section,
        cr.claimed_by as "studentId", css.timer_arm as "timerArm"
      from course_roster cr join owned c on c.id = cr.course_id
      left join course_section_settings css on css.course_id = cr.course_id and css.section = cr.section
    ), items as (
      select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.source_id as "sourceId", s.title as "sourceTitle", ci.content_release_id as "releaseId"
      from content_items ci join sources s on s.id = ci.source_id join owned c on c.id = s.course_id
    ), event_rows as (
      select e.id::text, e.student_id as "studentId", e.content_item_id as "itemId", e.game_type as "gameType",
        e.event_type as "eventType", e.is_correct as correct, e.selected_option as "selectedOption",
        coalesce(e.occurred_at,e.created_at) as at, coalesce(e.points_delta,0) as points,
        e.board_attempt_id as "attemptId", e.lever, e.time_limit as "timeLimit", e.submitted_text as "submittedText"
      from events e join owned c on c.id = e.course_id where coalesce(e.occurred_at,e.created_at) <= ${asOf}::timestamptz
    ), board_rows as (
      select ba.id, ba.student_id as "studentId", ba.game_type as "gameType", ba.opened_at as "openedAt",
        ba.terminal_at as "terminalAt", ba.terminal_reason as "terminalReason", ba.terminal_source as "terminalSource",
        e.is_correct as "completionCorrect", ba.served_item_ids as "itemIds"
      from board_attempts ba join owned c on c.id = ba.course_id left join events e on e.id = ba.completion_event_id
      where ba.opened_at <= ${asOf}::timestamptz
    ), releases as (
      select r.id, r.id::text as label, r.published_at as "publishedAt" from content_releases r join owned c on c.id = r.course_id
    ), settings as (
      select css.section, css.timer_arm as "timerArm" from course_section_settings css join owned c on c.id = css.course_id
    ), game_status as (
      select gs.release_id as "releaseId", gs.game_type as "gameType", gs.status from content_release_game_status gs join releases r on r.id = gs.release_id
    )
    select jsonb_build_object(
      'course',jsonb_build_object('id',c.id,'name',c.name,'activeReleaseId',c.active_content_release_id),
      'roster',coalesce((select jsonb_agg(to_jsonb(r)) from roster r),'[]'::jsonb),
      'items',coalesce((select jsonb_agg(to_jsonb(i)) from items i),'[]'::jsonb),
      'events',coalesce((select jsonb_agg(to_jsonb(e)) from event_rows e),'[]'::jsonb),
      'boards',coalesce((select jsonb_agg(to_jsonb(b)) from board_rows b),'[]'::jsonb),
      'releases',coalesce((select jsonb_agg(to_jsonb(r)) from releases r),'[]'::jsonb),
      'settings',coalesce((select jsonb_agg(to_jsonb(s)) from settings s),'[]'::jsonb),
      'gameStatus',coalesce((select jsonb_agg(to_jsonb(g)) from game_status g),'[]'::jsonb)
    ) as evidence from owned c
  `
  if (!row) throw new Error('Forbidden')
  return row.evidence as PerformanceEvidence
}

export async function getCoursePerformanceData(courseId: number, instructorId: string, scopeInput?: ReportingScope): Promise<CoursePerformanceData> {
  if (!Number.isSafeInteger(courseId) || courseId <= 0) throw new Error('Invalid course')
  const { getCurrentInstructor } = await import('../auth/current-instructor.ts')
  const instructor = await getCurrentInstructor()
  if (!instructor || instructor.id !== instructorId) throw new Error('Unauthorized')
  const sql = getSql()
  if (!sql) throw new Error('Database unavailable')
  const validation = validateReportingScope(new URLSearchParams(buildScopeQueryString(scopeInput ?? parseReportingScope({},courseId))),courseId)
  if (!validation.valid) throw new Error(validation.errors.join('; '))
  const scope = validation.scope
  const evidence = await readCoursePerformanceEvidence(sql,courseId,instructor.id,scope.asOf)
  const membershipValidation = validateReportingScope(new URLSearchParams(buildScopeQueryString(scope)),courseId,new Date().toISOString(),{
    sections: evidence.roster.flatMap(row=>row.section ? [row.section] : []),releaseIds:evidence.releases.map(release=>release.id),
  })
  if (!membershipValidation.valid) throw new Error(membershipValidation.errors.join('; '))
  return aggregatePerformanceEvidence(evidence,scope)
}
