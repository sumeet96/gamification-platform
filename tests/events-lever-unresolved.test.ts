// P4 fix (1 Sep 2026, DECISIONS.md "events.lever is a three-value
// vocabulary"): commit 7b0e12b fixed the collapsed-null bug (a transient
// Neon lookup ERROR indistinguishable from "never assigned") only at the
// Start-button gate (app/api/auth/me/route.ts). The same collapse was still
// live at every route that actually WRITES the research dataset:
// app/api/answer/route.ts, app/api/match/submit/route.ts,
// app/api/word/answer/route.ts, and app/api/crossword/submit/route.ts's
// board_complete write. All five called the plain getCurrentStudentArm(),
// whose `null` return conflates a genuine DB error with a genuinely
// unassigned student, so a time-tight student who hit a transient blip on
// submit got lever:'none' written into their row while course_enrollments
// still said time-tight.
//
// THE RULE THIS FIX FOLLOWS: never let a student play under a guessed
// condition (the "shapes gameplay config" class -- not applicable to any of
// these four, which all WRITE an events row), and never drop a row already
// collected (AGENTS.md's over-rejecting-validator rule, fifth instance).
// So each writer keeps the row and, on a genuine lookup failure, writes the
// literal 'unresolved' instead of silently guessing 'none'.
//
// WHY PART OF THIS FILE IS A REAL EXECUTION TEST AND PART IS SOURCE-TEXT
//
// The `resolvedArm`/`serverLever` ternary every fixed route applies is pure
// (lib/game/experimental-arm.ts's resolveArmLever/resolveArmTimeDose have no
// next/* imports and import cleanly under plain `node --test`), so
// `resolveArmForEvent` below is a REAL, EXECUTED reproduction of that exact
// expression, run against real inputs. What canNOT be imported is the route
// files themselves and lib/auth/current-student.ts's retry -- they pull in
// next/headers and @neondatabase/serverless via the '@/*' alias, which node's
// native TS loader does not resolve (confirmed: `node -e
// "import('./lib/auth/current-student.ts')"` fails with "Cannot find module
// 'next/headers'"). Those sections are source-text assertions instead, same
// convention as tests/arm-resolution-error-handling.test.ts and
// tests/crossword-submit-abandon-fallback.test.ts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolveArmLever, resolveArmTimeDose, type ExperimentalArm } from '../lib/game/experimental-arm.ts'
import { TIGHT_TIME_DOSE, GENEROUS_TIME_DOSE } from '../lib/game/engine.ts'

// ---------------------------------------------------------------------------
// REAL EXECUTION: the pure resolvedArm/serverLever ternary every fixed route
// applies to a getCurrentStudentArmResult() outcome.
// ---------------------------------------------------------------------------

type ArmResult = { ok: true; arm: ExperimentalArm | null } | { ok: false; reason: 'error' }

/** Byte-for-byte the same expression app/api/answer/route.ts (and the other
 *  three lever-writing routes) apply to getCurrentStudentArmResult()'s
 *  return value -- see e.g. app/api/answer/route.ts's `resolvedArm`/
 *  `serverLever` (source-text checked below to confirm the route really
 *  contains this shape). */
function resolveArmForEvent(armResult: ArmResult) {
  const resolvedArm = armResult.ok
    ? { lever: resolveArmLever(armResult.arm), timeDose: resolveArmTimeDose(armResult.arm) }
    : null
  return { lever: resolvedArm?.lever ?? 'unresolved', resolvedArm }
}

test('a lookup error resolves to lever: "unresolved", never "none"', () => {
  const { lever, resolvedArm } = resolveArmForEvent({ ok: false, reason: 'error' })
  assert.equal(lever, 'unresolved')
  assert.equal(resolvedArm, null, 'a failed lookup must give the route nothing to feed resolveRoundLeverTimeLimit')
})

test('a genuinely unassigned student (ok:true, arm:null) still resolves to lever: "none"', () => {
  const { lever, resolvedArm } = resolveArmForEvent({ ok: true, arm: null })
  assert.equal(lever, 'none')
  assert.equal(resolvedArm?.timeDose, TIGHT_TIME_DOSE)
  assert.notEqual(lever, 'unresolved', '"genuinely no arm" and "could not find out" must never collapse to the same value')
})

