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
  // This fakeDb is single-connection (unlike tests/batch-commit-concurrency.test.ts, which
  // models overlapping transactions on purpose): one pending claim at a time is enough to
  // exercise rollback-undoes-the-claim for these sequential tests.
  let pendingClaimKey: string | null = null

  const k = (s: string, i: string) => `${s}::${i}`

  const query: Query = async (sql, params = []) => {
    const q = sql.trim().replace(/\s+/g, ' ').toLowerCase()
    log.push(q.slice(0, 40))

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
    if (q.startsWith("update generation_work_items set status = 'done', updated_at")) {
      // The claim step: commitWorkItem's first statement, issued before write() runs.
      const key = k(params[0] as string, params[1] as string)
      const it = items.get(key)
      if (!it || !matchesStatusGuard(q, it.status)) return { rows: [] } // nothing to claim
      it._preClaim = it.status
      it.status = 'done'
      pendingClaimKey = key
      return { rows: [{ item_key: params[1] }] }
    }
    if (q.startsWith('update generation_work_items set result_ids')) {
      // The finalize step: only reached after a successful claim, once write() has resolved.
      if (failNextWrite) throw new Error('simulated write failure')
      const it = items.get(k(params[0] as string, params[1] as string))
      Object.assign(it, { result_ids: JSON.parse(params[2] as string), error: null, attempts: it.attempts + 1 })
      delete it._preClaim
      pendingClaimKey = null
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
      // With itemKeys: scoped to those keys. Without (params[1] undefined, the shape
      // resultIdsFor's --force caller now uses): every result_ids row for the source, whatever
      // key produced it -- see resultIdsFor's docstring for why that is the correct shape.
      const itemKeys = params[1] as string[] | undefined
      return {
        rows: [...items.values()].filter(
          r => r.source_id === params[0] && (!itemKeys || itemKeys.includes(r.item_key))),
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

test('a changed plan: scoping resultIdsFor to the NEW plan keys orphans the dropped key (the HIGH review bug); omitting itemKeys does not', async () => {
  // Reproduces HIGH review finding 1. The vault zip changes so old keys {hub/a, hub/b} become
  // {hub/a, hub/c} -- hub/b drops out of the new plan. Before this fix, ingest-vault.ts's --force
  // branch called `resultIdsFor(query, { sourceId, itemKeys: keys })` where `keys` is the NEW
  // plan's keys (['hub/a', 'hub/c']) -- hub/b is not among them, so its content_items are never
  // retired, and planRun's force branch (line 70) then deletes the generation_work_items row that
  // was the only record of hub/b's ids: orphaned forever, still serving to students.
  const db = fakeDb()
  await planRun(db.query, { sourceId: 's1', keys: ['hub/a', 'hub/b'], fingerprint: FP })
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/a', write: async () => ['itm_1'] })
  await commitWorkItem(db.query, { sourceId: 's1', itemKey: 'hub/b', write: async () => ['itm_2'] })

  const newPlanKeys = ['hub/a', 'hub/c'] // hub/b dropped, hub/c is new

  // The OLD call shape, still reachable through resultIdsFor's (still-supported) itemKeys param --
  // this is what MUST fail to demonstrate the bug this test guards against.
  const scopedToNewPlan = await resultIdsFor(db.query, { sourceId: 's1', itemKeys: newPlanKeys })
  assert.deepEqual(scopedToNewPlan.sort(), ['itm_1'],
    'demonstrates the bug: scoping to the new plan\'s keys silently drops hub/b\'s itm_2')

  // The FIXED call shape ingest-vault.ts now uses: no itemKeys at all.
  const everyResultForSource = await resultIdsFor(db.query, { sourceId: 's1' })
  assert.deepEqual(everyResultForSource.sort(), ['itm_1', 'itm_2'],
    'the fix: omitting itemKeys retires every id the source has ever produced, so a dropped key ' +
    'like hub/b cannot be orphaned by --force')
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
