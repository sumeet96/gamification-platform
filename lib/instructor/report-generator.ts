import { getSql } from '../db/client.ts'
import { verifyReviewedReport } from './report-snapshot.ts'
export * from './report-narrative.ts'

export interface StoredDiagnosticReport {
  id: string; courseId: number; reportType: 'student' | 'cohort' | 'section';
  targetId: string | null; generatedAt: string; htmlContent: string
}

/** Saves the exact signed HTML/evidence preview. No metric requery or model call. */
export async function saveReviewedDiagnosticReport(courseId: number, instructorId: string, token: string): Promise<string> {
  const sql = getSql()
  if (!sql) throw new Error('Database unavailable')
  return persistReviewedReport(sql,courseId,instructorId,token)
}
export async function persistReviewedReport(sql:NonNullable<ReturnType<typeof getSql>>,courseId:number,instructorId:string,token:string):Promise<string> {
  const report = verifyReviewedReport(token,instructorId,courseId)
  const [saved] = await sql`
    with owned as materialized (
      select id from courses where id = ${courseId} and instructor_id = ${instructorId} for update
    )
    insert into instructor_diagnostic_reports as r (id,course_id,report_type,target_id,metrics_json,narrative_json,html_content,generated_by)
    select ${report.reportId},c.id,${report.reportType},${report.targetId},
      ${JSON.stringify(report.metrics)}::jsonb,${JSON.stringify(report.narrative)}::jsonb,${report.html},${instructorId}
    from owned c
    on conflict (id) do update set id = excluded.id
    where r.course_id = excluded.course_id and r.generated_by = excluded.generated_by
      and r.report_type = excluded.report_type and r.target_id is not distinct from excluded.target_id
      and r.metrics_json = excluded.metrics_json and r.narrative_json = excluded.narrative_json
      and r.html_content = excluded.html_content
    returning id
  `
  if (!saved) throw new Error('Forbidden or saved report differs; reload and preview again')
  return report.reportId
}

export async function getStoredDiagnosticReport(
  courseId: number,
  instructorId: string,
  reportId: string,
): Promise<string | null> {
  const sql = getSql()
  if (!sql) return null

  const [row] = await sql`
    select r.html_content
    from instructor_diagnostic_reports r join courses c on c.id = r.course_id
    where r.id = ${reportId} and r.course_id = ${courseId} and c.instructor_id = ${instructorId}
  `

  return row ? String(row.html_content) : null
}

/**
 * Retrieves a stored diagnostic report metadata record by id with instructor authorization check.
 */
export async function getStoredDiagnosticReportRecord(
  courseId: number,
  instructorId: string,
  reportId: string,
): Promise<StoredDiagnosticReport | null> {
  const sql = getSql()
  if (!sql) return null

  const [row] = await sql`
    select r.id, r.course_id as "courseId", r.report_type as "reportType", r.target_id as "targetId",
           r.generated_at as "generatedAt", r.html_content as "htmlContent"
    from instructor_diagnostic_reports r join courses c on c.id = r.course_id
    where r.id = ${reportId} and r.course_id = ${courseId} and c.instructor_id = ${instructorId}
  `

  if (!row) return null

  return {
    id: String(row.id),
    courseId: Number(row.courseId),
    reportType: row.reportType as 'student' | 'cohort' | 'section',
    targetId: row.targetId ? String(row.targetId) : null,
    generatedAt: new Date(row.generatedAt).toISOString(),
    htmlContent: String(row.htmlContent),
  }
}
