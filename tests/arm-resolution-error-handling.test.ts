// P3 fix (1 Sep 2026): getCurrentStudentArm() and getCurrentStudentComparisonArm()
// (lib/auth/current-student.ts) both did `result.ok ? result.arm : null`,
// collapsing resolveActiveEnrollment's DB-lookup ERROR into the SAME null it
// returns for "never assigned". Traced end to end that was silent research-data
// corruption: /api/auth/me returned 200 { arm: null } on a transient Neon
// error, lib/game/use-experimental-arm.ts mapped that to the inert lever AND
// marked the fetch resolved, which enabled the Start button on
// app/game-setup/page.tsx, app/games/match/page.tsx, and app/games/word/page.tsx
// -- so a time-tight student could play an UNTIMED round while
// course_enrollments (and their events rows) still said time-tight. Same
// class of bug AGENTS.md already names for 'time-off'->'none' and
// 'comparison-hidden'->NULL: "we could not find out" must never collapse
// into "not assigned."
//
// The fix is fail-closed, not fail-guessed: a new getCurrentStudentArmResult()
// keeps the DB-lookup-error branch apart from the two legitimately-null cases
// (no session, no enrollment), the me route turns that error into a 500
// instead of arm: null, and the client hook adds a bounded retry plus a
// distinct `failed` state that is never true at the same time as `resolved`.
//
// WHY THE lib/auth/current-student.ts AND app/api/auth/me/route.ts SECTIONS
// ARE SOURCE-TEXT TESTS
//
// current-student.ts imports next/headers and the route imports next/server;
// `npm test` is plain `node --test` with no bundler or resolver, so importing
// either fails outright, and exercising the DB-error branch for real would
// need a live (or mocked) Neon connection this project's test setup does not
// provide. Adding either would mean adding test tooling, which AGENTS.md
// forbids. Same style as tests/auth-me-active-enrollment.test.ts and
// tests/comparison-arm-enrollment.test.ts: assert on source text instead.
//
// WHY THE lib/game/use-experimental-arm.ts SECTION IS ALSO SOURCE-TEXT
//
// This module has no next/* imports and DOES import cleanly under plain
// node --test (verified: `node -e "import('./lib/game/use-experimental-arm.ts')"`
// resolves). What it cannot do is EXECUTE: useExperimentalArm() is a React
// hook that calls useState/useEffect, and calling it outside a component
// throws "Invalid hook call" with no renderer attached -- there is no
// react-dom/test-utils or react-test-renderer in this project, and adding
// one is exactly the "no new test tooling" AGENTS.md forbids. So the retry
// count, backoff, and the resolved/failed state machine are pinned as source
// text rather than driven through a real render.
//
// KNOW WHAT NONE OF THIS DOES. It cannot prove a live browser retries a
// flaky /api/auth/me and lands on the failure UI, or that a real DB outage
// produces a 500 over HTTP. It catches exactly the collapse the bug was:
// an error being represented the same way as "not assigned" at each of the
// three points in the chain. The real end-to-end check is a browser against
// a running instance with a simulated lookup failure, which belongs in the
// pre-deploy rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const RESOLVER = 'lib/auth/current-student.ts'
const ME_ROUTE = 'app/api/auth/me/route.ts'
const HOOK = 'lib/game/use-experimental-arm.ts'

const resolverSrc = readFileSync(RESOLVER, 'utf8')
const meSrc = readFileSync(ME_ROUTE, 'utf8')
const hookSrc = readFileSync(HOOK, 'utf8')

