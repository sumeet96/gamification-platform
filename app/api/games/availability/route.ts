import { getCurrentStudentGameAvailability } from '@/lib/content/game-availability'

// GET /api/games/availability -- server-owned dashboard/read-model. It does
// not accept a course, release, arm, or attempt identity from the browser.
export async function GET() {
  const availability = await getCurrentStudentGameAvailability()
  if (!availability.resolved) {
    return Response.json(
      { ok: false, error: 'availability unavailable', retryable: true },
      { status: 503, headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
    )
  }
  return Response.json(
    { ok: true, ...availability },
    { headers: { 'Cache-Control': 'private, no-store, max-age=0' } },
  )
}
