import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { getStoredDiagnosticReport } from '@/lib/instructor/report-generator'

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; reportId: string }> },
) {
  const instructor = await getCurrentInstructor()
  if (!instructor) {
    return new Response('Unauthorized', { status: 401 })
  }

  const { id, reportId } = await params
  const courseId = Number(id)
  if (!Number.isSafeInteger(courseId) || courseId <= 0) {
    return new Response('Invalid course ID', { status: 400 })
  }

  if (!reportId || typeof reportId !== 'string' || reportId.trim() === '') {
    return new Response('Invalid report ID', { status: 400 })
  }

  const html = await getStoredDiagnosticReport(courseId, instructor.id, reportId.trim())
  if (!html) {
    return new Response('Report not found or unavailable', { status: 404 })
  }

  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-cache',
    },
  })
}
