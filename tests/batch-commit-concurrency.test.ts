import { test } from 'node:test'
import assert from 'node:assert/strict'
import { commitWorkItem, type Query } from '../lib/batch/store.ts'

/**
 * Extracts the actual status predicate from the claim statement's WHERE clause and evaluates it
 * against the row's real status, instead of hardcoding a guess at what the guard says. This is
 * the difference between a test that verifies `commitWorkItem`'s SQL and one that just restates
 * `status === 'done'` in JavaScript next to it: change the production guard to `status =
 * 'submitted'` and THIS function's answer changes with it, because it reads the query text.
 */
function matchesStatusGuard(q: string, currentStatus: string): boolean {
  const whereClause = q.slice(q.indexOf(' where '))
  const m = whereClause.match(/status\s*(<>|=)\s*'(\w+)'/)
  if (!m) throw new Error(`fakeDb: claim query missing a status guard in its WHERE clause: ${q}`)
  const [, op, value] = m
  return op === '<>' ? currentStatus !== value : currentStatus === value
}

/**
 * A fake Postgres that actually models the property this fix depends on: a conditional
 * `UPDATE ... WHERE status <> 'done' RETURNING` takes a real row lock, so a SECOND, OVERLAPPING
 * transaction issuing the same statement for the same row BLOCKS until the first transaction
 * commits or rolls back, then re-evaluates the WHERE clause against the now-committed row.
 *
 * Each call to `makeConnection` is a separate simulated connection/transaction context (its own
 * held-lock bookkeeping), sharing one underlying `items` map and one `locks` map -- mirroring
 * two real Postgres connections racing over the same table row.
 */
function fakeDb() {
  const items = new Map<string, { status: string; result_ids: string[]; error: string | null; attempts: number; _preClaim?: string }>()
  // key -> a promise that resolves when the current holder releases the row.
  const locks = new Map<string, Promise<void>>()
  const log: string[] = []

  function seed(sourceId: string, itemKey: string, status: string) {
    items.set(`${sourceId}::${itemKey}`, { status, result_ids: [], error: null, attempts: 0 })
  }

  function makeConnection(name: string): Query {
    let heldKey: string | null = null
    let release: (() => void) | null = null

    const query: Query = async (sql, params = []) => {
      const q = sql.trim().replace(/\s+/g, ' ').toLowerCase()
      log.push(`${name}: ${q.slice(0, 55)}`)

      if (q === 'begin') return { rows: [] }

      if (q === 'commit') {
        if (release) { release(); release = null }
        heldKey = null
        return { rows: [] }
      }

      if (q === 'rollback') {
        if (heldKey) {
          const it = items.get(heldKey)
          if (it && it._preClaim !== undefined) {
            it.status = it._preClaim
            delete it._preClaim
          }
        }
        if (release) { release(); release = null }
        heldKey = null
        return { rows: [] }
      }

      // The claim: same statement shape commitWorkItem issues first, inside BEGIN.
      if (q.startsWith("update generation_work_items set status = 'done', updated_at")) {
        const key = `${params[0]}::${params[1]}`
        // Block until nobody else holds this row -- the row-lock simulation.
        while (locks.has(key)) {
          await locks.get(key)
        }
        let releaseFn!: () => void
        const p = new Promise<void>(res => { releaseFn = res })
        locks.set(key, p)
        release = () => { locks.delete(key); releaseFn() }
        heldKey = key

        const it = items.get(key)
        if (!it || !matchesStatusGuard(q, it.status)) {
          return { rows: [] } // lost the race, or nothing to claim
        }
        it._preClaim = it.status
        it.status = 'done'
        return { rows: [{ item_key: params[1] }] }
      }

      // The finalize: only reached after a successful claim.
      if (q.startsWith('update generation_work_items set result_ids')) {
        const key = `${params[0]}::${params[1]}`
        const it = items.get(key)!
        Object.assign(it, {
          result_ids: JSON.parse(params[2] as string),
          error: null,
          attempts: it.attempts + 1,
        })
        delete it._preClaim
        return { rows: [] }
      }

      throw new Error(`fakeDb: unhandled query: ${q}`)
    }

    return query
  }

  return { items, log, seed, makeConnection }
}

