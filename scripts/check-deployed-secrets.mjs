#!/usr/bin/env node
// Post-deploy guard: proves the DEPLOYED Neon function's bearer tokens actually work and are
// correctly scoped, by probing the live function over HTTP. Exists because on 6 Sep 2026 the
// deployed function's SWEEP_TOKEN did not match .env.local -- every static check passed, all 840
// tests passed, the commit was correct, and the credential was still dead in production.
// Registering the external cron scheduler (docs/architecture/vault-branch-isolation.md step 7)
// with it would have 401'd silently forever while batch jobs sat unprocessed. Static checks and
// `npm test` cannot catch this class of bug -- they never leave the process. This script does.
//
// Run:  node --env-file=.env.local scripts/check-deployed-secrets.mjs
//
// Run this after every `npx neon deploy`, per docs/architecture/vault-branch-isolation.md.
//
// !! THIS SCRIPT HAS A SIDE EFFECT !! A successful /sweep probe genuinely runs a sweep, which
// will ingest any pending batch job. This is acceptable -- the external scheduler runs it every
// 15 minutes anyway, and it is idempotent when nothing is pending (docs/architecture/vault-
// branch-isolation.md step 7's "safety" note) -- but it must not be a surprise to whoever runs
// this. The sweep's returned JSON counters are printed so the operator can see whether it did
// anything.
//
// SAFETY: this script NEVER sends CONTENTPROCESSOR_TOKEN to /process or /boards. That token IS
// authorised on those two routes, and a probe using it would trigger REAL content processing or
// board composition against whatever is currently pending -- not a drill. Every probe against
// /process or /boards below uses SWEEP_TOKEN, which is expected to be rejected there (least-
// privilege: the sweep credential must not be able to process or compose). A future maintainer
// "completing the matrix" by adding a CONTENTPROCESSOR_TOKEN probe against /process or /boards
// would cause real, unwanted work. Don't.
//
// It also never prints a token value, not even truncated -- only the token's env var NAME and
// length, so a passing/failing run can be diagnosed without a secret ever touching a log.

import {
  MAX_PROBE_ATTEMPTS,
  shouldRetry,
  probePassed,
  allProbesPassed,
} from './lib/probe-result.mjs';

const RETRY_BACKOFF_MS = 300; // short backoff, multiplied by attempt number

const contentProcessorUrl = process.env.CONTENTPROCESSOR_URL;
const sweepToken = process.env.SWEEP_TOKEN;
const contentProcessorToken = process.env.CONTENTPROCESSOR_TOKEN;

const missingVars = [];
if (!contentProcessorUrl) missingVars.push('CONTENTPROCESSOR_URL');
if (!sweepToken) missingVars.push('SWEEP_TOKEN');
if (!contentProcessorToken) missingVars.push('CONTENTPROCESSOR_TOKEN');
if (missingVars.length > 0) {
  console.error(`Cannot run: missing env var(s): ${missingVars.join(', ')}`);
  console.error('Run with: node --env-file=.env.local scripts/check-deployed-secrets.mjs');
  process.exit(1);
}

console.log(`SWEEP_TOKEN           present, length ${sweepToken.length}`);
console.log(`CONTENTPROCESSOR_TOKEN present, length ${contentProcessorToken.length}`);

// CONTENTPROCESSOR_URL is "https://<host>/process" -- derive the function's root so every route
// (/sweep, /process, /boards, and a deliberately fake one) is built the same way the function
// itself builds them (neon-functions/content-processor.ts's self-trigger swaps /process for
// /boards on this same base). Never hand-assemble a second base URL from a different env var.
const processUrl = new URL(contentProcessorUrl);
const rootPath = processUrl.pathname.replace(/\/process$/, '');
function routeUrl(route) {
  const u = new URL(processUrl.toString());
  u.pathname = rootPath + route;
  return u.toString();
}

const sweepUrl = routeUrl('/sweep');
const processRouteUrl = routeUrl('/process');
const boardsUrl = routeUrl('/boards');
const nonexistentUrl = routeUrl('/__check-deployed-secrets-nonexistent-route__');

