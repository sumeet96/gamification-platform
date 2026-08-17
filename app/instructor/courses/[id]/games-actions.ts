'use server'

// Same reason every sibling action file in this directory carries the
// directive (status-actions.ts:3-8): this imports the DB layer and the
// session reader, which must never end up in pdf-uploader.tsx's client bundle.
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'

// "Rebuild games" (increment 6 of the six-tiles plan) -- retries the
// board-building stage (crossword + Connections drafts) for one source. The
// deployed function's POST /boards is the only retry mechanism that exists:
// there is no queue, no cron, no waitUntil, so a dropped self-trigger fetch,
// a cold start, or the function scaling to zero mid-run otherwise leaves a
// source stuck until the 15-minute lease staleness window expires with
// nothing prompting a retry.
export async function rebuildGames(sourceId: string, courseId: number) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // SEC: ownership check FIRST. Two conditions, both required, same shape as
  // the filterSource lookup in page.tsx:71-76 -- s.uploaded_by alone would
  // let an instructor trigger a rebuild for a source parked under a course_id
  // they don't own by guessing/reusing a source id, and c.instructor_id alone
  // (the status-actions.ts:25 pattern) doesn't prove THIS source belongs to
  // THIS course. An instructor must not be able to trigger builds for a
  // course -- or a source -- they do not own.
  const [source] = await sql`
    select s.id
    from sources s
    join courses c on c.id = s.course_id
    where s.id = ${sourceId}
      and c.id = ${courseId}
      and c.instructor_id = ${instructor.id}
      and s.uploaded_by = ${instructor.id}
  `
  if (!source) return { success: false, error: 'Forbidden' }

  // Mark queued, but never stomp a build already in progress. Same guard as
  // the self-trigger in neon-functions/content-processor.ts:470-471 --
  // `is distinct from 'building'`. The real lock lives in POST /boards' own
  // claim UPDATE (games_lease_id); this write only gives the instructor
  // something to see immediately even if the fetch below never lands.
  await sql`
    update sources
    set games_status = 'pending', games_built_at = now()
    where id = ${sourceId}
      and games_status is distinct from 'building'
  `

  // CONTENTPROCESSOR_URL points at /process (upload-actions.ts:82); /boards
  // is its sibling route (increment 5), derived rather than hardcoded so this
  // never needs a second env var or a duplicated host.
  const processUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'
  const boardsUrl = processUrl.replace(/\/process$/, '/boards')

  try {
    const res = await fetch(boardsUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      body: JSON.stringify({ sourceId })
    })

    // A 409 means a build is already running for this source -- the claim
    // UPDATE above already deferred to it (or lost a race to it), and that is
    // not a failure to surface as one.
    if (res.status === 409) {
      revalidatePath(`/instructor/courses/${courseId}`)
      return { success: true, alreadyRunning: true }
    }

    if (!res.ok) {
      console.error(`POST /boards returned ${res.status} for source:`, sourceId)
      await sql`
        update sources
        set games_status = 'failed', games_built_at = now(),
            games_report = jsonb_build_object('error', ${`POST /boards responded ${res.status}`}::text)
        where id = ${sourceId}
      `
      revalidatePath(`/instructor/courses/${courseId}`)
      return { success: false, error: 'Failed to start board building' }
    }
  } catch (err) {
    console.error('Failed to trigger board rebuild', err)
    await sql`
      update sources
      set games_status = 'failed', games_built_at = now(),
          games_report = jsonb_build_object('error', ${String((err as Error)?.message ?? err)}::text)
      where id = ${sourceId}
    `
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: false, error: 'Failed to reach board-building service' }
  }

  revalidatePath(`/instructor/courses/${courseId}`)
  return { success: true }
}
