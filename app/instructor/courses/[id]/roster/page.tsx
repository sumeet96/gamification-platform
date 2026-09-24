import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { ChevronLeft, Users } from 'lucide-react'
import Link from 'next/link'
import RosterForm, { AssignMissingSectionsForm, RemoveRosterButton } from './roster-form'

export const dynamic = 'force-dynamic'

export default async function RosterPage({ params }: { params: Promise<{ id: string }> }) {
  const instructor = await getCurrentInstructor()
  if (!instructor) redirect('/login')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  const { id } = await params
  const courseId = parseInt(id, 10)

  // Ownership-checked exactly like upload-actions.ts:18-20. On any failure we render the
  // same generic refusal rather than distinguishing "no such course" from "not yours" --
  // either would leak whether the course exists to someone probing IDs.
  // Number.isSafeInteger, not just isNaN: parseInt('99999999999999999999') is a
  // finite 1e20, which passes isNaN and then makes Postgres throw on an
  // out-of-range bigint -- a 500 instead of the refusal panel below.
  const course = !Number.isSafeInteger(courseId)
    ? null
    : (await sql`select id, name from courses where id = ${courseId} and instructor_id = ${instructor.id}`)[0]

  if (!course) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8 flex items-center justify-center">
        <GlassPanel className="p-8 max-w-md text-center">
          <p className="text-slate-300">This course roster is not available.</p>
        </GlassPanel>
      </main>
    )
  }

  const roster = await sql`
    select roll_number, full_name, section, claimed_by, claimed_at
    from course_roster
    where course_id = ${courseId}
    order by roll_number
  `

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <Link
            href={`/instructor/courses/${courseId}`}
            className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-slate-400" />
          </Link>
          <div>
            <h1 className="text-3xl font-black text-white">Roster</h1>
            <p className="text-slate-400 text-sm">{course.name}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Add Students (Left Col) */}
          <div className="lg:col-span-1">
            <RosterForm courseId={courseId} />
            <AssignMissingSectionsForm courseId={courseId} />
          </div>

          {/* Roster Table (Right Col) */}
          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-emerald-400" />
                {roster.length} Student{roster.length !== 1 ? 's' : ''}
              </h2>
            </div>

            <GlassPanel className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-800 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    <th className="px-4 py-3">Roll Number</th>
                    <th className="px-4 py-3">Name</th>
                    <th className="px-4 py-3">Section</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Claimed At</th>
                    <th className="px-4 py-3"></th>
                  </tr>
                </thead>
                <tbody>
                  {roster.map((row) => {
                    const claimed = row.claimed_by !== null
                    return (
                      <tr key={row.roll_number} className="border-b border-slate-800/50 last:border-0">
                        <td className="px-4 py-3 font-mono text-slate-200">{row.roll_number}</td>
                        <td className="px-4 py-3 text-slate-300">{row.full_name ?? '—'}</td>
                        <td className="px-4 py-3 text-slate-300">{row.section ?? '—'}</td>
                        <td className="px-4 py-3">
                          <span
                            className={
                              claimed
                                ? 'text-emerald-400 font-semibold'
                                : 'text-slate-500'
                            }
                          >
                            {claimed ? 'Claimed' : 'Unclaimed'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-400">
                          {row.claimed_at ? new Date(row.claimed_at).toLocaleString() : '—'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {!claimed && (
                            <RemoveRosterButton courseId={courseId} rollNumber={row.roll_number} />
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {roster.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No students on the roster yet. Paste a list to add some.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </GlassPanel>
          </div>
        </div>
      </div>
    </main>
  )
}
