// Covers scripts/lib/branch-agreement.mjs -- the pure branch-id extraction and comparison behind
// scripts/check-isolation.mjs's bucket/function-URL agreement check (added 6 Sep 2026 after
// scripts/make-vault-env.mjs left AWS_ENDPOINT_URL_S3 pointed at the PILOT's bucket -- see
// docs/architecture/vault-branch-isolation.md "gotcha 2"). No network, no env: real hostname
// shapes only.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractBranchId,
  branchIdsAgree,
  bucketFunctionAgreementFailure,
  appendFailure,
  VAULT_BRANCH_ID,
} from '../scripts/lib/branch-agreement.mjs'

const PILOT_BRANCH_ID = 'br-some-other-pilot-branch' // stand-in only -- the real pilot id is out of scope, see AGENTS.md

const FUNCTION_URL = 'https://br-delicate-bar-axurxl93-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/process'
const STORAGE_URL = 'https://br-delicate-bar-axurxl93.storage.c-4.us-east-2.aws.neon.tech'

test('extractBranchId: strips the known "-contentprocessor" suffix off the function hostname', () => {
  assert.equal(extractBranchId(FUNCTION_URL, { functionName: 'contentprocessor' }), 'br-delicate-bar-axurxl93')
})

test('extractBranchId: storage hostname has no suffix to strip -- first label is the branch id', () => {
  assert.equal(extractBranchId(STORAGE_URL), 'br-delicate-bar-axurxl93')
})

test('extractBranchId: a differently-named function does not get mis-stripped', () => {
  const url = 'https://br-delicate-bar-axurxl93-someotherfunction.compute.c-4.us-east-2.aws.neon.tech/process'
  // functionName is 'contentprocessor', which is not this host's suffix -- the whole label comes
  // back unchanged rather than a guessed branch id. That is the safe direction: it will fail to
  // agree with the real storage branch id rather than silently agreeing on the wrong thing.
  assert.equal(extractBranchId(url, { functionName: 'contentprocessor' }), 'br-delicate-bar-axurxl93-someotherfunction')
})

test('extractBranchId: branch id itself contains hyphens and survives intact', () => {
  const id = extractBranchId(STORAGE_URL)
  assert.equal(id?.includes('-'), true)
  assert.equal(id, 'br-delicate-bar-axurxl93')
})

test('extractBranchId: undefined input is a graceful null, not a throw', () => {
  assert.equal(extractBranchId(undefined), null)
})

test('extractBranchId: unparseable URL string is a graceful null', () => {
  assert.equal(extractBranchId('not a url'), null)
})

test('extractBranchId: empty string is a graceful null', () => {
  assert.equal(extractBranchId(''), null)
})

test('branchIdsAgree: true when both sides extract the same id', () => {
  const a = extractBranchId(FUNCTION_URL, { functionName: 'contentprocessor' })
  const b = extractBranchId(STORAGE_URL)
  assert.equal(branchIdsAgree(a, b), true)
})

test('branchIdsAgree: false when the two branches genuinely differ (the 6 Sep incident shape)', () => {
  const pilotStorage = extractBranchId('https://main-abc123.storage.c-4.us-east-2.aws.neon.tech')
  const vaultFunction = extractBranchId(FUNCTION_URL, { functionName: 'contentprocessor' })
  assert.equal(branchIdsAgree(vaultFunction, pilotStorage), false)
})

test('branchIdsAgree: false, not a throw, when either side is null', () => {
  assert.equal(branchIdsAgree(null, 'br-delicate-bar-axurxl93'), false)
  assert.equal(branchIdsAgree('br-delicate-bar-axurxl93', null), false)
  assert.equal(branchIdsAgree(null, null), false)
})

test('VAULT_BRANCH_ID matches the id actually extracted from the live vault hostnames', () => {
  assert.equal(VAULT_BRANCH_ID, extractBranchId(STORAGE_URL))
  assert.equal(VAULT_BRANCH_ID, extractBranchId(FUNCTION_URL, { functionName: 'contentprocessor' }))
})

