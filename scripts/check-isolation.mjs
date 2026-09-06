#!/usr/bin/env node
// Refuses to let vault-line work point at the pilot's live database, and vice versa.
//
//   node --env-file=.env.local scripts/check-isolation.mjs     # pilot line
//   node --env-file=.env.vault scripts/check-isolation.mjs     # vault line
//
// Run this BEFORE any migration, any generation script, and before
// `npx neonctl deploy` or `npx vercel --prod`. Exits non-zero on a mismatch.
//
// Why this exists: a git branch isolates code, not data. The pilot line and the
// vault line share one Neon project, one compute function and one storage bucket
// unless they are pointed at different Neon BRANCHES. See
// docs/architecture/vault-branch-isolation.md.

import { execSync } from 'node:child_process';
import {
  extractBranchId,
  branchIdsAgree,
  bucketFunctionAgreementFailure,
  appendFailure,
  VAULT_BRANCH_ID,
} from './lib/branch-agreement.mjs';

const PILOT_BRANCHES = ['main', 'business-gamification'];
const PILOT_DB = 'main'; // the Neon branch the pilot uses
// VAULT_BRANCH_ID lives in ./lib/branch-agreement.mjs (verified 6 Sep 2026 against the live
// vault-dev branch) so the pure agreement logic and the constant it's checked against travel
// together and are unit-testable without this script's git/env side effects.

const gitBranch = execSync('git rev-parse --abbrev-ref HEAD', { encoding: 'utf8' }).trim();
const neonBranch = process.env.NEON_BRANCH ?? '(unset)';
const host = (() => {
  try { return new URL(process.env.DATABASE_URL ?? '').hostname; } catch { return '(unparseable)'; }
})();

const isVaultLine = /^(feat\/)?vault/.test(gitBranch);
const isPilotLine = PILOT_BRANCHES.includes(gitBranch);
const onPilotDb = neonBranch === PILOT_DB;

console.log(`git branch : ${gitBranch}`);
console.log(`neon branch: ${neonBranch}`);
console.log(`db host    : ${host}`);

let fail = null;

if (isVaultLine && onPilotDb) {
  fail = `Vault-line branch "${gitBranch}" is pointed at the PILOT database (Neon branch "${PILOT_DB}").
  Anything you run now writes into the corpus the pilot serves to students.
  Use the vault worktree's OWN .env.local (Neon branch "vault-dev"), not the pilot's.`;
} else if (isPilotLine && !onPilotDb) {
  fail = `Pilot branch "${gitBranch}" is pointed at Neon branch "${neonBranch}", not "${PILOT_DB}".
  A migration or generation run here would land in the wrong database.
  Use the pilot directory's OWN .env.local.`;
} else if (!isVaultLine && !isPilotLine) {
  console.log(`\nNOTE: "${gitBranch}" is neither a known pilot branch nor a vault branch.`);
  console.log('      No rule applies. Check by hand which database you mean to touch.');
}

// --- Bucket / function-URL agreement -------------------------------------------------------
// The incident this guards against (24 Aug 2026): scripts/make-vault-env.mjs hand-enumerated four
// variables to swap and missed AWS_ENDPOINT_URL_S3, leaving the vault line's bucket pointed at
// the PILOT's bucket -- a vault upload would have written an object into the pilot's storage.
// Both the compute function and the storage bucket are branch-scoped and their hostnames embed
// the Neon branch id (docs/architecture/vault-branch-isolation.md step 6); if the two disagree,
// one of them is pointed at the wrong branch and an upload would land in the OTHER line's bucket.
const functionUrl = process.env.CONTENTPROCESSOR_URL;
const storageUrl = process.env.AWS_ENDPOINT_URL_S3;
const functionBranchId = extractBranchId(functionUrl, { functionName: 'contentprocessor' });
const storageBranchId = extractBranchId(storageUrl);

const missing = [];
if (!functionUrl) missing.push('CONTENTPROCESSOR_URL is unset');
else if (functionBranchId === null) missing.push('CONTENTPROCESSOR_URL is unparseable');
if (!storageUrl) missing.push('AWS_ENDPOINT_URL_S3 is unset');
else if (storageBranchId === null) missing.push('AWS_ENDPOINT_URL_S3 is unparseable');

if (missing.length > 0) {
  // A skip is not a pass. On the pilot (or an unclassified) line we still just skip and move on
  // -- these two vars are legitimately unset in plenty of dev setups. On the vault line this is
  // exactly the check that would have caught the 24 Aug 2026 incident, so a skip there is promoted
  // to a hard failure rather than silently passing.
  console.log(`\nbucket/function check: SKIPPED (${missing.join(', ')})`);
} else if (branchIdsAgree(functionBranchId, storageBranchId)) {
  console.log(`bucket/function branch: "${functionBranchId}" (agree)`);
} else {
  console.log(`bucket/function branch: "${functionBranchId}" vs "${storageBranchId}" (MISMATCH)`);
}

// Decision logic lives in scripts/lib/branch-agreement.mjs so it is unit-testable without git/env
// side effects -- see bucketFunctionAgreementFailure's doc comment for the three outcomes,
// including the pilot/unclassified-line-pointed-at-vault case (Fix, 6 Sep 2026).
fail = appendFailure(fail, bucketFunctionAgreementFailure(isVaultLine, functionBranchId, storageBranchId, missing));

if (fail) {
  console.error(`\nISOLATION CHECK FAILED\n  ${fail}\n`);
  process.exit(1);
}

console.log(`\nOK — ${isVaultLine ? 'vault' : isPilotLine ? 'pilot' : 'unclassified'} line, database matches.`);
