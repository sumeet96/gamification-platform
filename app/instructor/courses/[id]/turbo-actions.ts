'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'

export async function forceTurboMode(courseId: number, sourceId: string, passwordAttempt: string) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  if (!process.env.TURBO_PASSWORD || passwordAttempt !== process.env.TURBO_PASSWORD) {
    return { success: false, error: 'Incorrect Turbo password' }
  }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden' }

  const rows = await sql`
    update sources 
    set is_turbo = true, status = 'processing', processing_message = 'Turbo Mode Triggered: Restarting...', processing_updated_at = NOW()
    where id = ${sourceId} and course_id = ${courseId} and status <> 'processing'
    returning id
  `
  
  if (rows.length === 0) {
    return { success: false, error: 'Already processing or source not found' }
  }

  const fnUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'
  try {
    const res = await fetch(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      body: JSON.stringify({ sourceId })
    })
    if (!res.ok) {
      // Revert status on failure
      await sql`update sources set status = 'error', processing_message = 'Fetch failed' where id = ${sourceId}`
      return { success: false, error: `Processor returned ${res.status}` }
    }
  } catch(e) {
    console.error('Failed to trigger AI pipeline for turbo mode', e)
    // Revert status on failure
    await sql`update sources set status = 'error', processing_message = 'Fetch failed' where id = ${sourceId}`
    return { success: false, error: 'Failed to trigger AI pipeline' }
  }

  return { success: true }
}
