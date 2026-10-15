'use server'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { saveReviewedDiagnosticReport } from '@/lib/instructor/report-generator'
import { getCoursePerformanceData } from '@/lib/instructor/student-performance'
import { validateReportingScope } from '@/lib/instructor/reporting-scope'
import { prepareReviewedReport, signReviewedReport } from '@/lib/instructor/report-snapshot'

export async function saveReviewedReportAction(courseId: number, token: string): Promise<{success:boolean;reportId?:string;error?:string}> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return {success:false,error:'Unauthorized'}
  if (!Number.isSafeInteger(courseId) || courseId <= 0) return {success:false,error:'Invalid course'}
  try { return {success:true,reportId:await saveReviewedDiagnosticReport(courseId,instructor.id,token)} }
  catch(err) { console.error('Report save failed',err); return {success:false,error:'Report preview invalid, expired or unavailable. Reload and preview again.'} }
}

/** Student evidence must be visibly previewed before any insert. */
export async function prepareStudentReportAction(courseId:number, rollNumber:string, scopeQuery:string): Promise<{success:boolean;token?:string;html?:string;error?:string}> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return {success:false,error:'Unauthorized'}
  if (!Number.isSafeInteger(courseId) || courseId <= 0 || typeof rollNumber !== 'string' || !rollNumber.trim() || typeof scopeQuery !== 'string') return {success:false,error:'Invalid report request'}
  const validation = validateReportingScope(new URLSearchParams(scopeQuery),courseId)
  if (!validation.valid) return {success:false,error:validation.errors.join('; ')}
  try {
    const data = await getCoursePerformanceData(courseId,instructor.id,validation.scope)
    const report = prepareReviewedReport(data,instructor.id,rollNumber)
    return {success:true,token:signReviewedReport(report),html:report.html}
  } catch {return {success:false,error:'Unable to prepare this student scope'}}
}
