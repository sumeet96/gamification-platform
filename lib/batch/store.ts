/**
 * Persistence for generation work items.
 *
 * Part of the reuse boundary: this module knows nothing about vaults, clusters, courses
 * or Neon. It talks to whatever `Query` the caller injects -- a `pg` Pool/Client in the
 * compute function and the CLI, a plain function returning canned rows in tests.
 *
 * The invariant everything else depends on: an item is marked `done` in the SAME
 * transaction that writes its results. "Marked done" and "rows exist" can therefore never
 * disagree, which is what makes a resume trustworthy after an abrupt death.
 */

/** Minimal database surface. `pg`'s Client.query already matches this shape. */
export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>

export type WorkItemStatus = 'pending' | 'submitted' | 'done' | 'failed'

export type WorkItemRow = {
  source_id: string
  item_key: string
  status: WorkItemStatus
  job_ref: string | null
  result_ids: string[]
  plan_fingerprint: string | null
  error: string | null
  attempts: number
}

export class PlanFingerprintMismatch extends Error {
  // Plain fields, not constructor parameter properties: Node's strip-only TypeScript mode
  // rejects parameter properties at runtime, and `tsc` does not catch it because
  // `erasableSyntaxOnly` is not set in tsconfig.json.
  readonly stored: string
  readonly current: string
  constructor(stored: string, current: string) {
    super(
      `Generation plan has changed (stored ${stored}, current ${current}). Previously completed ` +
      `items are not comparable to the current plan, so resuming would silently skip work that no ` +
      `longer means the same thing. Re-run with force to discard the old plan and start over.`
    )
    this.name = 'PlanFingerprintMismatch'
    this.stored = stored
    this.current = current
  }
}

/**
 * Record the plan for a run and return which keys still need doing.
 *
 * Refuses rather than skips on a fingerprint change: if clustering config moved, a key
 * that was `done` under the old plan may cover entirely different source material now.
 * Silently honouring it would leave a gap nobody could see.
 */
export async function planRun(
  query: Query,
  args: { sourceId: string; keys: string[]; fingerprint: string; force?: boolean }
): Promise<{ pending: string[]; alreadyDone: string[] }> {
  const { sourceId, keys, fingerprint, force = false } = args

  const stored = await query(`select plan_fingerprint from sources where id = $1`, [sourceId])
  const storedFp: string | null = stored.rows[0]?.plan_fingerprint ?? null

  if (storedFp && storedFp !== fingerprint && !force) {
    throw new PlanFingerprintMismatch(storedFp, fingerprint)
  }

  if (force || storedFp !== fingerprint) {
    // A new or discarded plan: clear the old items so stale keys cannot linger and be
    // mistaken for completed work under the new plan.
    await query(`delete from generation_work_items where source_id = $1`, [sourceId])
    await query(`update sources set plan_fingerprint = $2 where id = $1`, [sourceId, fingerprint])
  }

  for (const key of keys) {
    await query(
      `insert into generation_work_items (source_id, item_key, plan_fingerprint)
       values ($1, $2, $3)
       on conflict (source_id, item_key) do nothing`,
      [sourceId, key, fingerprint]
    )
  }

  const rows = await query(
    `select item_key, status from generation_work_items where source_id = $1`, [sourceId])
  const done = rows.rows.filter(r => r.status === 'done').map(r => r.item_key)
  const doneSet = new Set(done)
  return { pending: keys.filter(k => !doneSet.has(k)), alreadyDone: done }
}

/**
 * Commit one work item's results and mark it done, atomically.
 *
 * `write` runs inside the transaction and returns the ids it inserted. If it throws, the
 * whole item rolls back and stays resumable -- no half-written cluster, no `done` row
 * pointing at rows that are not there.
 *
 * `begin`/`commit`/`rollback` are issued through the same injected `query`, so the caller
 * decides what a transaction means (a `pg` client, or a no-op in tests).
 */
export async function commitWorkItem(
  query: Query,
  args: { sourceId: string; itemKey: string; write: () => Promise<string[]> }
): Promise<{ resultIds: string[] }> {
  const { sourceId, itemKey, write } = args
  await query('BEGIN')
  try {
    const resultIds = await write()
    await query(
      `update generation_work_items
          set status = 'done', result_ids = $3::jsonb, error = null,
              attempts = attempts + 1, updated_at = now()
        where source_id = $1 and item_key = $2`,
      [sourceId, itemKey, JSON.stringify(resultIds)]
    )
    await query('COMMIT')
    return { resultIds }
  } catch (e) {
    await query('ROLLBACK')
    throw e
  }
}

/** Mark an item failed. Deliberately not fatal to the run: other items may still succeed,
 *  and a failed item is retried on the next resume. */
export async function failWorkItem(
  query: Query,
  args: { sourceId: string; itemKey: string; error: string }
): Promise<void> {
  await query(
    `update generation_work_items
        set status = 'failed', error = $3, attempts = attempts + 1, updated_at = now()
      where source_id = $1 and item_key = $2`,
    [args.sourceId, args.itemKey, args.error.slice(0, 2000)]
  )
}

/** Record that items were handed to a provider job. Batch strategy only. */
export async function markSubmitted(
  query: Query,
  args: { sourceId: string; itemKeys: string[]; jobRef: string }
): Promise<void> {
  await query(
    `update generation_work_items
        set status = 'submitted', job_ref = $3, attempts = attempts + 1, updated_at = now()
      where source_id = $1 and item_key = any($2)`,
    [args.sourceId, args.itemKeys, args.jobRef]
  )
}

/** Every item still waiting on a provider job, across ALL sources. The sweep endpoint
 *  takes no sourceId: a cron has no way to know which ids are outstanding. */
export async function openJobs(
  query: Query,
  limit = 50
): Promise<{ jobRef: string; sourceId: string; itemKeys: string[] }[]> {
  const rows = await query(
    `select job_ref, source_id, array_agg(item_key) as item_keys
       from generation_work_items
      where status = 'submitted' and job_ref is not null
      group by job_ref, source_id
      limit $1`,
    [limit]
  )
  return rows.rows.map(r => ({ jobRef: r.job_ref, sourceId: r.source_id, itemKeys: r.item_keys }))
}

/** Result ids for items being re-run. `itemKeys` is OPTIONAL and, on `--force`, must be omitted:
 *  a plan change (the vault zip changed so old keys {A,B} become {A,C}) means the NEW plan's keys
 *  are not the full set of what the OLD plan produced. Scoping this to the new plan's keys only
 *  retired A's ids and orphaned B's -- B keeps `retired_at is null` and keeps serving to students
 *  forever, and planRun's `force` branch then deletes B's generation_work_items row (the only
 *  record of which content_items were B's), so there is no second chance to retire it later.
 *  Passing no itemKeys returns every result id ever recorded for the source, whatever key
 *  produced it, which is what a `--force` caller must retire BEFORE calling planRun. */
export async function resultIdsFor(
  query: Query,
  args: { sourceId: string; itemKeys?: string[] }
): Promise<string[]> {
  const rows = args.itemKeys
    ? await query(
        `select result_ids from generation_work_items
          where source_id = $1 and item_key = any($2)`,
        [args.sourceId, args.itemKeys]
      )
    : await query(
        `select result_ids from generation_work_items
          where source_id = $1`,
        [args.sourceId]
      )
  return rows.rows.flatMap(r => (Array.isArray(r.result_ids) ? r.result_ids : []))
}
