// The two SQL statements behind restartProcessing
// (app/instructor/courses/[id]/reprocess-actions.ts). Pulled out of that
// 'use server' action file so they can be exercised directly by
// tests/reprocess-actions.test.ts -- reprocess-actions.ts imports
// lib/db/client and lib/auth/current-instructor, which pull in Next
// internals `node --test` cannot resolve (same reason games-actions.ts's
// logic is pinned by source-text tests instead). This module imports
// nothing but the Neon type, so it loads fine under the plain test runner.
//
// Fixes three defects found in adversarial review:
//
// Defect 1 -- batch_job_id was a one-way trap. Nothing in the repo ever
// clears the column (only content-processor.ts:453 writes it), so a batch
// job that fails wholesale (lib/batch/sweep.ts:64-72 marks the WORK ITEMS
// failed but never touches sources.status or batch_job_id) left the source
// 'processing' with a non-null batch_job_id forever -- permanently
// unclaimable, even though nothing was actually running. The exclusion is
// gated on an ACTUALLY-OPEN job (a generation_work_items row for this
// source still 'submitted', mirroring lib/batch/store.ts's `openJobs`)
// rather than on the mere presence of the column, and the claim clears
// batch_job_id unconditionally so a sync run that later dies doesn't leave
// a stale value behind for the next restart to misread.
//
// Defect 2 -- the failure write-back could stomp a run that succeeded
// (`/process` backgrounds the work and the HTTP response is merely lost).
// `releaseAsFailed` below is guarded by a claim token so it can only ever
// roll back the row THIS call claimed: `claimSource`'s own
// `processing_updated_at` (stamped by `now()` in the same UPDATE that
// claims the row) is unique enough to serve as that token without a schema
// change, and if the live run has since committed and moved the row to
// 'ready', `status = 'processing'` in the guard already fails on its own.
//
// Defect 3 -- 'pending' had no recovery path. `confirmUpload` can throw
// after the S3 PUT, leaving status='pending' forever with no claimant. Now
// claimable, but ONLY when genuinely old (created_at over 5 minutes ago) so
// a freshly-created pending source can't be claimed out from under its own
// initial /process trigger.
//
// Defect 4 -- the claim token was minted as `String(row.processing_updated_at)`.
// @neondatabase/serverless returns a `timestamptz` column as a JS `Date`, not a
// string, so that was `Date.prototype.toString()`: second precision (the
// heartbeat's microseconds are gone) with a *timezone name* ("GMT+0530
// (India Standard Time)") baked in. Feeding that back into releaseAsFailed's
// guard doesn't just fail to match -- Postgres throws 22023 ("time zone
// ... not recognized") trying to compare it, so the catch block that calls
// releaseAsFailed raises a SECOND error while handling the first, the row
// never reaches status='failed', and it's stuck showing "Resuming..."
// forever -- reinstating exactly the dishonest-failure bug this module was
// written to fix. Fixed by round-tripping the token as `::text` on both the
// RETURNING column and the guard predicate below, instead of ever calling
// `String()` on a driver-returned Date.
//
// Defect 5 -- the open-job guard (Defect 1's `not exists ... status = 'submitted'`) only
// covered the `processing` branch, not `failed` or `pending`. If markSubmitted commits (work
// items now 'submitted' against a real provider job) and the following `update sources` throws,
// the outer catch in content-processor.ts's /process route writes status='failed' -- and the
// `failed` branch below claimed UNCONDITIONALLY, with no open-job check at all. A restart then
// re-submits the same keys through a fresh sync/batch run while the ORIGINAL job is still live;
// when POST /sweep later reconciles it, both runs' results land -- duplicate content_items for
// the same item_key. Fixed by hoisting the `not exists` check out of the `processing` branch so
// it guards the whole OR tree: no branch may claim a source with an open submitted work item,
// regardless of what sources.status says.

import type { NeonQueryFunction } from '@neondatabase/serverless'

type Sql = NeonQueryFunction<false, false>

export type ClaimedSource = {
  id: string
  /** Opaque token identifying THIS claim -- pass to releaseAsFailed so a
   *  later write-back can only affect the row this call actually claimed. */
  claimToken: string
}

// claim_token is `processing_updated_at::text`, cast in SQL rather than read
// as the driver's native Date and stringified in JS -- see "Defect 4" above.
type ClaimRow = { id: string | number; claim_token: string }

