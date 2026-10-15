'use client'
import Link from 'next/link'
import type { CoursePerformanceData } from '@/lib/instructor/student-performance-stats'
import { formatScopeLabel } from '@/lib/instructor/reporting-scope'
export interface ReportPreviewPanelProps {
  data:CoursePerformanceData; reviewedHtml:string; onGenerateReport?:()=>void; isGenerating?:boolean;
  reportResult?:{success:boolean;reportId?:string;error?:string}|null; className?:string
}
export default function ReportPreviewPanel({data,reviewedHtml,onGenerateReport,isGenerating=false,reportResult,className=''}:ReportPreviewPanelProps) {
  return <section className={`space-y-4 ${className}`} aria-label="Reviewed evidence report">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-semibold text-white">Report preview</h2>
        <p className="text-xs text-slate-400 mt-1">Review, then save this version. Refresh the page if the preview is more than 30 minutes old.</p></div>
      {reportResult?.success && reportResult.reportId ? <Link className="text-emerald-400" href={`/instructor/courses/${data.courseId}/reports/${reportResult.reportId}`}>View saved report</Link>
        : <button type="button" onClick={onGenerateReport} disabled={isGenerating} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{isGenerating ? 'Saving…' : 'Save reviewed report'}</button>}
    </div>
    {reportResult?.error && <p role="alert" className="text-sm text-rose-300">{reportResult.error}</p>}
    <iframe title="Exact report to be saved" sandbox="" srcDoc={reviewedHtml} className="w-full min-h-[800px] rounded-lg border border-slate-700 bg-white" />
  </section>
}
