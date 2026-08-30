/**
 * Gemini Developer API adapter for BatchProvider.
 *
 * Verified against @google/genai 2.19.0 rather than assumed. The previous attempt at this
 * failed on three points of guesswork, all of which are settled here:
 *
 *   1. It wrote a JSONL to the `lectures` bucket and passed it as a `gcsUri`. `gcsUri` is a
 *      VERTEX AI field; this project authenticates with GEMINI_API_KEY (the Developer API),
 *      and `lectures` is Neon Object Storage (S3-compatible), not GCS. That could never work.
 *      The Developer API takes either `src: InlinedRequest[]` or `src: { fileName: 'files/…' }`
 *      from the Files API.
 *   2. It compared job state against 'SUCCEEDED'. The SDK emits 'JOB_STATE_SUCCEEDED', so the
 *      comparison could never have matched even once. States are mapped through JobState here.
 *   3. It assumed results are never returned inline. `BatchJobDestination.inlinedResponses`
 *      exists and is populated "when the batch was built using inlined requests".
 *
 * Submission is INLINE. At this project's scale the payload is ~300KB for 39 work items and
 * ~1.3MB at the projected full corpus, far below the inline ceiling, and inline avoids an
 * entire Files API lifecycle (upload, track the resource name, delete). `INLINE_LIMIT_BYTES`
 * guards the boundary: if a caller ever exceeds it, this throws with the file-based path named
 * rather than failing somewhere opaque inside the SDK.
 *
 * Correlation is by `metadata.key`, NOT array position. InlinedRequest.metadata round-trips to
 * InlinedResponse.metadata, so a reordered or partial response still maps home. Relying on
 * ordering would silently attribute one cluster's questions to another.
 */
import { GoogleGenAI, JobState } from '@google/genai'
import type { BatchProvider, WorkItem, JobRef, JobStatus, JobState as OurJobState, BatchResult } from './types.ts'

/** Documented inline ceiling is 20MB; stay well under it and fail loudly before the SDK does. */
export const INLINE_LIMIT_BYTES = 15 * 1024 * 1024

export type GeminiBatchOptions = {
  apiKey: string
  model: string
  /** Prefix for the job's displayName, so jobs are identifiable in the Google console. */
  displayNamePrefix?: string
}

/** JOB_STATE_* -> our normalised lifecycle. Callers never see a provider constant. */
function mapState(state: JobState | string | undefined): OurJobState {
  switch (state) {
    case JobState.JOB_STATE_QUEUED:
    case JobState.JOB_STATE_PENDING:
      return 'pending'
    case JobState.JOB_STATE_RUNNING:
    case JobState.JOB_STATE_UPDATING:
    case JobState.JOB_STATE_CANCELLING:
      return 'running'
    case JobState.JOB_STATE_SUCCEEDED:
      return 'succeeded'
    case JobState.JOB_STATE_FAILED:
      return 'failed'
    case JobState.JOB_STATE_CANCELLED:
      return 'cancelled'
    case JobState.JOB_STATE_EXPIRED:
      return 'expired'
    // PAUSED is resumable, so it is 'running' rather than terminal -- treating it as failed
    // would discard a job that is still going to produce results.
    case JobState.JOB_STATE_PAUSED:
      return 'running'
    default:
      // JOB_STATE_UNSPECIFIED and anything the SDK adds later. Deliberately NOT terminal:
      // an unknown state must not cause a sweep to discard work that may still complete.
      return 'pending'
  }
}

export function createGeminiBatchProvider(opts: GeminiBatchOptions): BatchProvider {
  const genai = new GoogleGenAI({ apiKey: opts.apiKey })
  const model = opts.model

  const getJob = (ref: JobRef) => genai.batches.get({ name: ref.id })

  return {
    name: 'gemini-batch',

    async submit(items: WorkItem[]): Promise<JobRef> {
      if (items.length === 0) throw new Error('gemini-batch: refusing to submit an empty batch')

      const requests = items.map(item => ({
        model,
        contents: [{ role: 'user', parts: [{ text: item.prompt }] }],
        config: { responseMimeType: 'application/json' },
        // Values must be strings (Record<string, string>). `key` is what maps a response home.
        metadata: { key: item.key },
      }))

      const bytes = Buffer.byteLength(JSON.stringify(requests), 'utf8')
      if (bytes > INLINE_LIMIT_BYTES) {
        throw new Error(
          `gemini-batch: inline payload is ${(bytes / 1048576).toFixed(1)}MB, over the ` +
          `${(INLINE_LIMIT_BYTES / 1048576).toFixed(0)}MB inline limit. Split the batch, or switch ` +
          `to file-based submission (upload JSONL via genai.files.upload and pass ` +
          `src: { fileName }).`
        )
      }

      const job = await genai.batches.create({
        model,
        src: requests,
        config: { displayName: `${opts.displayNamePrefix ?? 'batch'}-${Date.now()}` },
      })
      if (!job.name) throw new Error('gemini-batch: create returned a job with no name')

      return {
        id: job.name,
        provider: 'gemini-batch',
        submittedAt: new Date().toISOString(),
        itemCount: items.length,
      }
    },

    async status(ref: JobRef): Promise<JobStatus> {
      const job = await getJob(ref)
      return {
        state: mapState(job.state),
        raw: String(job.state ?? ''),
        error: job.error ? `${job.error.code ?? ''} ${job.error.message ?? ''}`.trim() : undefined,
      }
    },

    async results(ref: JobRef): Promise<BatchResult[]> {
      const job = await getJob(ref)
      const inlined = job.dest?.inlinedResponses
      if (!inlined) {
        // Succeeded with no inline responses means the job was file-based (dest.fileName). We do
        // not submit that way, so this is a real inconsistency worth surfacing rather than
        // returning an empty array that a caller would read as "nothing generated".
        if (mapState(job.state) === 'succeeded') {
          throw new Error(
            `gemini-batch: job ${ref.id} succeeded but returned no inlinedResponses` +
            (job.dest?.fileName ? ` (dest.fileName=${job.dest.fileName}; file-based results are not handled)` : '')
          )
        }
        return []
      }

      const out: BatchResult[] = []
      inlined.forEach((r, i) => {
        // Fall back to position only if metadata is missing entirely -- see the note above about
        // why ordering is not trusted as the primary correlation.
        const key = r.metadata?.key
        if (!key) {
          out.push({ key: `__unmapped_${i}`, ok: false, error: 'response carried no metadata.key' })
          return
        }
        if (r.error) {
          out.push({ key, ok: false, error: `${r.error.code ?? ''} ${r.error.message ?? ''}`.trim() })
          return
        }
        const text = r.response?.candidates?.[0]?.content?.parts
          ?.map(p => (p as { text?: string }).text ?? '')
          .join('') ?? ''
        if (!text) {
          out.push({ key, ok: false, error: 'response contained no text' })
          return
        }
        // job.model is Google's own record of what produced this job's predictions -- the
        // authoritative source, not process.env.GEMINI_MODEL re-read at sweep time (which may
        // have changed since this job was submitted).
        out.push({ key, ok: true, text, model: job.model })
      })
      return out
    },

    async cancel(ref: JobRef): Promise<void> {
      await genai.batches.cancel({ name: ref.id })
    },
  }
}