/**
 * Claim one source for a (re)processing run via a single conditional
 * UPDATE ... RETURNING -- no read-then-write race between the caller's
 * ownership check and this claim. Returns null when no row matched, i.e.
 * something else already owns this source.
 */
export async function claimSource(sql: Sql, sourceId: string): Promise<ClaimedSource | null> {
  const rows = (await sql`
    update sources
    set status = 'processing',
        processing_message = 'Resuming...',
        processing_updated_at = now(),
        batch_job_id = null
    where id = ${sourceId}
      and not exists (
        select 1 from generation_work_items w
        where w.source_id = sources.id and w.status = 'submitted'
      )
      and (
        status = 'failed'
        or (
          status = 'processing'
          and (processing_updated_at is null
               or processing_updated_at < now() - interval '5 minutes')
        )
        or (
          status = 'pending'
          and created_at < now() - interval '5 minutes'
        )
      )
    returning id, processing_updated_at::text as claim_token
  `) as ClaimRow[]

  if (rows.length === 0) return null
  const row = rows[0]
  return { id: String(row.id), claimToken: row.claim_token }
}

/**
 * Explains a failed claim (`claimSource` returned null) so the caller can tell two very
 * different situations apart, rather than collapsing both into "already running":
 *
 *   - 'not_yet_claimable': the row IS a fresh 'pending' upload (created under 5 minutes ago) --
 *     nothing is running, the initial /process trigger just hasn't landed or finished yet, and
 *     claimSource's own guard (defect 3, above) correctly refuses to steal it. deriveJobState
 *     (lib/instructor/upload-status.ts) reports this as 'queued_stale' from 60 SECONDS, so the
 *     Restart button is visible and clickable for up to 4 minutes before the row is actually old
 *     enough to claim -- a click in that window must not tell the instructor "leave it be", which
 *     is false: there is nothing to leave alone.
 *   - 'owned_elsewhere': anything else -- a live run, a batch job still open, a row that does not
 *     exist for this caller -- where "already running" (or "forbidden", handled earlier in
 *     restartProcessing) is the honest read.
 *
 * A plain SELECT, not part of the claim's atomic UPDATE: this only decides which MESSAGE to show
 * for a claim that already failed, so a race between this read and a concurrent state change can
 * at worst pick the less specific of the two messages for one click -- it cannot mis-claim
 * anything, since claimSource's own guard is what actually gates the UPDATE.
 */
export async function explainUnclaimable(
  sql: Sql,
  sourceId: string
): Promise<'not_yet_claimable' | 'owned_elsewhere'> {
  const rows = (await sql`
    select status, created_at < now() - interval '5 minutes' as is_old
    from sources
    where id = ${sourceId}
  `) as Array<{ status: string; is_old: boolean }>
  const row = rows[0]
  if (row && row.status === 'pending' && !row.is_old) return 'not_yet_claimable'
  return 'owned_elsewhere'
}

/**
 * Roll a claimed source back to 'failed', but ONLY if it is still the same
 * claim -- status is still 'processing' AND processing_updated_at still
 * matches the token this claim minted. If the backgrounded run already
 * finished (status moved to 'ready') or a later restart re-claimed the row
 * (a fresh processing_updated_at), this is a no-op: returns false rather
 * than clobbering state this call no longer owns.
 *
 * This guard is also what gives a still-alive run immunity from its own
 * failure handler: content-processor.ts's heartbeat refreshes
 * processing_updated_at every 60s while the backgrounded work is genuinely
 * running, which invalidates THIS claim's token and makes the comparison
 * below fail -- so if the /process response is merely lost (not actually
 * failed) and the run is still going, this becomes a no-op instead of
 * marking a healthy run 'failed'. That's why the token is
 * processing_updated_at rather than a dedicated random claim-id column: a
 * static token would not pick up the heartbeat and would let this stomp a
 * live run. Do not swap it for a uuid without re-deriving this property.
 */
export async function releaseAsFailed(
  sql: Sql,
  args: { sourceId: string; claimToken: string; reason: string }
): Promise<boolean> {
  const rows = (await sql`
    update sources
    set status = 'failed', processing_message = ${args.reason}, processing_updated_at = now()
    where id = ${args.sourceId}
      and status = 'processing'
      and processing_updated_at::text = ${args.claimToken}
    returning id
  `) as Array<{ id: string | number }>
  return rows.length > 0
}
