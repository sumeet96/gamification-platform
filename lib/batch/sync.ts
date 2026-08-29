/**
 * A BatchProvider that answers immediately instead of queueing.
 *
 * This is the piece that makes the abstraction real rather than aspirational: callers use one
 * interface whether or not a batch API is involved, so a project can start on `sync`, switch to
 * `gemini` by config, and rewrite nothing. It also gives the batch path a control to compare
 * against -- the same work items through both providers must produce equivalent output.
 *
 * "Submit" runs every item and holds the results in memory against the returned JobRef. That
 * means a JobRef here is only valid within the process that created it, which is the honest
 * trade for not needing any storage: a synchronous run has nothing to reconcile later.
 */
import type { BatchProvider, WorkItem, JobRef, JobStatus, BatchResult } from './types.ts'

export type SyncOptions = {
  /** Runs one prompt and returns the model's text. Injected so this module needs no SDK. */
  generate: (prompt: string) => Promise<string>
  /** Admission control, e.g. lib/rate-limiter.ts. Called before each request. */
  wait?: (estimatedTokens: number) => Promise<void>
  /** How many requests may be in flight at once. */
  concurrency?: number
  onProgress?: (done: number, total: number) => void
}

export function createSyncProvider(opts: SyncOptions): BatchProvider {
  const results = new Map<string, BatchResult[]>()
  const concurrency = Math.max(1, opts.concurrency ?? 4)
  let counter = 0

  return {
    name: 'sync',

    async submit(items: WorkItem[]): Promise<JobRef> {
      const id = `sync_${Date.now()}_${++counter}`
      const collected: BatchResult[] = []
      let done = 0

      // A simple worker pool. Promise.all over every item at once would ignore `concurrency`
      // and can overwhelm both the provider and any connection pool downstream.
      const queue = [...items]
      const worker = async () => {
        for (;;) {
          const item = queue.shift()
          if (!item) return
          try {
            if (opts.wait) await opts.wait(Math.ceil(item.prompt.length / 4))
            const text = await opts.generate(item.prompt)
            collected.push({ key: item.key, ok: true, text })
          } catch (e: any) {
            // One item failing is not the job failing -- same contract as a real batch, where
            // partial failure is normal and handled per item.
            collected.push({ key: item.key, ok: false, error: String(e?.message ?? e) })
          } finally {
            opts.onProgress?.(++done, items.length)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker))

      results.set(id, collected)
      return { id, provider: 'sync', submittedAt: new Date().toISOString(), itemCount: items.length }
    },

    async status(ref: JobRef): Promise<JobStatus> {
      // By the time submit() resolves the work is finished, so a known job is always succeeded.
      // An unknown id means a different process created it -- surfaced rather than reported as
      // pending, which would make a caller wait forever for something nobody is running.
      if (!results.has(ref.id)) {
        return { state: 'failed', error: `sync provider has no record of job ${ref.id} (results are in-process only)` }
      }
      return { state: 'succeeded', raw: 'sync' }
    },

    async results(ref: JobRef): Promise<BatchResult[]> {
      const r = results.get(ref.id)
      if (!r) throw new Error(`sync provider has no record of job ${ref.id} (results are in-process only)`)
      return r
    },

    async cancel(): Promise<void> {
      // Nothing to cancel: submit() does not resolve until the work is done.
    },
  }
}
