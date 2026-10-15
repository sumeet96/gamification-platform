import { redirect } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft, Users } from 'lucide-react'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { getCoursePerformanceData } from '@/lib/instructor/student-performance'
import { validateReportingScope } from '@/lib/instructor/reporting-scope'
import PerformanceView from './performance-view'
import { prepareReviewedReport, signReviewedReport } from '@/lib/instructor/report-snapshot'

export const dynamic = 'force-dynamic'

export default async function CoursePerformancePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const instructor = await getCurrentInstructor()
  if (!instructor) redirect('/login')

  const { id } = await params
  const rawSearchParams = searchParams ? await searchParams : {}
  const courseId = Number(id)
  if (!Number.isSafeInteger(courseId) || courseId <= 0) redirect('/instructor')

  const validation = validateReportingScope(rawSearchParams,courseId)
  const scope = validation.scope

  let data
  try {
    if (!validation.valid) throw new Error(validation.errors.join('; '))
    data = await getCoursePerformanceData(courseId, instructor.id, scope)
  } catch (err) {
    console.error('Error fetching course performance data', err)
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8 flex items-center justify-center">
        <GlassPanel className="p-8 max-w-md text-center">
          <p className="text-slate-300">This dashboard scope is invalid or unavailable. Check the selected dates, section, release and format.</p>
          <Link
            href={`/instructor/courses/${courseId}`}
            className="mt-4 inline-block text-emerald-400 hover:underline text-sm font-semibold"
          >
            Return to Course Management
          </Link>
        </GlassPanel>
      </main>
    )
  }

  const reviewedReport = prepareReviewedReport(data,instructor.id)
  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-6xl">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-4">
            <Link
              href={`/instructor/courses/${courseId}`}
              className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
              title="Return to Course Management"
            >
              <ChevronLeft className="w-5 h-5 text-slate-400" />
            </Link>
            <div>
              <div className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                Course review · instructor
              </div>
              <h1 className="text-3xl font-black text-white">{data.courseName}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href={`/instructor/courses/${courseId}/roster`}
              className="flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-300 transition-colors hover:bg-slate-800"
            >
              <Users className="w-4 h-4 text-emerald-400" />
              Roster
            </Link>
          </div>
        </div>

        {/* Performance View Component */}
        <PerformanceView data={data} initialScope={scope} reportPreview={{token:signReviewedReport(reviewedReport),html:reviewedReport.html}} />
      </div>
    </main>
  )
}
