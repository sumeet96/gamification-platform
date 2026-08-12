'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'

export async function retireItem(itemId: string, reason: string) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // Must use a reason that exists in the DB constraint for retired_reason. 
  // e.g. 'superseded', 'under-determined', 'chart-title-term', 'trivia'
  
  try {
    await sql`
      update content_items 
      set retired_at = now(), retired_reason = ${reason}
      where id = ${itemId}
    `
    // We don't revalidatePath here because it would reset the whole list state, 
    // we handle the UI state in the client component.
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to retire item' }
  }
}

export async function submitReviews(approvedIds: string[], rejectedIds: string[], courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  try {
    // Process approvals
    if (approvedIds.length > 0) {
      await sql`
        update content_items 
        set reviewed_at = now()
        where id = any(${approvedIds})
      `
    }

    // Process rejections
    if (rejectedIds.length > 0) {
      await sql`
        update content_items 
        set reviewed_at = now(), retired_at = now(), retired_reason = 'superseded'
        where id = any(${rejectedIds})
      `
    }

    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to submit reviews' }
  }
}

