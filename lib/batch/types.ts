/**
 * Provider-agnostic types for batched LLM generation.
 *
 * NOTHING in `lib/batch/` may import anything vault-, course-, Neon- or
 * project-specific. This directory is meant to be lifted into another repo
 * intact; the moment it knows what a "cluster" or a "source" is, it stops
 * being reusable. Project-specific shapes cross the boundary as `WorkItem`
 * (in) and `BatchResult` (out), and `meta` carries whatever the caller needs
 * to route a result back to its origin.
 */

/** One unit of work: a prompt to run, plus enough identity to reconcile the answer. */
export type WorkItem = {
  /** Stable, unique, and deterministic across re-runs of the same input.
   *  This is the resume key -- if it changes between runs, resume breaks. */
  key: string
  prompt: string
  /** Opaque to the batch layer. The caller round-trips it to map a result home. */
  meta?: Record<string, unknown>
}

/** A handle on a submitted job. `id` is the provider's identifier. */
export type JobRef = {
  id: string
  provider: string
  submittedAt: string
  itemCount: number
}

/** Normalised lifecycle, so callers never branch on a provider's own constants.
 *  (The previous batch attempt compared Gemini's state against 'SUCCEEDED' when
 *  the SDK emits 'JOB_STATE_SUCCEEDED', and so could never have matched.) */
export type JobState =
  | 'pending'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'expired'
  | 'cancelled'

export type JobStatus = {
  state: JobState
  /** Provider's raw state string, kept for diagnostics -- never branched on. */
  raw?: string
  error?: string
}

/** One result, correlated back by `key`. `ok: false` means this item failed
 *  while others in the same job may have succeeded -- partial failure is normal
 *  and callers must handle it per item, not per job. */
export type BatchResult =
  | { key: string; ok: true; text: string }
  | { key: string; ok: false; error: string }

export interface BatchProvider {
  readonly name: string
  submit(items: WorkItem[]): Promise<JobRef>
  status(ref: JobRef): Promise<JobStatus>
  results(ref: JobRef): Promise<BatchResult[]>
  cancel(ref: JobRef): Promise<void>
}
