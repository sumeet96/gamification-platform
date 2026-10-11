import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

// Invoke the actual exported finalizer without Next's request runtime.
const source = readFileSync(new URL('../app/api/connections/submit/route.ts', import.meta.url), 'utf8')
const start = source.indexOf('export async function finalizeConnectionsAttempt(')
const end = source.indexOf('export async function POST(', start)
assert.ok(start >= 0 && end > start)
const code = stripTypeScriptTypes("import { randomUUID } from 'node:crypto';\n" + source.slice(start, end))
const finalizerModule = import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
const input = { attemptId: 'a', studentId: 's', courseId: '8', nonce: 'n', progressVersion: 0 }

async function bound(behavior: Record<string, unknown> | undefined, terminalSource = 'client', previouslySolved?: boolean) {
  let result: unknown[] = []
  const { finalizeConnectionsAttempt } = await finalizerModule
  await finalizeConnectionsAttempt({ query: async (_sql: string, values: unknown[]) => { result = values; return [] } },
    { ...input, behavior, terminalSource, previouslySolved })
  return result.slice(7, 10)
}

test('previouslySolved passes boolean through parameter 11 to zero terminal points at birth', async () => {
  let result: unknown[] = []
  const { finalizeConnectionsAttempt } = await finalizerModule
  await finalizeConnectionsAttempt({ query: async (_sql: string, values: unknown[]) => { result = values; return [] } },
    { ...input, previouslySolved: true })
  assert.equal(result[10], true)
  await finalizeConnectionsAttempt({ query: async (_sql: string, values: unknown[]) => { result = values; return [] } },
    { ...input, previouslySolved: false })
  assert.equal(result[10], false)
})

test('actual finalizer preserves optional nonnegative int32 observations, including zero', async () => {
  assert.deepEqual(await bound({ complete: true, deselectCount: 3, shuffleCount: 0, timeTakenMs: 2147483647 }), [3, 0, 2147483647])
  assert.deepEqual(await bound(undefined), [null, null, null])
})

test('invalid observations remain unknown without blocking terminal finalization', async () => {
  for (const value of [-1, 1.5, NaN, Infinity, 2147483648, '3', true, {}]) {
    assert.deepEqual(await bound({ complete: true, deselectCount: value, shuffleCount: value, timeTakenMs: value }), [null, null, null])
  }
})

test('expiry cannot fabricate observations even when supplied by a caller', async () => {
  assert.deepEqual(await bound({ complete: true, deselectCount: 3, shuffleCount: 2, timeTakenMs: 1 }, 'expiry'), [null, null, null])
  assert.deepEqual(await bound({ complete: true, deselectCount: 3, shuffleCount: 2, timeTakenMs: 1 }, 'pagehide'), [3, 2, 1])
})

test('completion forwards browser observations and removes client authority over round totals', () => {
  const completion = source.slice(source.indexOf("// kind === 'complete'"))
  assert.match(completion, /behavior: \{ complete: body\.observations_complete, deselectCount: body\.deselect_count, shuffleCount: body\.shuffle_count, timeTakenMs: body\.time_taken_ms \}/)
  assert.doesNotMatch(completion, /body\.(boards_completed|round_net_before)/)
})

test('resumed and legacy clients keep incomplete observations unknown without suppressing completion', async () => {
  for (const complete of [false, undefined, null, 'true', 1]) {
    assert.deepEqual(await bound({ complete, deselectCount: 0, shuffleCount: 0, timeTakenMs: 100 }), [null, null, null])
  }
})