test('two concurrent commits of the same item: content written exactly once, both callers exit cleanly', async () => {
  const db = fakeDb()
  db.seed('s1', 'hub/a', 'submitted')

  const writeCalls: string[] = []

  const first = commitWorkItem(db.makeConnection('conn1'), {
    sourceId: 's1', itemKey: 'hub/a',
    write: async () => {
      // Yield so the second call's claim genuinely arrives mid-flight, before this
      // transaction commits -- not merely after it, which would be the easy case.
      await new Promise(r => setTimeout(r, 5))
      writeCalls.push('conn1')
      return ['itm_from_conn1']
    },
  })

  const second = commitWorkItem(db.makeConnection('conn2'), {
    sourceId: 's1', itemKey: 'hub/a',
    write: async () => {
      writeCalls.push('conn2')
      return ['itm_from_conn2']
    },
  })

  const [r1, r2] = await Promise.all([first, second])

  assert.equal(writeCalls.length, 1, 'write() must run exactly once, not twice')
  assert.deepEqual(writeCalls, ['conn1'], 'the call that claimed first is the one that wrote')

  // Exactly one of the two callers claimed; the other lost cleanly (no throw, above).
  const claimedCount = [r1.claimed, r2.claimed].filter(Boolean).length
  assert.equal(claimedCount, 1, 'exactly one caller claims the item')
  const winner = r1.claimed ? r1 : r2
  const loser = r1.claimed ? r2 : r1
  assert.deepEqual(winner.resultIds, ['itm_from_conn1'])
  assert.deepEqual(loser.resultIds, [], 'the losing caller reports no results of its own')

  const final = db.items.get('s1::hub/a')!
  assert.equal(final.status, 'done')
  assert.deepEqual(final.result_ids, ['itm_from_conn1'], 'the DB holds the winner\'s results only')
})

test('a failed write is not left as done, and a later commit can retry it', async () => {
  const db = fakeDb()
  db.seed('s1', 'hub/a', 'submitted')

  await assert.rejects(
    commitWorkItem(db.makeConnection('conn1'), {
      sourceId: 's1', itemKey: 'hub/a',
      write: async () => { throw new Error('model returned garbage') },
    }),
    /model returned garbage/
  )

  const afterFailure = db.items.get('s1::hub/a')!
  assert.equal(afterFailure.status, 'submitted', 'the claim must roll back along with the write')

  // A later, sequential retry succeeds normally.
  const retry = await commitWorkItem(db.makeConnection('conn2'), {
    sourceId: 's1', itemKey: 'hub/a',
    write: async () => ['itm_retry'],
  })
  assert.equal(retry.claimed, true)
  assert.deepEqual(retry.resultIds, ['itm_retry'])
  assert.equal(db.items.get('s1::hub/a')!.status, 'done')
})

test('the claim guard admits pending (the sync path) and submitted, but rejects done', async () => {
  // This is the test that actually pins the SQL predicate, not a JS restatement of it: it goes
  // through the real commitWorkItem -> real query string -> matchesStatusGuard(q, ...) path, so
  // changing the production guard from `status <> 'done'` to `status = 'submitted'` (the exact
  // alternative the docstring in lib/batch/store.ts argues against) makes the 'pending' case
  // below fail, because the sync generation path commits 'pending' items directly and would
  // silently skip all of them under that guard.
  const db = fakeDb()
  db.seed('s1', 'pending-item', 'pending')
  db.seed('s1', 'submitted-item', 'submitted')
  db.seed('s1', 'done-item', 'done')

  const pending = await commitWorkItem(db.makeConnection('conn1'), {
    sourceId: 's1', itemKey: 'pending-item', write: async () => ['itm_pending'],
  })
  assert.equal(pending.claimed, true, 'a pending item (the sync generation path) must be claimable')

  const submitted = await commitWorkItem(db.makeConnection('conn2'), {
    sourceId: 's1', itemKey: 'submitted-item', write: async () => ['itm_submitted'],
  })
  assert.equal(submitted.claimed, true, 'a submitted item (the batch path) must be claimable')

  const done = await commitWorkItem(db.makeConnection('conn3'), {
    sourceId: 's1', itemKey: 'done-item', write: async () => ['itm_done'],
  })
  assert.equal(done.claimed, false, 'an already-done item must not be claimed again')
})

test('a sequential second commit of an already-done item is a clean no-op', async () => {
  const db = fakeDb()
  db.seed('s1', 'hub/a', 'submitted')

  const first = await commitWorkItem(db.makeConnection('conn1'), {
    sourceId: 's1', itemKey: 'hub/a',
    write: async () => ['itm_1'],
  })
  assert.equal(first.claimed, true)

  let secondWriteCalled = false
  const second = await commitWorkItem(db.makeConnection('conn2'), {
    sourceId: 's1', itemKey: 'hub/a',
    write: async () => { secondWriteCalled = true; return ['itm_2'] },
  })

  assert.equal(second.claimed, false, 'already done -- nothing to claim')
  assert.deepEqual(second.resultIds, [])
  assert.equal(secondWriteCalled, false, 'write() must not run for an already-done item')
  assert.deepEqual(db.items.get('s1::hub/a')!.result_ids, ['itm_1'], 'the original result is untouched')
})
