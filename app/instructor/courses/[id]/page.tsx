import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { ChevronLeft, Upload, Search, Users } from 'lucide-react'
import Link from 'next/link'
import ReviewQueue from './review-queue'
import PdfUploader from './pdf-uploader'

export const dynamic = 'force-dynamic'

export default async function CourseManagementPage({ params }: { params: Promise<{ id: string }> }) {
  const instructor = await getCurrentInstructor()
  if (!instructor) redirect('/login')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  const { id } = await params;
  const courseId = parseInt(id, 10)
  if (isNaN(courseId)) redirect('/instructor')

  const [course] = await sql`
    select id, name, join_code from courses 
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) redirect('/instructor')

  // Fetch active content items for review. 
  // We limit to 50 for the review queue to avoid overwhelming the UI.
  const items = await sql`
    select id, kind, stem, options, answer, term, clue, retired_at, retired_reason 
    from content_items 
    where retired_at is null and reviewed_at is null
    order by created_at desc
    limit 50
  `

  const [stats] = await sql`
    select 
      count(*) filter (where retired_at is null and reviewed_at is not null) as approved_count
    from content_items
  `

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <Link
            href="/instructor"
            className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-slate-400" />
          </Link>
          <div className="flex-1">
            <h1 className="text-3xl font-black text-white">
              {course.name}
            </h1>
            <p className="text-slate-400 text-sm">
              Course Code: <span className="font-mono text-emerald-400">{course.join_code}</span>
            </p>
          </div>
          {/* Without this the roster route has no way in at all. */}
          <Link
            href={`/instructor/courses/${course.id}/roster`}
            className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-800/50"
          >
            <Users className="w-4 h-4 text-emerald-400" />
            Roster
          </Link>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          {/* Upload Section (Left Col) */}
          <div className="lg:col-span-1 space-y-6">
            <GlassPanel className="p-6">
              <h2 className="text-xl font-bold text-white mb-4 flex items-center gap-2">
                <Upload className="w-5 h-5 text-emerald-400" />
                Upload Materials
              </h2>
              <p className="text-sm text-slate-400 mb-6">
                Upload your lecture slides or course PDFs. The AI will process these to generate new quiz questions and vocabulary terms.
              </p>
              
              <PdfUploader courseId={courseId} courseJoinCode={course.join_code} />
            </GlassPanel>

            <GlassPanel className="p-6">
              <h3 className="font-bold text-white mb-2">Review Queue Stats</h3>
              <div className="flex justify-between items-center text-sm py-2 border-b border-slate-800">
                <span className="text-slate-400">Pending Review</span>
                <span className="text-white font-bold">{items.length}</span>
              </div>
              <div className="flex justify-between items-center text-sm py-2">
                <span className="text-slate-400">Approved</span>
                <span className="text-emerald-400 font-bold">{stats.approved_count}</span>
              </div>
            </GlassPanel>
          </div>

          {/* Review Section (Right Col) */}
          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Search className="w-5 h-5 text-emerald-400" />
                Review Generated Questions
              </h2>
            </div>

            <ReviewQueue items={items} courseId={courseId} />
          </div>
          
        </div>
      </div>
    </main>
  )
}
