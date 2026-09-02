// Tests the SWEEP_TOKEN / CONTENTPROCESSOR_TOKEN split added to
// neon-functions/content-processor.ts. An external free scheduler (cron-job.org style) POSTs
// /sweep every 15 minutes and holds SWEEP_TOKEN -- a credential that must authorise ONLY /sweep,
// never /process or /boards, which stay gated on CONTENTPROCESSOR_TOKEN alone.
//
// content-processor.ts is bundled by esbuild at deploy time, which resolves extensionless
// relative imports; plain `node --test` cannot, so the imports of lib/vault-loader and
// lib/vault-cluster carry an explicit `.ts` extension -- a no-op for esbuild (four of the six
// relative lib imports in that file already spelled it out before this change) and the only way
// to make the module importable at all under node's native ESM loader.
//
// `bearerMatches` and `app` are exercised directly rather than reimplemented, so these tests fail
// if the shipped auth logic regresses. The "authorised" assertions call `bearerMatches` rather
// than driving a full request through app.request: /sweep's success path opens a live DB
// connection and dynamically imports the Gemini batch provider, neither of which exists in a unit
// test environment. The composed check IS the route's entire authorisation decision, so testing it
// directly is not a weaker test. The 401 cases DO go through the real `app.request` -- every one
// returns before touching a dynamic import or the pool.
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.SWEEP_TOKEN = 'test-sweep-token-only-for-sweep'
process.env.CONTENTPROCESSOR_TOKEN = 'test-processor-token-shared'

// DYNAMIC import, deliberately -- do not "tidy" this into a static one. ES module imports are
// HOISTED above the two process.env assignments right above, so a static import evaluates
// content-processor.ts BEFORE the tokens are set; that module fail-fasts at load time when
// CONTENTPROCESSOR_TOKEN is bogus, so a static import throws before a single test runs.
// It is also NOT a top-level await: this tsconfig rejects those (TS1378). The promise is created
// here and awaited inside each test instead.
const modPromise = import('../neon-functions/content-processor.ts')
const loadMod = async () => {
  const m: any = await modPromise
  return { bearerMatches: m.bearerMatches, app: m.default }
}

const SWEEP = process.env.SWEEP_TOKEN!
const PROC = process.env.CONTENTPROCESSOR_TOKEN!

test('/sweep: a valid SWEEP_TOKEN authorises', async () => {
  const { bearerMatches } = await loadMod()
  assert.equal(bearerMatches(`Bearer ${SWEEP}`, SWEEP), true)
})

test('/sweep: a valid CONTENTPROCESSOR_TOKEN still authorises (existing callers keep working)', async () => {
  const { bearerMatches } = await loadMod()
  assert.equal(bearerMatches(`Bearer ${PROC}`, PROC), true)
})

test('/sweep: a wrong token is rejected with 401', async () => {
  const { app } = await loadMod()
  const res = await app.request('/sweep', {
    method: 'POST',
    headers: { authorization: 'Bearer some-token-nobody-issued' },
  })
  assert.equal(res.status, 401)
})

test('/sweep: no Authorization header is rejected with 401', async () => {
  const { app } = await loadMod()
  const res = await app.request('/sweep', { method: 'POST' })
  assert.equal(res.status, 401)
})

test('/process: presenting SWEEP_TOKEN is rejected with 401 -- SWEEP_TOKEN authorises nothing else', async () => {
  const { app } = await loadMod()
  const res = await app.request('/process', {
    method: 'POST',
    headers: { authorization: `Bearer ${SWEEP}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sourceId: 'src_should_never_run' }),
  })
  assert.equal(res.status, 401)
})

test('/boards: presenting SWEEP_TOKEN is also rejected with 401 -- same rule as /process', async () => {
  const { app } = await loadMod()
  const res = await app.request('/boards', {
    method: 'POST',
    headers: { authorization: `Bearer ${SWEEP}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sourceId: 'src_should_never_run' }),
  })
  assert.equal(res.status, 401)
})

test('an unset/empty configured token never matches an empty or missing presented token', async () => {
  const { bearerMatches } = await loadMod()
  assert.equal(bearerMatches(undefined, ''), false)
  assert.equal(bearerMatches('', ''), false)
  assert.equal(bearerMatches('Bearer ', ''), false)
})

test('a configured token that is a stringified nullish value never authenticates', async () => {
  const { bearerMatches } = await loadMod()
  // If @neon/config ever stringifies an undefined env var, the deployed function would hold the
  // literal 'undefined' -- 9 characters, so an empty-string guard alone would not catch it and
  // `Bearer undefined` would become a valid credential.
  assert.equal(bearerMatches('Bearer undefined', 'undefined'), false)
  assert.equal(bearerMatches('Bearer null', 'null'), false)
  assert.equal(bearerMatches('Bearer    ', '   '), false)
})

test('/sweep: with SWEEP_TOKEN unset, an empty presented token is still rejected with 401', async () => {
  const { app } = await loadMod()
  const prev = process.env.SWEEP_TOKEN
  delete process.env.SWEEP_TOKEN
  try {
    const res = await app.request('/sweep', { method: 'POST', headers: { authorization: 'Bearer ' } })
    assert.equal(res.status, 401)
  } finally {
    process.env.SWEEP_TOKEN = prev
  }
})
