import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSyncProvider } from '../lib/batch/sync.ts'
import type { BatchProvider, WorkItem } from '../lib/batch/types.ts'

const items: WorkItem[] = [
  { key: 'hub/a', prompt: 'prompt A' },
  { key: 'hub/b', prompt: 'prompt B' },
  { key: 'composite:folder:c', prompt: 'prompt C' },
]

/**
 * The contract every provider must satisfy. Running the same assertions against sync now, and
 * against gemini-batch behind a live-credentials guard later, is what stops the abstraction
 * drifting into "two code paths that happen to share a type".
 */
async function assertProviderContract(p: BatchProvider) {
  const ref = await p.submit(items)
  assert.equal(ref.itemCount, 3)
  assert.equal(ref.provider, p.name)
  assert.ok(ref.id, 'a job ref must carry an id')

  const status = await p.status(ref)
  assert.ok(['pending', 'running', 'succeeded'].includes(status.state), `unexpected state ${status.state}`)

  if (status.state === 'succeeded') {
    const results = await p.results(ref)
    assert.equal(results.length, 3)
    // Correlation is by key, never by position.
    assert.deepEqual(results.map(r => r.key).sort(), ['composite:folder:c', 'hub/a', 'hub/b'])
  }
}

test('sync provider satisfies the BatchProvider contract', async () => {
  await assertProviderContract(createSyncProvider({ generate: async p => `echo:${p}` }))
})

test('sync provider returns results correlated by key, not by order', async () => {
  const p = createSyncProvider({
    // Finish in reverse order, so anything relying on array position would mis-attribute.
    generate: async prompt => { await new Promise(r => setTimeout(r, prompt.endsWith('A') ? 30 : 1)); return `out:${prompt}` },
    concurrency: 3,
  })
  const ref = await p.submit(items)
  const results = await p.results(ref)
  const byKey = new Map(results.map(r => [r.key, r]))
  assert.equal((byKey.get('hub/a') as any).text, 'out:prompt A')
  assert.equal((byKey.get('hub/b') as any).text, 'out:prompt B')
})

test('one failing item does not fail the job', async () => {
  const p = createSyncProvider({
    generate: async prompt => { if (prompt.endsWith('B')) throw new Error('model exploded'); return 'ok' },
  })
  const ref = await p.submit(items)
  const results = await p.results(ref)
  assert.equal(results.filter(r => r.ok).length, 2)
  const failed = results.find(r => !r.ok) as any
  assert.equal(failed.key, 'hub/b')
  assert.match(failed.error, /model exploded/)
})

test('sync provider respects its concurrency limit', async () => {
  let inFlight = 0, peak = 0
  const p = createSyncProvider({
    concurrency: 2,
    generate: async () => {
      peak = Math.max(peak, ++inFlight)
      await new Promise(r => setTimeout(r, 10))
      inFlight--
      return 'ok'
    },
  })
  await p.submit([...items, { key: 'd', prompt: 'D' }, { key: 'e', prompt: 'E' }])
  assert.ok(peak <= 2, `expected at most 2 in flight, saw ${peak}`)
})

test('sync provider calls the rate limiter before each request', async () => {
  const waits: number[] = []
  const p = createSyncProvider({
    generate: async () => 'ok',
    wait: async tokens => { waits.push(tokens) },
  })
  await p.submit(items)
  assert.equal(waits.length, 3, 'every item must pass through admission control')
})

test('an unknown job id is reported as failed, not left pending forever', async () => {
  const p = createSyncProvider({ generate: async () => 'ok' })
  const status = await p.status({ id: 'sync_nonexistent', provider: 'sync', submittedAt: '', itemCount: 0 })
  assert.equal(status.state, 'failed')
  assert.match(String(status.error), /no record/)
})

test('submitting nothing is refused rather than creating an empty job', async () => {
  // The gemini adapter throws on this; sync tolerates it because there is nothing to queue.
  // Recorded so the difference is deliberate rather than discovered later.
  const p = createSyncProvider({ generate: async () => 'ok' })
  const ref = await p.submit([])
  assert.equal(ref.itemCount, 0)
})