test('getCurrentStudentArmResult exists, is cache()-wrapped, and keeps a lookup error apart from a null arm', () => {
  assert.match(
    resolverSrc,
    /export const getCurrentStudentArmResult = cache\(async \(\): Promise<\s*\n\s*\{ ok: true; arm: ExperimentalArm \| null \} \| \{ ok: false; reason: 'error' \}\s*\n\s*> => \{/,
    `${RESOLVER} must export getCurrentStudentArmResult, cache()-wrapped like getCurrentStudentArm, with a ` +
      `return type that keeps a lookup error ({ ok: false }) apart from a resolved-but-null arm ({ ok: true, arm: null })`
  )
})

test("getCurrentStudentArmResult does NOT collapse resolveActiveEnrollment's error branch into arm: null", () => {
  const start = resolverSrc.indexOf('export const getCurrentStudentArmResult')
  assert.ok(start !== -1, `${RESOLVER} must define getCurrentStudentArmResult`)
  const body = resolverSrc.slice(start, resolverSrc.indexOf('\n})', start) + 3)
  assert.match(
    body,
    /if \(result\.reason === 'error'\) return \{ ok: false, reason: 'error' \}/,
    `${RESOLVER}: getCurrentStudentArmResult must return { ok: false, reason: 'error' } on a DB/lookup ` +
      `error, distinct from every "genuinely no arm" case`
  )
})

test("getCurrentStudentArmResult treats no-session and no-enrollment as { ok: true, arm: null }, not a failure", () => {
  const start = resolverSrc.indexOf('export const getCurrentStudentArmResult')
  const body = resolverSrc.slice(start, resolverSrc.indexOf('\n})', start) + 3)
  assert.match(
    body,
    /return \{ ok: true, arm: null \}/,
    `${RESOLVER}: getCurrentStudentArmResult must still resolve 'no-session'/'no-enrollment' to ` +
      `{ ok: true, arm: null } -- an unenrolled student genuinely has no arm and must not be treated as a failure`
  )
})

test('/api/auth/me imports and calls getCurrentStudentArmResult, not the plain getCurrentStudentArm', () => {
  assert.match(
    meSrc,
    /import \{ getCurrentStudent, getCurrentStudentArmResult \} from '@\/lib\/auth\/current-student'/,
    `${ME_ROUTE} must import getCurrentStudentArmResult -- the plain getCurrentStudentArm cannot distinguish ` +
      `a lookup error from a genuinely unassigned student`
  )
})

test('/api/auth/me returns a 500 on an arm lookup error, never a 200 with arm: null', () => {
  assert.match(
    meSrc,
    /if \(!armResult\.ok\) \{[\s\S]*?return authMeResponse\(\{ ok: false, error: 'lookup failed' \}, 500\)/,
    `${ME_ROUTE} must return 500 { ok: false, error: 'lookup failed' } when getCurrentStudentArmResult ` +
      `reports { ok: false } -- the same shape the route already returns for every other lookup failure, ` +
      `restoring the 401-vs-500 distinction commit 49caa89 deleted the comment for`
  )
})

test('/api/auth/me responses are private and never cached across login or course changes', () => {
  assert.match(
    meSrc,
    /Cache-Control', 'private, no-store, max-age=0'/,
    `${ME_ROUTE} must prevent the browser and intermediaries from reusing another login's arm response`
  )
  assert.match(hookSrc, /fetch\('\/api\/auth\/me', \{ cache: 'no-store' \}\)/,
    `${HOOK} must request the current server-owned enrollment arm without using the browser HTTP cache`)
  assert.match(readFileSync('lib/game/game-context.tsx', 'utf8'), /fetch\('\/api\/auth\/me', \{ cache: 'no-store' \}\)/,
    'GameProvider must not retain a cached student identity across account changes')
})

test('/api/auth/me still returns 200 with arm: null for a genuinely unenrolled (ok: true) student', () => {
  // The success path reads arm off armResult.arm unconditionally -- there is
  // no special-casing of a null arm inside the ok branch, so "no enrollment"
  // (armResult = { ok: true, arm: null }) falls straight through to the
  // existing 200 response below, unchanged from before this fix.
  assert.match(
    meSrc,
    /arm = armResult\.arm/,
    `${ME_ROUTE} must read arm from armResult.arm on the ok branch so a genuinely unassigned student ` +
      `(armResult.arm === null) still reaches the normal 200 response`
  )
  assert.match(
    meSrc,
    /return authMeResponse\(\{ ok: true, id: current\.id, name: rows\[0\]\.name, arm \}\)/,
    `${ME_ROUTE} must keep returning 200 { ok: true, ..., arm } for the resolved (possibly null) case`
  )
})

test('the hook retries a failed /api/auth/me a bounded number of times before giving up', () => {
  assert.match(
    hookSrc,
    /const MAX_ATTEMPTS = 3/,
    `${HOOK} must cap retries (1 initial attempt + 2 retries) rather than retrying forever or not at all`
  )
  assert.match(
    hookSrc,
    /if \(attempt < MAX_ATTEMPTS\) await delay\(RETRY_DELAY_MS \* attempt\)/,
    `${HOOK} must back off between retry attempts instead of hammering the endpoint immediately`
  )
})

test('the hook never marks a failed fetch resolved -- exhausting every retry sets resolved: false, failed: true', () => {
  // Scoped to the loop's post-exhaustion branch (after the for-loop closes),
  // not the whole file, so this cannot match the per-attempt success branch.
  const loopEnd = hookSrc.indexOf('if (!cancelled) {', hookSrc.indexOf('for (let attempt'))
  assert.ok(loopEnd !== -1, `${HOOK} must have a post-retry-exhaustion branch`)
  const failureBranch = hookSrc.slice(loopEnd, hookSrc.indexOf('}\n    }', loopEnd) + 5)
  assert.match(
    failureBranch,
    /resolved: false, failed: true/,
    `${HOOK}: exhausting every retry attempt must set resolved: false and failed: true together -- a ` +
      `failure must never also report resolved: true, or a consumer's Start-button gate would enable Start ` +
      `on the inert fallback while the student's real arm is unknown`
  )
})

test('the hook resolves normally (failed: false) on a genuine 200 response, even when arm is null', () => {
  // The success branch derives `arm` from the response body with no special
  // case for a null value, then unconditionally sets resolved: true,
  // failed: false -- so a 200 carrying { ok: true, arm: null } (a genuinely
  // unenrolled student) takes the exact same path as a 200 carrying a live arm.
  assert.match(
    hookSrc,
    /const arm = \(data\?\.ok \? \(data\.arm as ExperimentalArm \| null\) : null\) \?\? null\s*\n\s*setState\(\{ lever: resolveArmLever\(arm\), timeDose: resolveArmTimeDose\(arm\), resolved: true, failed: false \}\)/,
    `${HOOK} must resolve to { resolved: true, failed: false } on any successful (res.ok) response, ` +
      `regardless of whether the arm itself is null -- that path must not regress into the failure branch`
  )
})

test('ArmResolution.failed and resolved are documented as mutually exclusive', () => {
  assert.match(
    hookSrc,
    /failed: boolean/,
    `${HOOK} must add a failed field to ArmResolution so consumers can render an honest failure state`
  )
  assert.match(
    hookSrc,
    /Mutually exclusive with `resolved`/,
    `${HOOK} must document that failed and resolved are mutually exclusive`
  )
})
