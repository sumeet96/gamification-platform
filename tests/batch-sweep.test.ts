import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sweepBatchJobs } from '../lib/batch/sweep.ts'
import { parseClusterOutput } from '../lib/vault-generation.ts'
import type { BatchProvider, BatchResult, JobStatus } from '../lib/batch/types.ts'
import type { Query } from '../lib/batch/store.ts'

/**
 * Extracts the actual status predicate from the claim statement's WHERE clause and evaluates it
 * against the row's real status, instead of hardcoding a guess at what the guard says -- see the
 * identical helper in tests/batch-commit-concurrency.test.ts for why this matters.
 */
function matchesStatusGuard(q: string, currentStatus: string): boolean {
  const whereClause = q.slice(q.indexOf(' where '))
  const m = whereClause.match(/status\s*(<>|=)\s*'(\w+)'/)
  if (!m) throw new Error(`fakeDb: claim query missing a status guard in its WHERE clause: ${q}`)
  const [, op, value] = m
  return op === '<>' ? currentStatus !== value : currentStatus === value
}

/** Minimal fake of the work-item table, covering only what the sweep touches. */
function fakeDb(rows: { source_id: string; item_key: string; status: string; job_ref: string | null }[]) {
  const items = new Map(rows.map(r => [`${r.source_id}::${r.item_key}`, { ...r, result_ids: [] as string[], error: null as string | null } as any]))
  // Single-connection fake (these tests exercise sequential per-item commits within one sweep,
  // not overlapping sweeps -- that concurrency is covered separately in
  // tests/batch-commit-concurrency.test.ts): one pending claim at a time is enough here.
  let pendingClaimKey: string | null = null
  const query: Query = async (sql, params = []) => {
    const q = sql.trim().replace(/\s+/g, ' ').toLowerCase()
    if (q === 'begin' || q === 'commit') return { rows: [] }
    if (q === 'rollback') {
      if (pendingClaimKey) {
        const it = items.get(pendingClaimKey)
        if (it && it._preClaim !== undefined) {
          it.status = it._preClaim
          delete it._preClaim
        }
        pendingClaimKey = null
      }
      return { rows: [] }
    }
    if (q.startsWith('select job_ref, source_id')) {
      const open = [...items.values()].filter(r => r.status === 'submitted' && r.job_ref)
      const grouped = new Map<string, any>()
      for (const r of open) {
        const g = `${r.job_ref}::${r.source_id}`
        if (!grouped.has(g)) grouped.set(g, { job_ref: r.job_ref, source_id: r.source_id, item_keys: [] })
        grouped.get(g).item_keys.push(r.item_key)
      }
      return { rows: [...grouped.values()] }
    }
    if (q.startsWith("update generation_work_items set status = 'done', updated_at")) {
      // The claim step: commitWorkItem's first statement, issued before ingest()/write() runs.
      const key = `${params[0]}::${params[1]}`
      const it = items.get(key)
      if (!it || !matchesStatusGuard(q, it.status)) return { rows: [] } // nothing to claim
      it._preClaim = it.status
      it.status = 'done'
      pendingClaimKey = key
      return { rows: [{ item_key: params[1] }] }
    }
    if (q.startsWith('update generation_work_items set result_ids')) {
      // The finalize step: only reached after a successful claim, once write() has resolved.
      const it = items.get(`${params[0]}::${params[1]}`)!
      Object.assign(it, { result_ids: JSON.parse(params[2] as string) })
      delete it._preClaim
      pendingClaimKey = null
      return { rows: [] }
    }
    if (q.startsWith("update generation_work_items set status = 'failed'")) {
      const it = items.get(`${params[0]}::${params[1]}`)!
      Object.assign(it, { status: 'failed', error: params[2] as string })
      return { rows: [] }
    }
    throw new Error(`unhandled: ${q}`)
  }
  return { query, items }
}

function fakeProvider(status: JobStatus, results: BatchResult[] = []): BatchProvider {
  return {
    name: 'fake',
    submit: async () => { throw new Error('not used') },
    status: async () => status,
    results: async () => results,
    cancel: async () => {},
  }
}

const ROWS = [
  { source_id: 's1', item_key: 'a', status: 'submitted', job_ref: 'job_1' },
  { source_id: 's1', item_key: 'b', status: 'submitted', job_ref: 'job_1' },
]

test('a still-running job is left alone for the next sweep', async () => {
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({ query: db.query, provider: fakeProvider({ state: 'running' }), ingest: async () => [] })
  assert.equal(r.jobsPending, 1)
  assert.equal(r.itemsIngested, 0)
  assert.equal(db.items.get('s1::a')!.status, 'submitted', 'must stay submitted')
})