// --- bucketFunctionAgreementFailure --------------------------------------------------------
// The decision logic behind check-isolation.mjs's bucket/function agreement check, covering the
// skip-to-fail promotion, the VAULT_BRANCH_ID comparison, and (new) the pilot-line mirror case.

test('bucketFunctionAgreementFailure: a skip is null (not a fail) off the vault line', () => {
  assert.equal(bucketFunctionAgreementFailure(false, null, null, ['CONTENTPROCESSOR_URL is unset', 'AWS_ENDPOINT_URL_S3 is unset']), null)
})

test('bucketFunctionAgreementFailure: a skip is PROMOTED to a hard fail on the vault line', () => {
  const result = bucketFunctionAgreementFailure(true, null, VAULT_BRANCH_ID, ['CONTENTPROCESSOR_URL is unset'])
  assert.ok(result)
  assert.match(result, /vault line/i)
  assert.match(result, /24 Aug 2026/)
})

test('bucketFunctionAgreementFailure: genuinely different ids fail on every line', () => {
  const onVault = bucketFunctionAgreementFailure(true, VAULT_BRANCH_ID, PILOT_BRANCH_ID, [])
  const onPilot = bucketFunctionAgreementFailure(false, VAULT_BRANCH_ID, PILOT_BRANCH_ID, [])
  assert.ok(onVault)
  assert.ok(onPilot)
  assert.match(onVault, /DIFFERENT Neon branches/)
})

test('bucketFunctionAgreementFailure: vault line agreeing on the wrong (non-vault) branch id fails', () => {
  const result = bucketFunctionAgreementFailure(true, PILOT_BRANCH_ID, PILOT_BRANCH_ID, [])
  assert.ok(result)
  assert.match(result, /not the known vault branch/)
})

test('bucketFunctionAgreementFailure: vault line agreeing on VAULT_BRANCH_ID passes', () => {
  assert.equal(bucketFunctionAgreementFailure(true, VAULT_BRANCH_ID, VAULT_BRANCH_ID, []), null)
})

test('bucketFunctionAgreementFailure: pilot/unclassified line agreeing on a non-vault id passes', () => {
  assert.equal(bucketFunctionAgreementFailure(false, PILOT_BRANCH_ID, PILOT_BRANCH_ID, []), null)
})

test('Fix (6 Sep 2026): pilot/unclassified line agreeing AT the vault branch id is a hard fail', () => {
  // This is the false-pass this fix closes: before it, isVaultLine=false skipped the
  // VAULT_BRANCH_ID comparison entirely, so agreeing at exactly the vault id printed "(agree)"
  // and exited 0 -- a pilot upload would be processed into vault-dev while the `sources` row
  // stayed on main, silent on both sides.
  const result = bucketFunctionAgreementFailure(false, VAULT_BRANCH_ID, VAULT_BRANCH_ID, [])
  assert.ok(result)
  assert.match(result, /VAULT line's function and bucket/)
  assert.match(result, /vault-dev/)
})

// --- appendFailure --------------------------------------------------------------------------
// The fail-accumulation glue: independent failures are combined into one report rather than the
// first one winning and hiding the rest.

test('appendFailure: null existing, no addition -> null', () => {
  assert.equal(appendFailure(null, null), null)
})

test('appendFailure: null existing, real addition -> just the addition', () => {
  assert.equal(appendFailure(null, 'first problem'), 'first problem')
})

test('appendFailure: real existing, falsy addition -> existing is untouched', () => {
  assert.equal(appendFailure('first problem', null), 'first problem')
})

test('appendFailure: both real -> joined with a blank line, nothing dropped', () => {
  const combined = appendFailure('first problem', 'second problem')
  assert.ok(combined)
  assert.match(combined, /first problem/)
  assert.match(combined, /second problem/)
  assert.equal(combined, 'first problem\n\nsecond problem')
})
