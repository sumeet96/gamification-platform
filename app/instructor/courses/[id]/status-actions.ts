'use server'

// Without this directive nothing here is a server action. pdf-uploader.tsx is
// a 'use client' component and imports getSourceStatuses directly, so Next
// would try to bundle getSql and getCurrentInstructor -- the DB layer and the
// session reader -- into the client bundle, and the poll would fail at
// runtime. Every sibling action file (upload-actions, roster-actions,
// actions) carries the same directive for the same reason.
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'

export async function getSourceStatuses(courseId: number, sourceIds: string[]) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  if (!sourceIds || sourceIds.length === 0) {
    return { success: true, sources: [] }
  }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  try {
    // SEC FIX: Verify course ownership
    const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
    if (!course) return { success: false, error: 'Forbidden' }

    // Query for sources matching the IDs and owned by the current instructor
    const rows = await sql`
      with item_counts as (
        select source_id, count(*) as count
        from content_items
        where source_id = any(${sourceIds}::text[])
        group by source_id
      )
      select
        s.id as "sourceId",
        s.status as "dbStatus",
        s.created_at as "createdAt",
        coalesce(c.count, 0)::int as "itemCount",
        s.games_status as "gamesStatus",
        s.games_built_at as "gamesBuiltAt",
        s.games_report as "gamesReport",
        s.processing_message as "processingMessage",
        s.processing_updated_at as "processingUpdatedAt",
        exists (
          select 1 from generation_work_items w
          where w.source_id = s.id and w.status = 'submitted'
        ) as "hasSubmittedBatchWork"
      from sources s
      left join item_counts c on c.source_id = s.id
      where s.id = any(${sourceIds}::text[])
        and s.uploaded_by = ${instructor.id}
    `

    return {
      success: true,
      sources: rows.map(r => ({
        sourceId: r.sourceId,
        dbStatus: r.dbStatus,
        createdAt: r.createdAt.toISOString(),
        itemCount: r.itemCount,
        gamesStatus: r.gamesStatus,
        gamesBuiltAt: r.gamesBuiltAt ? r.gamesBuiltAt.toISOString() : null,
        gamesReport: r.gamesReport,
        processingMessage: r.processingMessage,
        processingUpdatedAt: r.processingUpdatedAt ? r.processingUpdatedAt.toISOString() : null,
        hasSubmittedBatchWork: r.hasSubmittedBatchWork
      }))
    }
  } catch (err: any) {
    console.error('Failed to get source statuses:', err)
    return { success: false, error: 'Failed to fetch status' }
  }
}