test('an assigned student resolves to their real lever/dose, unaffected by the P4 fix', () => {
  const tight = resolveArmForEvent({ ok: true, arm: 'time-tight' })
  assert.equal(tight.lever, 'time')
  assert.equal(tight.resolvedArm?.timeDose, TIGHT_TIME_DOSE)

  const off = resolveArmForEvent({ ok: true, arm: 'time-off' })
  assert.equal(off.lever, 'none')
  assert.equal(off.resolvedArm?.timeDose, TIGHT_TIME_DOSE)

  const generous = resolveArmForEvent({ ok: true, arm: 'time-generous' })
  assert.equal(generous.lever, 'time')
  assert.equal(generous.resolvedArm?.timeDose, GENEROUS_TIME_DOSE)
})

// ---------------------------------------------------------------------------
// SOURCE-TEXT: lib/auth/current-student.ts's bounded retry.
// ---------------------------------------------------------------------------

const RESOLVER = 'lib/auth/current-student.ts'
const resolverSrc = readFileSync(RESOLVER, 'utf8')

function resolveActiveEnrollmentBody(): string {
  const start = resolverSrc.indexOf('const resolveActiveEnrollment = cache(')
  assert.ok(start !== -1, `${RESOLVER} must define resolveActiveEnrollment`)
  const end = resolverSrc.indexOf('\n)\n', start)
  assert.ok(end !== -1, `${RESOLVER}: could not find the end of resolveActiveEnrollment`)
  return resolverSrc.slice(start, end)
}

test('resolveActiveEnrollment retries a bounded number of times, not forever', () => {
  const body = resolveActiveEnrollmentBody()
  assert.match(body, /const RETRY_DELAYS_MS = \[50, 150\]/, `${RESOLVER} must cap retries at exactly 2 (roughly 50ms then 150ms)`)
  assert.match(
    body,
    /for \(let attempt = 0; attempt <= RETRY_DELAYS_MS\.length; attempt\+\+\)/,
    `${RESOLVER} must bound the retry loop by RETRY_DELAYS_MS.length (3 attempts total: 1 initial + 2 retries), never an unbounded/while(true) loop`
  )
  assert.doesNotMatch(body, /while\s*\(\s*true\s*\)/, `${RESOLVER} must not contain an unbounded retry loop`)
})