test('a succeeded job ingests each result and marks items done', async () => {
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({
    query: db.query,
    provider: fakeProvider({ state: 'succeeded' }, [
      { key: 'a', ok: true, text: '{"questions":[]}' },
      { key: 'b', ok: true, text: '{"questions":[]}' },
    ]),
    ingest: async ({ itemKey }) => [`itm_${itemKey}`],
  })
  assert.equal(r.itemsIngested, 2)
  assert.equal(db.items.get('s1::a')!.status, 'done')
  assert.deepEqual(db.items.get('s1::b')!.result_ids, ['itm_b'])
})

test('partial failure within a succeeded job is per item, not per job', async () => {
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({
    query: db.query,
    provider: fakeProvider({ state: 'succeeded' }, [
      { key: 'a', ok: true, text: 'ok' },
      { key: 'b', ok: false, error: 'model refused' },
    ]),
    ingest: async () => ['itm_1'],
  })
  assert.equal(r.itemsIngested, 1)
  assert.equal(r.itemsFailed, 1)
  assert.equal(db.items.get('s1::a')!.status, 'done')
  assert.equal(db.items.get('s1::b')!.status, 'failed')
})

test('a terminal job failure moves items out of submitted so the sweep stops polling a dead job', async () => {
  for (const state of ['failed', 'expired', 'cancelled'] as const) {
    const db = fakeDb(ROWS)
    const r = await sweepBatchJobs({
      query: db.query,
      provider: fakeProvider({ state, error: 'upstream said no' }),
      ingest: async () => [],
    })
    assert.equal(r.itemsFailed, 2, `${state} must fail its items`)
    assert.equal(db.items.get('s1::a')!.status, 'failed')
    assert.match(db.items.get('s1::a')!.error!, new RegExp(state))
  }
})

test('an item missing from a succeeded job is failed, not left submitted forever', async () => {
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({
    query: db.query,
    provider: fakeProvider({ state: 'succeeded' }, [{ key: 'a', ok: true, text: 'ok' }]),
    ingest: async () => ['itm_a'],
  })
  assert.equal(db.items.get('s1::b')!.status, 'failed')
  assert.match(db.items.get('s1::b')!.error!, /no result for this item/)
})

test('a polling error leaves items submitted so the next sweep retries', async () => {
  const db = fakeDb(ROWS)
  const provider = { ...fakeProvider({ state: 'succeeded' }), status: async () => { throw new Error('network blip') } }
  const r = await sweepBatchJobs({ query: db.query, provider, ingest: async () => [] })
  assert.equal(r.errors.length, 1)
  assert.equal(db.items.get('s1::a')!.status, 'submitted', 'a transient poll failure must not fail the work')
})

test('a cluster whose response fails to parse lands failed, not done with an empty result (bug: silent zero-item success)', async () => {
  // Reproduces neon-functions/content-processor.ts's /sweep `ingest` callback: parse the model's
  // text against the cluster, and -- the fix -- throw when parseClusterOutput reports
  // parseFailed rather than silently returning [] and letting commitWorkItem mark it 'done'.
  const c = { hubLocator: 'hub', chunks: [{ locator: 'note/one' } as any] }
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({
    query: db.query,
    provider: fakeProvider({ state: 'succeeded' }, [
      { key: 'a', ok: true, text: 'not valid json {{{' },
      { key: 'b', ok: true, text: '{"questions":[],"terms":[]}' }, // genuine zero-yield, must still succeed
    ]),
    ingest: async ({ text }) => {
      const out = parseClusterOutput(text, c)
      if (out.parseFailed) throw new Error(out.warnings.join('; '))
      return []
    },
  })
  assert.equal(r.itemsFailed, 1)
  assert.equal(r.itemsIngested, 1)
  const a = db.items.get('s1::a')!
  assert.equal(a.status, 'failed', 'a parse failure must not commit as done')
  assert.notEqual(a.error, null, 'the error must be recorded, not swallowed')
  assert.match(a.error!, /not valid JSON/)
  assert.deepEqual(a.result_ids, [], 'never got a chance to write result_ids')

  const b = db.items.get('s1::b')!
  assert.equal(b.status, 'done', 'a genuine zero-item response is still a real success')
  assert.deepEqual(b.result_ids, [])
})

test('an ingest that throws fails only that item and rolls it back', async () => {
  const db = fakeDb(ROWS)
  const r = await sweepBatchJobs({
    query: db.query,
    provider: fakeProvider({ state: 'succeeded' }, [
      { key: 'a', ok: true, text: 'ok' },
      { key: 'b', ok: true, text: 'ok' },
    ]),
    ingest: async ({ itemKey }) => { if (itemKey === 'b') throw new Error('constraint violation'); return ['itm_a'] },
  })
  assert.equal(r.itemsIngested, 1)
  assert.equal(db.items.get('s1::b')!.status, 'failed')
  assert.match(db.items.get('s1::b')!.error!, /constraint violation/)
})
