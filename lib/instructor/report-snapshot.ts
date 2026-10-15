import { createHash, randomUUID } from 'node:crypto'
import { signPayload, verifySignedPayload } from '../auth/session.ts'
import { CURRENT_METRIC_VERSION, formatIstDateTime, formatScopeLabel } from './reporting-scope.ts'
import { buildDeterministicCohortNarrative, buildDeterministicStudentNarrative, renderStandaloneReportHtml,
  type MetricSummaryItem } from './report-narrative.ts'
import type { CoursePerformanceData } from './student-performance-stats.ts'
import { answerLabel,reportPeriod,displayPercent,isBoardOnlyScope } from './factual-report-narrative.ts'

export interface ReviewedReport {
  kind: 'instructor-reviewed-report-v1'; instructorId: string; courseId: number;
  reportType: 'cohort' | 'section' | 'student'; targetId: string | null;
  issuedAt: string; expiresAt: string; metricVersion: string; evidenceHash: string;
  metrics: CoursePerformanceData; narrative: ReturnType<typeof buildDeterministicCohortNarrative>; html: string
  reportId: string
}
export const REPORT_PREVIEW_TTL_MS = 30 * 60 * 1000
export function prepareReviewedReport(data: CoursePerformanceData, instructorId: string, rollNumber?: string, now = new Date()): ReviewedReport {
  if (!data.scope || data.metricVersion !== CURRENT_METRIC_VERSION || data.scope.courseId !== data.courseId) throw new Error('Reload the dashboard to prepare a report')
  const student = rollNumber ? data.students.find(student=>student.rollNumber === rollNumber) : undefined
  if (rollNumber && !student) throw new Error('Student is not in this report scope')
  const narrative = student ? buildDeterministicStudentNarrative(student,data.courseName,undefined,data.scope)
    : buildDeterministicCohortNarrative(data,data.scope.section ?? undefined)
  narrative.generatedAt = `${formatIstDateTime(now)} IST`
  const cards: MetricSummaryItem[] = student ? [
    {label:answerLabel(data.scope),value:(student.scopedQuestionsAttempted ?? 0)>0 ? displayPercent(student.accuracyPct) : student.scopedUnscoredCount ? 'Not scored' : 'No answers',detail:`${(student.scopedQuestionsAttempted ?? 0)>0 ? `${student.scopedCorrectCount ?? 0} of ${student.scopedQuestionsAttempted} checked answers correct` : 'For these filters'}${student.scopedUnscoredCount ? ` · ${student.scopedUnscoredCount} unscored` : ''}`},
    {label:'Last practised',value:student.lastActiveAt ? new Date(student.lastActiveAt).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short'}) : 'No activity',detail:'Across the selected games'},
  ] : [
    {label:'Students who practised',value:`${data.activeStudentCount} / ${data.totalRoster}`,detail:'Across the selected games'},
    {label:answerLabel(data.scope),value:data.totalQuestionsAnswered ? displayPercent(data.overallAccuracyPct) : data.scopedUnscoredAnswers ? 'Not scored' : 'No answers',detail:`${data.totalQuestionsAnswered} checked answers from ${data.students.filter(s=>(s.scopedQuestionsAttempted ?? 0)>0).length} students${data.scopedUnscoredAnswers ? ` · ${data.scopedUnscoredAnswers} unscored` : ''}`},
  ]
  if(isBoardOnlyScope(data.scope)) {
    const games=(data.gameOutcomes ?? []).filter(game=>game.gameType===data.scope?.gameType)
    const solved=games.reduce((sum,game)=>sum+game.solvedCount,0),ended=games.reduce((sum,game)=>sum+game.solvedCount+game.unsolvedCount+game.expiredCount,0)
    cards[student ? 0 : 1]={label:`${data.scope.gameType === 'connections' ? 'Connections' : 'Crossword'} · boards solved`,value:student ? student.boardsCompleted : solved,detail:student ? 'For these filters' : `${ended} boards ended in this period`}
  }
  const html = renderStandaloneReportHtml(narrative,cards,{
    observationInterval:formatScopeLabel(data.scope),attemptBasis:data.scope.attemptBasis,
    asOfIst:`${formatIstDateTime(data.scope.asOf)} IST`,metricVersion:data.metricVersion,sectionFilter:data.scope.section,
    exactBounds:`From inclusive: ${data.scope.from ?? 'unbounded'}; To exclusive: ${data.scope.to ?? 'unbounded'}; Evidence as-of: ${data.scope.asOf}`,
    readableScope:`${reportPeriod(data.scope)} · ${answerLabel(data.scope)}${!student ? ` · ${data.scope.section ?? 'All sections'}` : ''}`,
    releaseId:data.scope.releaseId,
  })
  return {kind:'instructor-reviewed-report-v1',instructorId,courseId:data.courseId,
    reportType:student ? 'student' : data.scope.section ? 'section' : 'cohort',
    targetId:student ? student.rollNumber : data.scope.section,issuedAt:now.toISOString(),
    expiresAt:new Date(now.getTime()+REPORT_PREVIEW_TTL_MS).toISOString(),metricVersion:data.metricVersion,
    evidenceHash:createHash('sha256').update(JSON.stringify(data)).digest('hex'),metrics:data,narrative,html,
    reportId:`rep_reviewed_${randomUUID()}`}
}
export function signReviewedReport(report: ReviewedReport): string { return signPayload(report) }
export function verifyReviewedReport(token: string, instructorId: string, courseId: number, now = new Date()): ReviewedReport {
  if (typeof token !== 'string' || token.length > 900_000) throw new Error('Invalid report preview')
  const raw = verifySignedPayload(token)
  if (!raw || typeof raw !== 'object') throw new Error('Invalid report preview signature')
  const report = raw as ReviewedReport
  if (report.kind !== 'instructor-reviewed-report-v1' || report.instructorId !== instructorId || report.courseId !== courseId) throw new Error('Report preview does not belong to this instructor/course')
  if (report.metricVersion !== CURRENT_METRIC_VERSION || report.metrics?.metricVersion !== CURRENT_METRIC_VERSION) throw new Error('Report definition changed; preview again')
  if (!Number.isFinite(Date.parse(report.expiresAt)) || !Number.isFinite(Date.parse(report.issuedAt)) || Date.parse(report.expiresAt) <= now.getTime() || Date.parse(report.issuedAt) > now.getTime() || Date.parse(report.expiresAt)-Date.parse(report.issuedAt)>REPORT_PREVIEW_TTL_MS) throw new Error('Report preview expired; preview again')
  if (report.metrics?.courseId !== courseId || report.metrics.scope?.courseId !== courseId || typeof report.html !== 'string' || !/^rep_reviewed_[a-f0-9-]{36}$/.test(report.reportId)) throw new Error('Invalid report evidence')
  const hash = createHash('sha256').update(JSON.stringify(report.metrics)).digest('hex')
  if (hash !== report.evidenceHash) throw new Error('Report evidence changed')
  return report
}
