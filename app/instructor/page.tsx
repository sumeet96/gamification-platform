import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import LogoutButton from '@/components/LogoutButton'
import GlassPanel from '@/components/GlassPanel'
import CreateCourseForm from './create-course-form'
import { Users, KeyRound, ArrowRight, LayoutDashboard } from 'lucide-react'
import Link from 'next/link'

export const dynamic = 'force-dynamic'

export default async function InstructorDashboard() {
  const instructor = await getCurrentInstructor()
  if (!instructor) {
    redirect('/login')
  }

  const sql = getSql()
  if (!sql) throw new Error('Database not configured')

  const [instructorData] = await sql`
    select name from instructors where id = ${instructor.id}
  `

  // Fetch courses with enrollment counts
  const courses = await sql`
    select c.id, c.name, c.join_code, count(ce.student_id) as student_count
    from courses c
    left join course_enrollments ce on c.id = ce.course_id
    where c.instructor_id = ${instructor.id}
    group by c.id, c.name, c.join_code
    order by c.created_at desc
  `

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        {/* Header */}
        <div className="mb-12">
          <div className="flex justify-end mb-4">
            <LogoutButton />
          </div>
          <div>
            <h1 className="text-4xl font-black text-white mb-2">
              Instructor Dashboard
            </h1>
            <p className="text-slate-400 text-lg">
              Welcome back, {instructorData?.name || 'Professor'}. Manage your courses and review AI content.
            </p>
          </div>
        </div>

        {/* Courses Section */}
        <section className="mb-12">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-white font-black text-2xl flex items-center gap-2">
              <LayoutDashboard className="w-6 h-6 text-emerald-400" />
              Your Courses
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {courses.map((course) => (
              <GlassPanel key={course.id} className="p-6 flex flex-col">
                <div className="mb-4 flex-grow">
                  <h3 className="font-black text-xl text-white mb-1 truncate" title={course.name}>
                    {course.name}
                  </h3>
                  
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-xs font-mono mb-4">
                    <KeyRound className="w-3 h-3" />
                    {course.join_code}
                  </div>

                  <div className="flex items-center gap-2 text-slate-400 text-sm">
                    <Users className="w-4 h-4" />
                    <span>{course.student_count} students enrolled</span>
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-800">
                  <Link 
                    href={`/instructor/courses/${course.id}`}
                    className="flex items-center justify-between w-full group"
                  >
                    <span className="text-sm font-semibold text-slate-300 group-hover:text-white transition-colors">
                      Manage Content
                    </span>
                    <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-emerald-400 transition-colors group-hover:translate-x-1" />
                  </Link>
                </div>
              </GlassPanel>
            ))}

            {/* Create New Course Tile */}
            <div className="h-[240px]">
              <CreateCourseForm />
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
