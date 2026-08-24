#!/usr/bin/env node
// Builds the vault worktree's .env.local from the pilot's, swapping only the four
// variables that must differ. Run it yourself -- it shells out to `neonctl`, which
// is blocked for Claude Code:
//
//   node scripts/make-vault-env.mjs [--branch vault-dev] [--force]
//
// It never prints a credential. Secrets go file -> file and CLI -> file; nothing
// is echoed to the terminal beyond hostnames.
//
// Why a script: hand-editing four variables across two files is exactly the kind of
// step that silently half-works, and the permission classifier (correctly) stops
// Claude Code copying secrets between files. See
// docs/architecture/vault-branch-isolation.md §3.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const branch = args.includes('--branch') ? args[args.indexOf('--branch') + 1] : 'vault-dev';
const force = args.includes('--force');

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcEnv = path.join(repoRoot, '.env.local');
const destDir = path.resolve(repoRoot, '..', 'Gamification-vault');
const destEnv = path.join(destDir, '.env.local');

if (!fs.existsSync(srcEnv)) throw new Error(`no pilot env at ${srcEnv}`);
if (!fs.existsSync(destDir)) throw new Error(`no vault worktree at ${destDir} -- run: git worktree add "../Gamification-vault" feat/vault-ingestion`);
if (fs.existsSync(destEnv) && !force) throw new Error(`${destEnv} already exists. Re-run with --force to overwrite.`);

function connString(pooled) {
  const a = ['neonctl', 'connection-string', branch, '--output', 'json'];
  if (pooled) a.push('--pooled');
  // Call npx.cmd directly on Windows rather than `shell: true`. With a shell, args are
  // concatenated and not escaped (DEP0190) -- harmless for these fixed args, but the
  // habit is the problem, and a branch name is user input.
  const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const raw = execFileSync(bin, a, { encoding: 'utf8' }).trim();
  // --output json may return a bare string, {"connection_string":...} or {"uri":...}
  try {
    const p = JSON.parse(raw);
    const v = typeof p === 'string' ? p : (p.connection_string ?? p.uri ?? p.connectionUri);
    if (!v) throw new Error('unrecognised JSON shape');
    return v.trim();
  } catch {
    const m = raw.match(/postgres(?:ql)?:\/\/\S+/);
    if (!m) throw new Error(`could not parse a connection string out of neonctl output for --pooled=${pooled}`);
    return m[0];
  }
}

const pooled = connString(true);
const direct = connString(false);

const OVERRIDES = {
  DATABASE_URL: pooled,
  DATABASE_URL_UNPOOLED: direct,
  NEON_BRANCH: branch,
  // The vault line must not share the pilot's compute function: `neonctl deploy`
  // replaces the one production calls. Local by default until a second one exists.
  CONTENTPROCESSOR_URL: 'http://localhost:4000/process',
};

const seen = new Set();
const out = fs.readFileSync(srcEnv, 'utf8').split(/\r?\n/).map(line => {
  const m = line.match(/^([A-Z0-9_]+)=/);
  if (!m || !(m[1] in OVERRIDES)) return line;
  seen.add(m[1]);
  return `${m[1]}=${OVERRIDES[m[1]]}`;
});
for (const [k, v] of Object.entries(OVERRIDES)) if (!seen.has(k)) out.push(`${k}=${v}`);

fs.writeFileSync(destEnv, out.join('\n'), { mode: 0o600 });

const host = u => { try { return new URL(u).hostname; } catch { return '(unparseable)'; } };
console.log(`wrote ${destEnv}`);
console.log(`  NEON_BRANCH           = ${branch}`);
console.log(`  DATABASE_URL          -> ${host(pooled)}`);
console.log(`  DATABASE_URL_UNPOOLED -> ${host(direct)}`);
console.log(`  CONTENTPROCESSOR_URL  = ${OVERRIDES.CONTENTPROCESSOR_URL}`);
console.log(`
!! NOT FINISHED. This script seeds the NON-Neon secrets (SESSION_SECRET,
!! CONTENTPROCESSOR_TOKEN, GEMINI_*) that Neon cannot supply, and swaps the Postgres
!! URLs so the file is usable immediately. It does NOT set every branch-scoped
!! variable -- on 24 Aug 2026 it left AWS_ENDPOINT_URL_S3 pointing at the PILOT's
!! bucket, because it hand-enumerated four variables and Neon's branch-scoped set is
!! larger than that and will grow. Do not extend the list; let Neon own it:
!!
!!   npx neon deploy --env .env.local     (or: npx neon env pull)
!!
!! That rewrites DATABASE_URL, DATABASE_URL_UNPOOLED, NEON_BRANCH and every AWS_*
!! for the branch pinned in .neon, authoritatively. Pin .neon FIRST.`);
console.log(`
Then verify, from inside Gamification-vault:`);
console.log(`  node --env-file=.env.local scripts/check-isolation.mjs            # must PASS`);
console.log(`  node --env-file="../Gamification/.env.local" scripts/check-isolation.mjs   # must FAIL`);
console.log(`If the second does not fail, the guard proves nothing.`);
