/**
 * Reconcile submitted batch jobs: poll each open job, ingest what succeeded, and drive the
 * terminal states to a conclusion so nothing sits in `submitted` forever.
 *
 * Provider-agnostic and storage-agnostic. Ingestion is a caller-supplied callback because
 * turning a model's text into rows is project-specific; everything here is about job lifecycle.
 *
 * Two properties the sweep depends on:
 *   - It takes NO source id. A cron has no way to know which sources are outstanding, which is
 *     why the previous /sync-batch (which required one) could never have been driven by a timer.
 *   - Ingestion is safe against duplication per work item, including between two OVERLAPPING
 *     sweeps (a cron and a manual "run now" click racing, or two open tabs): `commitWorkItem`
 *     claims the row with a conditional UPDATE before writing, in the same transaction as its
 *     rows, so a second concurrent call for the same item finds it already claimed, does not
 *     insert, and returns `claimed: false` instead of erroring. See `lib/batch/store.ts`.
 */
import type { BatchProvider, BatchResult, JobRef } from './types.ts'
import { openJobs, commitWorkItem, failWorkItem, type Query } from './store.ts'

export type SweepDeps = {
  query: Query
  provider: BatchProvider
  /** Turn one successful result into rows. Returns the ids it inserted. Runs inside the work
   *  item's transaction, so throwing rolls the item back and leaves it resumable. `model` is
   *  whatever the provider recorded against the job that produced `text` (see BatchResult), not
   *  necessarily what GEMINI_MODEL reads right now -- undefined when the provider cannot report it. */
  ingest: (args: { sourceId: string; itemKey: string; text: string; model?: string }) => Promise<string[]>
  log?: (msg: string) => void
}

export type SweepReport = {
  jobsChecked: number
  jobsPending: number
  itemsIngested: number
  itemsFailed: number
  errors: string[]
}

export async function sweepBatchJobs(deps: SweepDeps, opts: { maxJobs?: number } = {}): Promise<SweepReport> {
  const { query, provider, ingest } = deps
  const log = deps.log ?? (() => {})
  const report: SweepReport = { jobsChecked: 0, jobsPending: 0, itemsIngested: 0, itemsFailed: 0, errors: [] }

  const jobs = await openJobs(query, opts.maxJobs ?? 20)
  for (const job of jobs) {
    report.jobsChecked++
    const ref: JobRef = {
      id: job.jobRef,
      provider: provider.name,
      submittedAt: '',
      itemCount: job.itemKeys.length,
    }

    let status
    try {
      status = await provider.status(ref)
    } catch (e: any) {
      // A polling failure is transient by assumption: leave the items `submitted` so the next
      // sweep retries, rather than failing work that the provider may still be running.
      report.errors.push(`status ${job.jobRef}: ${String(e?.message ?? e)}`)
      continue
    }

    if (status.state === 'pending' || status.state === 'running') {
      report.jobsPending++
      continue
    }

    if (status.state !== 'succeeded') {
      // failed / expired / cancelled. Terminal for the provider, so the items must leave
      // `submitted` -- otherwise the sweep polls a dead job forever. They become `failed`,
      // which a resume retries, rather than being silently abandoned.
      const reason = `batch job ${status.state}${status.error ? `: ${status.error}` : ''}`
      log(`Job ${job.jobRef} ${status.state} -- failing ${job.itemKeys.length} item(s)`)
      for (const itemKey of job.itemKeys) {
        await failWorkItem(query, { sourceId: job.sourceId, itemKey, error: reason })
        report.itemsFailed++
      }
      continue
    }

    let results: BatchResult[]
    try {
      results = await provider.results(ref)
    } catch (e: any) {
      report.errors.push(`results ${job.jobRef}: ${String(e?.message ?? e)}`)
      continue
    }

    const seen = new Set<string>()
    for (const r of results) {
      seen.add(r.key)
      if (!r.ok) {
        await failWorkItem(query, { sourceId: job.sourceId, itemKey: r.key, error: r.error })
        report.itemsFailed++
        continue
      }
      try {
        const { claimed } = await commitWorkItem(query, {
          sourceId: job.sourceId,
          itemKey: r.key,
          write: () => ingest({ sourceId: job.sourceId, itemKey: r.key, text: r.text, model: r.model }),
        })
        // `claimed: false` means an overlapping sweep already committed this item first --
        // nothing was written by this call, so it must not be double-counted as new ingestion.
        if (claimed) report.itemsIngested++
      } catch (e: any) {
        await failWorkItem(query, { sourceId: job.sourceId, itemKey: r.key, error: String(e?.message ?? e) })
        report.itemsFailed++
      }
    }

    // A succeeded job that returned nothing for an item would otherwise leave it `submitted`
    // against a job that will never be polled again. Fail it so a resume can pick it up.
    for (const itemKey of job.itemKeys) {
      if (seen.has(itemKey)) continue
      await failWorkItem(query, { sourceId: job.sourceId, itemKey, error: 'job succeeded but returned no result for this item' })
      report.itemsFailed++
    }
  }

  return report
}
