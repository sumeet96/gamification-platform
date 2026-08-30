'use server'

// Same reason every sibling action file in this directory carries the
// directive (status-actions.ts:3-8): this imports the DB layer and the
// session reader, which must never end up in pdf-uploader.tsx's client bundle.
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'
import { claimSource, releaseAsFailed, explainUnclaimable } from '@/lib/instructor/reprocess-claim'

// Restart the content-generation stage (sources.status) for one source stuck 'failed' or gone
// stale mid-'processing'. This is the content-generation analogue of rebuildGames/
// triggerBoardsBuild (games-actions.ts), which retries the LATER board-building stage --
// sources.status and sources.games_status are separate columns with separate retry paths on
// purpose, and this function only ever touches the former.
//
// `strategy` defaults to 'sync', the only strategy selectable from the UI today
// (content-processor.ts:94-99, all uploads default to sync). Kept as a parameter rather than
// hardcoded so batch can be exposed later without changing this function's signature.
export async function restartProcessing(
  sourceId: string,
  courseId: number,
  opts?: { strategy?: 'sync' | 'batch' }
) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // SEC: ownership check FIRST, copied verbatim from games-actions.ts:33-43 (rebuildGames) -- two
  // conditions, both required. s.uploaded_by alone would let an instructor restart a source parked
  // under a course_id they don't own by guessing/reusing a source id; c.instructor_id alone
  // doesn't prove THIS source belongs to THIS course. Deliberately NOT keyed on sources.subject --
  // a binding rule in AGENTS.md -- since subject is a sanitised join code that can collide across
  // courses (db/030).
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

  const strategy: 'sync' | 'batch' = opts?.strategy === 'batch' ? 'batch' : 'sync'

  // Claim via lib/instructor/reprocess-claim.ts's claimSource -- a single conditional
  // UPDATE ... RETURNING, no read-then-write race between the ownership check above and the
  // claim itself. See that module's header for the three defects this closes: the batch_job_id
  // one-way trap, the unguarded failure write-back, and 'pending' having no recovery path.
  const claimed = await claimSource(sql, sourceId)
  if (!claimed) {
    // Distinguish "nothing to claim yet" from "something else owns this" (review fix, MED 3):
    // deriveJobState shows the Restart button from 60s ('queued_stale'), but claimSource's own
    // pending-branch guard only allows a claim past 5 minutes -- a click in that 4-minute gap
    // used to report 'alreadyRunning', telling the instructor to back off from a source that
    // was definitively NOT running. See explainUnclaimable's docstring.
    const reason = await explainUnclaimable(sql, sourceId)
    return reason === 'not_yet_claimable'
      ? { success: false, notYetClaimable: true }
      : { success: false, alreadyRunning: true }
  }

  // CONTENTPROCESSOR_URL points at /process (upload-actions.ts:87). Same env names, same body
  // shape ({ sourceId, strategy }, content-processor.ts:91), same host fallback as
  // upload-actions.ts's confirmUpload.
  const processUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'

  try {
    const res = await fetch(processUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      body: JSON.stringify({ sourceId, strategy })
    })

    // Explicit inverse of the deleted turbo-actions.ts bug: that path set status before the fetch,
    // swallowed a non-ok response and a thrown error alike, and returned success: true regardless.
    // Here a non-ok response is written back as 'failed' with the reason -- never released back to
    // 'pending' (that would let a second caller re-claim it as if nothing happened); 'failed' is
    // what the status CHECK permits and what the UI's restart affordance keys on
    // (db/schema.sql:258-260). releaseAsFailed is guarded by claimed.claimToken, so this can only
    // ever roll back the claim THIS call made -- if /process's backgrounded run already committed
    // and moved the row to 'ready' by the time this (lost/late) response lands, the guard fails
    // and the successful run is left alone.
    if (!res.ok) {
      const reason = `POST /process responded ${res.status}`
      console.error('restartProcessing:', reason, sourceId)
      await releaseAsFailed(sql, { sourceId, claimToken: claimed.claimToken, reason })
      revalidatePath(`/instructor/courses/${courseId}`)
      return { success: false, error: reason }
    }
  } catch (err) {
    const reason = String((err as Error)?.message ?? err)
    console.error('restartProcessing: failed to reach content processor', sourceId, err)
    await releaseAsFailed(sql, { sourceId, claimToken: claimed.claimToken, reason })
    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: false, error: reason }
  }

  revalidatePath(`/instructor/courses/${courseId}`)
  return { success: true }
}
