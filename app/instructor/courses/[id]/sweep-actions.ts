'use server'

// Same reason every sibling action file in this directory carries the
// directive (status-actions.ts:3-8): this imports the DB layer and the
// session reader, which must never end up in pdf-uploader.tsx's client bundle.
import { getSql } from '@/lib/db/client'
import { cookies } from 'next/headers'
import { readSession, SESSION_COOKIE } from '@/lib/auth/session'
import { authorizeSweep } from '@/lib/instructor/sweep-authorize'
import { revalidatePath } from 'next/cache'

export type SweepResult =
  | { success: true; jobsChecked: number; jobsPending: number; itemsIngested: number; itemsFailed: number; errorCount: number }
  // `timedOut` is set only when the OUTBOUND FETCH aborted (see the AbortSignal.timeout below) --
  // the sweep itself keeps running server-side regardless, so the caller must not treat this the
  // same as a genuine failure (review: the client re-enabling "Run sweep now" on this branch let an
  // impatient instructor stack sweeps against an already-running reconciliation).
  | { success: false; error: string; timedOut?: boolean }

// Turns the compute function's raw report into the ONLY shape this action may hand back to a
// browser. `/sweep` is global (see the header below) -- its `errors` array carries entries like
// `status <jobRef>: ...` and `results <jobRef>: ...` that can embed another instructor's job
// reference or provider error text. Forwarding that verbatim was a confirmed cross-instructor
// disclosure: Instructor A clicks "Run sweep now" and sees Instructor B's failing job on screen.
// The count survives because "did anything go wrong" is still useful to the caller; nothing that
// could identify WHOSE job it was does.
function redactSweepReport(report: {
  jobsChecked: number
  jobsPending: number
  itemsIngested: number
  itemsFailed: number
  errors: string[]
}): { jobsChecked: number; jobsPending: number; itemsIngested: number; itemsFailed: number; errorCount: number } {
  return {
    jobsChecked: report.jobsChecked,
    jobsPending: report.jobsPending,
    itemsIngested: report.itemsIngested,
    itemsFailed: report.itemsFailed,
    errorCount: report.errors.length,
  }
}

// "Run sweep now" -- the in-app manual fallback for POST /sweep on the compute function. Sweep
// polls every open batch job, ingests whatever finished, and finalises sources whose last item
// just landed; it is idempotent and safe to call repeatedly (lib/batch/sweep.ts's header). Nothing
// triggers it today except a hand-run shell call. An external scheduler is being configured
// separately, but the project rule is never to depend on a single trigger, so this gives the
// instructor a way to nudge it from the UI while a source sits in 'batch_parked'.
//
// Takes courseId only, never a sourceId: /sweep itself is global -- it reconciles every open batch
// job across every course in one pass, not just this one (lib/batch/sweep.ts's header: "takes NO
// source id"; a cron has no way to know which sources are outstanding). The ownership check below
// is therefore only the gate on WHO may fire it from this UI, the same course-only shape
// recomposeBoards (games-actions.ts) uses for its own course-wide, no-source-argument trigger.
export async function runSweep(courseId: number): Promise<SweepResult> {
  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // SEC: ownership check FIRST, same as every sibling action in this directory. There is no
  // source id argument to forge here (see above), so course ownership is the whole check.
  // The session -> instructor -> owns-this-course chain lives in authorizeSweep
  // (lib/instructor/sweep-authorize.ts) so it can be exercised directly under `node --test`,
  // rather than only grepped as source text -- see that module's header for why this file reads
  // the raw session instead of calling getCurrentInstructor() like its siblings.
  const cookieStore = await cookies()
  const session = readSession(cookieStore.get(SESSION_COOKIE)?.value)
  const auth = await authorizeSweep(sql, session, courseId)
  if (!auth.authorized) return { success: false, error: auth.error }

  // Same host resolution as restartProcessing/triggerBoardsBuild (reprocess-actions.ts,
  // games-actions.ts): CONTENTPROCESSOR_URL points at /process, /sweep is a sibling route on the
  // same function, derived rather than hardcoded so this never needs a second env var.
  const processUrl = process.env.CONTENTPROCESSOR_URL || 'http://localhost:4000/process'
  const sweepUrl = processUrl.replace(/\/process$/, '/sweep')

  try {
    const res = await fetch(sweepUrl, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`
      },
      // An un-timed-out fetch has bitten this project before. The sweep polls up to 20 open jobs
      // and ingests whatever finished, which can run long -- 25s stays comfortably under a
      // serverless function's default ceiling while still giving the instructor a bounded wait
      // instead of a hang. A timeout here is not data loss: the sweep's own work is committed
      // per-item on the compute function's side regardless of whether this response ever arrives.
      signal: AbortSignal.timeout(25000)
    })

    if (!res.ok) {
      const reason = `POST /sweep responded ${res.status}`
      console.error('runSweep:', reason)
      return { success: false, error: reason }
    }

    const report = await res.json() as {
      jobsChecked?: number
      jobsPending?: number
      itemsIngested?: number
      itemsFailed?: number
      errors?: string[]
    }
    const errors = report.errors ?? []

    // Full detail, job references and all, goes where an operator can see it (server logs) --
    // never to the client. See redactSweepReport above.
    if (errors.length > 0) {
      console.error(`runSweep: ${errors.length} error(s) from /sweep (course ${courseId} triggered):`, errors)
    }

    revalidatePath(`/instructor/courses/${courseId}`)
    // jobsChecked/itemsIngested/itemsFailed are also global -- this sweep reconciles every open
    // batch job for every instructor, not just this course's (see the header above). Scoping them
    // to the caller would need /sweep to report a courseId per job, which lib/batch/sweep.ts does
    // not do today and this file has no mandate to change. Presenting them honestly as system-wide
    // activity, not "your results", is the caller's job -- see the copy in pdf-uploader.tsx.
    return {
      success: true,
      ...redactSweepReport({
        jobsChecked: report.jobsChecked ?? 0,
        jobsPending: report.jobsPending ?? 0,
        itemsIngested: report.itemsIngested ?? 0,
        itemsFailed: report.itemsFailed ?? 0,
        errors,
      }),
    }
  } catch (err) {
    const reason = String((err as Error)?.message ?? err)
    // AbortSignal.timeout(25000) above throws a DOMException named TimeoutError when IT is what
    // fired -- that only means the outbound fetch gave up waiting, not that the sweep stopped
    // running server-side (see SweepResult's comment). Distinguishing it lets the caller avoid
    // presenting a timeout as a finished, safely-retriable operation.
    const timedOut = (err as { name?: string })?.name === 'TimeoutError'
    console.error('runSweep: failed to reach content processor', reason)
    return { success: false, error: reason, timedOut }
  }
}
