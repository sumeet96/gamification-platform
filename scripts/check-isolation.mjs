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

const PILOT_BRANCHES = ['main', 'business-gamification'];
const PILOT_DB = 'main'; // the Neon branch the pilot uses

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

if (fail) {
  console.error(`\nISOLATION CHECK FAILED\n  ${fail}\n`);
  process.exit(1);
}

console.log(`\nOK — ${isVaultLine ? 'vault' : isPilotLine ? 'pilot' : 'unclassified'} line, database matches.`);
