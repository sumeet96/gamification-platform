import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  planRun,
  commitWorkItem,
  failWorkItem,
  markSubmitted,
  openJobs,
  resultIdsFor,
  PlanFingerprintMismatch,
  type Query,
} from '../lib/batch/store.ts'

/**
 * A fake Postgres just capable enough for these queries. Deliberately hand-rolled rather
 * than mocked: the point is to exercise the real SQL-shaped control flow (including
 * BEGIN/COMMIT/ROLLBACK ordering) without a database.
 */
function fakeDb() {
  const items = new Map<string, any>()
  const sources = new Map<string, { plan_fingerprint: string | null }>()
  const log: string[] = []
  let failNextWrite = false

  const k = (s: string, i: string) => `${s}::${i}`

  const query: Query = async (sql, params = []) => {
    const q = sql.trim().replace(/\s+/g, ' ').toLowerCase()
    log.push(q.slice(0, 40))

    if (q === 'begin' || q === 'commit' || q === 'rollback') return { rows: [] }

    if (q.startsWith('select plan_fingerprint from sources')) {
      const s = sources.get(params[0] as string)
      return { rows: s ? [{ plan_fingerprint: s.plan_fingerprint }] : [] }
    }
    if (q.startsWith('update sources set plan_fingerprint')) {
      sources.set(params[0] as string, { plan_fingerprint: params[1] as string })
      return { rows: [] }
    }
    if (q.startsWith('delete from generation_work_items')) {
      for (const key of [...items.keys()]) if (key.startsWith(`${params[0]}::`)) items.delete(key)
      return { rows: [] }
    }
    if (q.startsWith('insert into generation_work_items')) {
      const key = k(params[0] as string, params[1] as string)
      if (!items.has(key)) {
        items.set(key, {
          source_id: params[0], item_key: params[1], status: 'pending',
          job_ref: null, result_ids: [], plan_fingerprint: params[2], error: null, attempts: 0,
        })
      }
      return { rows: [] }
    }
    if (q.startsWith('select item_key, status from generation_work_items')) {
      return { rows: [...items.values()].filter(r => r.source_id === params[0]) }
    }
    if (q.startsWith("update generation_work_items set status = 'done'")) {
      if (failNextWrite) throw new Error('simulated write failure')
      const it = items.get(k(params[0] as string, params[1] as string))
      Object.assign(it, { status: 'done', result_ids: JSON.parse(params[2] as string), error: null, attempts: it.attempts + 1 })
      return { rows: [] }
    }
    if (q.startsWith("update generation_work_items set status = 'failed'")) {
      const it = items.get(k(params[0] as string, params[1] as string))
      Object.assign(it, { status: 'failed', error: params[2], attempts: it.attempts + 1 })
      return { rows: [] }
    }
    if (q.startsWith("update generation_work_items set status = 'submitted'")) {
      for (const key of params[1] as string[]) {
        const it = items.get(k(params[0] as string, key))
        if (it) Object.assign(it, { status: 'submitted', job_ref: params[2], attempts: it.attempts + 1 })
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
    if (q.startsWith('select result_ids from generation_work_items')) {
      return {
        rows: [...items.values()].filter(
          r => r.source_id === params[0] && (params[1] as string[]).includes(r.item_key)),
      }
    }
    throw new Error(`fakeDb: unhandled query: ${q}`)
  }

  return { query, items, log, setFailNextWrite: (v: boolean) => { failNextWrite = v } }
}

const KEYS = ['hub/a', 'hub/b', 'composite:folder:c']
const FP = 'fingerprint-1'

test('planRun registers every key and reports them all pending on a first run', async () => {
  const db = fakeDb()
  const { pending, alreadyDone } = await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  assert.deepEqual(pending, KEYS)
  assert.deepEqual(alreadyDone, [])
})

test('a run that dies partway resumes without redoing completed items', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })

  // First run: two clusters commit, then the process "dies".
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', write: async () => ['itm_1', 'itm_2'] })
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/b', write: async () => ['itm_3'] })

  // Second run: same zip, same config, so the same plan.
  const resumed = await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  assert.deepEqual(resumed.pending, ['composite:folder:c'], 'only the unfinished item is retried')
  assert.deepEqual(resumed.alreadyDone.sort(), ['hub/a', 'hub/b'])

  const ids = await resultIdsFor(db.query, { sourceId: 's1', itemKeys: KEYS })
  assert.deepEqual(ids.sort(), ['itm_1', 'itm_2', 'itm_3'], 'no duplicate result ids after resume')
})

test('a failed write rolls back and leaves the item resumable, not done', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  db.setFailNextWrite(true)

  await assert.rejects(
    commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', write: async () => ['itm_x'] }),
    /simulated write failure/)

  assert.equal(db.log.at(-1), 'rollback', 'a failed item must ROLLBACK, not COMMIT')
  db.setFailNextWrite(false)

  const after = await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  assert.ok(after.pending.includes('hub/a'), 'the item that failed is retried')
})

test('write throwing rolls back before the done row is written', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  await assert.rejects(
    commitWorkItem(db.query, {
      sourceId: 's1', itemKey: 'hub/a',
      write: async () => { throw new Error('model returned garbage') },
    }), /model returned garbage/)
  assert.equal(db.items.get('s1::hub/a').status, 'pending', 'never marked done')
})

test('a changed plan fingerprint refuses rather than silently skipping', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', write: async () => ['itm_1'] })

  await assert.rejects(
    planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: 'fingerprint-2' }),
    (e: any) => e instanceof PlanFingerprintMismatch)
})

test('force discards the old plan and re-runs everything', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', write: async () => ['itm_1'] })

  const forced = await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: 'fingerprint-2', force: true })
  assert.deepEqual(forced.pending, KEYS, 'everything is pending again')
  assert.deepEqual(forced.alreadyDone, [])
})

test('submitted items are discoverable by the sweep without knowing the source id', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  await markSubmitted(db.query, { sourceId: 's1', itemKeys: ['hub/a', 'hub/b'], jobRef: 'job_123' })

  const open = await openJobs(db.query)
  assert.equal(open.length, 1)
  assert.equal(open[0].jobRef, 'job_123')
  assert.deepEqual(open[0].itemKeys.sort(), ['hub/a', 'hub/b'])
})

test('failWorkItem is not terminal for the run: the item retries on the next resume', async () => {
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  await failWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', error: 'provider 500' })

  assert.equal(db.items.get('s1::hub/a').status, 'failed')
  const resumed = await planRun(db.query, { sourceId: 's1', keys: KEYS, fingerprint: FP })
  assert.ok(resumed.pending.includes('hub/a'))
})