// --- The probe matrix ------------------------------------------------------------------------
// Order matters only for readability of the printed table, not for correctness -- every probe is
// independent. See the header above: SWEEP_TOKEN is the only token ever sent to /process or
// /boards, on purpose.
const probes = [
  { name: 'POST /sweep, no Authorization', url: sweepUrl, token: null, expected: 401 },
  { name: 'POST /<nonexistent route>', url: nonexistentUrl, token: null, expected: 404 },
  { name: 'POST /sweep with SWEEP_TOKEN', url: sweepUrl, token: sweepToken, expected: 200, showBody: true },
  { name: 'POST /sweep with CONTENTPROCESSOR_TOKEN', url: sweepUrl, token: contentProcessorToken, expected: 200, showBody: true },
  { name: 'POST /process with SWEEP_TOKEN (least-privilege)', url: processRouteUrl, token: sweepToken, expected: 401 },
  { name: 'POST /boards with SWEEP_TOKEN (least-privilege)', url: boardsUrl, token: sweepToken, expected: 401 },
];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One attempt. Returns { hadResponse: true, status, response } or { hadResponse: false, error }.
 *  A thrown fetch (DNS failure, connection reset -- observed once against a healthy function on
 *  6 Sep 2026) is "no response", not a failure verdict; see scripts/lib/probe-result.mjs. */
async function attemptOnce(url, token) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers['authorization'] = `Bearer ${token}`;
  try {
    // Bounded at 60s: observed sweeps take ~1.5s, so this is ample headroom, but without a bound a
    // hang past undici's ~300s headers timeout throws and is retried twice -- three real sweeps,
    // ~15 min wall clock. An abort throws like any other fetch failure, so it lands in the catch
    // below and is classified as "no response" the same as a DNS failure or connection reset --
    // the retry logic is unchanged in kind, just bounded in total time.
    const response = await fetch(url, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(60_000) });
    return { hadResponse: true, status: response.status, response };
  } catch (error) {
    return { hadResponse: false, error };
  }
}

// Drops the bearer token before a probe object is folded into a result. No leak today -- fields are
// printed individually -- but a future `console.log(r)` or `JSON.stringify(results)` would otherwise
// print a live token.
function withoutToken(probe) {
  const { token, ...rest } = probe;
  return rest;
}

async function runProbe(probe) {
  let result = null;
  for (let attempt = 1; attempt <= MAX_PROBE_ATTEMPTS; attempt++) {
    result = await attemptOnce(probe.url, probe.token);
    if (result.hadResponse) break; // real status -- stop immediately, pass or fail, never retry
    if (!shouldRetry(attempt, result.hadResponse)) break;
    console.log(`  (attempt ${attempt} got no response, retrying...)`);
    await sleep(RETRY_BACKOFF_MS * attempt);
  }

  if (!result.hadResponse) {
    return { ...withoutToken(probe), pass: false, actual: null, note: `no response after ${MAX_PROBE_ATTEMPTS} attempts: ${result.error}` };
  }

  const pass = probePassed(probe.expected, result.status);
  let note = '';
  if (probe.showBody && pass) {
    try {
      const json = await result.response.json();
      note = `sweep returned: ${JSON.stringify(json)}`;
    } catch (err) {
      note = `(could not parse sweep response body: ${err})`;
    }
  }
  return { ...withoutToken(probe), pass, actual: result.status, note };
}

const results = [];
for (const probe of probes) {
  results.push(await runProbe(probe));
}

console.log('\nPROBE                                                    EXPECTED  ACTUAL  RESULT');
for (const r of results) {
  const name = r.name.padEnd(56);
  const expected = String(r.expected).padEnd(9);
  const actual = String(r.actual ?? '(none)').padEnd(7);
  console.log(`${name}${expected}${actual}${r.pass ? 'PASS' : 'FAIL'}`);
  if (r.note) console.log(`  ${r.note}`);
}

if (allProbesPassed(results)) {
  console.log('\nOK -- all probes matched. Deployed secrets are correctly scoped.');
  process.exit(0);
}

console.error('\nCHECK FAILED -- one or more probes did not match:');
for (const r of results.filter((r) => !r.pass)) {
  console.error(`  ${r.name}: expected ${r.expected}, got ${r.actual ?? '(no response)'}${r.note ? ` -- ${r.note}` : ''}`);
}
console.error(
  '\nA token mismatch between .env.local and the deployed function is the usual cause -- ' +
  'redeploy with `npx neon deploy --env .env.local` (plain `neon deploy` does NOT read ' +
  '.env.local without --env) and re-run this script.'
);
process.exit(1);