test('resolveActiveEnrollment only backs off BETWEEN attempts, never after the last one', () => {
  const body = resolveActiveEnrollmentBody()
  assert.match(
    body,
    /if \(attempt < RETRY_DELAYS_MS\.length\) \{[\s\S]{0,200}setTimeout\(resolve, RETRY_DELAYS_MS\[attempt\]\)/,
    `${RESOLVER}: the backoff must be gated on attempt < RETRY_DELAYS_MS.length so the loop does not sleep after its final, already-failed attempt`
  )
})

test('resolveActiveEnrollment returns { ok: false, reason: "error" } only after every retry is spent', () => {
  const body = resolveActiveEnrollmentBody()
  // The final fallback return must sit AFTER the for-loop closes, not inside
  // the catch block (which would return on the FIRST failure again, silently
  // undoing the whole retry).
  const loopEnd = body.indexOf('\n    }\n', body.indexOf('for (let attempt'))
  assert.ok(loopEnd !== -1)
  const afterLoop = body.slice(loopEnd)
  assert.match(
    afterLoop,
    /console\.error\('resolveActiveEnrollment: enrollment lookup failed after retries', lastErr\)\s*\n\s*return \{ ok: false, reason: 'error' \}/,
    `${RESOLVER} must only report { ok: false, reason: 'error' } once the retry loop has actually exhausted every attempt`
  )
})

// ---------------------------------------------------------------------------
// SOURCE-TEXT: the four lever-writing routes. None of these import under
// plain `node --test` -- each pulls in lib/auth/current-student.ts (and
// therefore next/headers) via the '@/*' alias.
// ---------------------------------------------------------------------------

const ROUND_BASED_ROUTES: Array<{ path: string; leverVar: string; timeLimitVar: string }> = [
  { path: 'app/api/answer/route.ts', leverVar: 'serverLever', timeLimitVar: 'serverTimeLimit' },
  { path: 'app/api/word/answer/route.ts', leverVar: 'lever', timeLimitVar: 'timeLimit' },
]

test('Match finalization uses the immutable serve-time lever and time-limit snapshot', () => {
  const src = readFileSync('app/api/match/submit/route.ts', 'utf8')
  assert.match(src, /select completion_event_id,session_id,student_id,course_id,'board_complete','match',mode,lever/)
  assert.match(src, /difficulty_level,time_limit/)
})

for (const { path, leverVar, timeLimitVar } of ROUND_BASED_ROUTES) {
  const src = readFileSync(path, 'utf8')

  test(`${path}: imports getCurrentStudentArmResult, never CALLS the plain getCurrentStudentArm`, () => {
    assert.match(src, /getCurrentStudentArmResult/, `${path} must import getCurrentStudentArmResult`)
    // Word-boundary on the call itself, not on prose (this file's own P4-fix
    // comments mention "getCurrentStudentArm's collapsed null" by name).
    assert.doesNotMatch(
      src,
      /\bgetCurrentStudentArm\(\)/,
      `${path} must not call the plain getCurrentStudentArm() -- it collapses a lookup error into the same value as "never assigned"`
    )
  })

  test(`${path}: on a lookup error, ${leverVar} falls back to the literal 'unresolved'`, () => {
    assert.match(
      src,
      /const armResult = await getCurrentStudentArmResult\(\)/,
      `${path} must call getCurrentStudentArmResult()`
    )
    assert.match(
      src,
      new RegExp(`const resolvedArm = armResult\\.ok\\s*\\n\\s*\\? \\{ lever: resolveArmLever\\(armResult\\.arm\\), timeDose: resolveArmTimeDose\\(armResult\\.arm\\) \\}\\s*\\n\\s*: null\\s*\\n\\s*const ${leverVar}(?:: EventLever)? = resolvedArm\\?\\.lever \\?\\? 'unresolved'`),
      `${path} must derive ${leverVar} from resolvedArm?.lever ?? 'unresolved', so a failed lookup (resolvedArm === null) writes 'unresolved' rather than defaulting to resolveArmLever's own 'none'`
    )
  })

  test(`${path}: ${timeLimitVar} becomes null (never a guessed window) when the arm lookup failed`, () => {
    assert.match(
      src,
      new RegExp(`const ${timeLimitVar} = resolvedArm\\s*\\n\\s*\\? await resolveRoundLeverTimeLimit\\(`),
      `${path} must only call resolveRoundLeverTimeLimit when resolvedArm is non-null, else fall straight to null`
    )
  })
}

test("app/api/crossword/submit/route.ts: board_complete's lever also falls back to 'unresolved' on a lookup error", () => {
  const src = readFileSync('app/api/crossword/submit/route.ts', 'utf8')
  assert.match(src, /getCurrentStudentArmResult/, 'crossword/submit must import getCurrentStudentArmResult')
  assert.doesNotMatch(
    src,
    /\bgetCurrentStudentArm\(\)/,
    'crossword/submit must not call the plain getCurrentStudentArm() any more'
  )
  assert.match(
    src,
    /const boardCompleteArmResult = await getCurrentStudentArmResult\(\)\s*\n\s*const boardCompleteLever(?:: EventLever)? = boardCompleteArmResult\.ok \? resolveArmLever\(boardCompleteArmResult\.arm\) : 'unresolved'/,
    "crossword/submit's board_complete row must write lever:'unresolved' on a lookup error"
  )
})

test("app/api/crossword/submit/route.ts: unlike the other three, time_limit is NOT nulled when the lever is unresolved", () => {
  const src = readFileSync('app/api/crossword/submit/route.ts', 'utf8')
  // timeLimitSeconds is resolved from the GET-time snapshot BEFORE
  // boardCompleteArmResult exists, and the board_complete insert uses it
  // unconditionally -- never gated on boardCompleteArmResult.ok.
  const timeLimitDecl = src.indexOf('const timeLimitSeconds = latestTimeLimitSeconds')
  const armResultDecl = src.indexOf('const boardCompleteArmResult = await getCurrentStudentArmResult()')
  assert.ok(timeLimitDecl !== -1 && armResultDecl !== -1)
  assert.ok(timeLimitDecl < armResultDecl, 'timeLimitSeconds must be resolved independently of, and before, the arm-lookup result')
  const insertMatch = src.match(/timeLimit: timeLimitSeconds, clientElapsed: timeTakenMs/)
  assert.ok(insertMatch, 'the board_complete insert must write the unconditioned timeLimitSeconds, never a value gated on the arm lookup')
})
