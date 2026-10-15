import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('..', import.meta.url))
const releasesSource = readFileSync(path.join(root, 'lib/content/releases.ts'), 'utf8').replace(/\r\n/g, '\n')
const policySource = releasesSource.match(/const ARCHIVABLE_RELEASE_STATUSES[\s\S]*?\n}\n/)?.[0]
assert.ok(policySource, 'production archive policy must be present')
const compiledPolicy = ts.transpileModule(policySource, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const policyModulePromise = import(`data:text/javascript;base64,${Buffer.from(compiledPolicy).toString('base64')}`)

const base = {
  status: 'review',
  isActive: false,
  isArchived: false,
  hasPendingRun: false,
  hasActiveLease: false,
}
async function policy() {
  const policyModule = await policyModulePromise
  return policyModule.canArchiveRelease as (input: typeof base) => boolean
}

test('archive policy allows only inactive terminal release states', async () => {
  const canArchiveRelease = await policy()
  for (const status of ['review', 'ready', 'failed', 'retired']) {
    assert.equal(canArchiveRelease({ ...base, status }), true, status)
  }
  for (const status of ['candidate', 'generating']) {
    assert.equal(canArchiveRelease({ ...base, status }), false, status)
  }
})

test('archive policy keeps active and already-archived releases out of the archive action', async () => {
  const canArchiveRelease = await policy()
  assert.equal(canArchiveRelease({ ...base, isActive: true }), false)
  assert.equal(canArchiveRelease({ ...base, isArchived: true }), false)
})

test('archive policy keeps queued/running or actively leased work visible', async () => {
  const canArchiveRelease = await policy()
  assert.equal(canArchiveRelease({ ...base, hasPendingRun: true }), false)
  assert.equal(canArchiveRelease({ ...base, hasActiveLease: true }), false)
  assert.equal(canArchiveRelease({ ...base, hasPendingRun: true, hasActiveLease: true }), false)
})
