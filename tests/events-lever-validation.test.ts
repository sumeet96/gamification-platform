// FIX (2 Sep 2026): app/api/events/route.ts validated event_type (ALLOWED_EVENT_TYPES)
// and board_id (FIX 6) but wrote `${e.lever ?? null}` straight from the request body
// with no validation at all -- a forged or buggy client could put any string into
// events.lever, a column in the research dataset. Fixed by validating against
// EVENT_LEVERS (lib/game/engine.ts, the same runtime array EventLever is derived
// from) and DROPPING the field to NULL when illegal, same idiom as board_id --
// never rejecting, since logEvent() is fire-and-forget and a 4xx would silently
// lose the whole row (AGENTS.md's over-rejecting-validator rule).
//
// WHY PART OF THIS FILE IS A REAL EXECUTION TEST AND PART IS SOURCE-TEXT
//
// EVENT_LEVERS lives in lib/game/engine.ts, which has no next/* imports and
// imports cleanly under plain `node --test` -- the tests below against it are a
// REAL, EXECUTED check of the actual runtime array the route validates against,
// not a hand-copied mirror. app/api/events/route.ts itself cannot be imported
// under plain `node --test` (it pulls in next/headers via '@/lib/auth/current-student',
// same limitation noted in tests/events-lever-unresolved.test.ts for the four
// scoring routes), so the route's own drop-to-null WIRING is checked as source
// text instead, same convention as that file.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EVENT_LEVERS } from '../lib/game/engine.ts'

// ---------------------------------------------------------------------------
// REAL EXECUTION: EVENT_LEVERS itself, and a byte-for-byte reproduction of the
// route's own validation predicate (`typeof e.lever !== 'string' ||
// !ALLOWED_EVENT_LEVERS.has(e.lever)`) run against real inputs.
// ---------------------------------------------------------------------------

const ALLOWED_EVENT_LEVERS = new Set<string>(EVENT_LEVERS)

/** Reproduces app/api/events/route.ts's own validation: returns the value to
 *  write for `lever` (mirrors `e.lever ?? null` after the route's drop). */
function validatedLever(lever: unknown): string | null {
  if (typeof lever !== 'string' || !ALLOWED_EVENT_LEVERS.has(lever)) return null
  return lever
}

test('EVENT_LEVERS is exactly the four legal events.lever values', () => {
  assert.deepEqual([...EVENT_LEVERS].sort(), ['adaptive', 'none', 'time', 'unresolved'])
})

test('a legal lever is preserved', () => {
  assert.equal(validatedLever('adaptive'), 'adaptive')
  assert.equal(validatedLever('time'), 'time')
  assert.equal(validatedLever('none'), 'none')
  assert.equal(validatedLever('unresolved'), 'unresolved')
})

test('an illegal lever (an experimental-arm value, a plausible real-world confusion) is dropped to null', () => {
  // 'time-tight' is an ARM value (lib/game/experimental-arm.ts), never a legal
  // events.lever value -- exactly the kind of forged/confused client payload
  // this validation exists to catch.
  assert.equal(validatedLever('time-tight'), null)
  assert.equal(validatedLever('garbage'), null)
  assert.equal(validatedLever(42), null)
})

test('a missing lever stays null', () => {
  assert.equal(validatedLever(undefined), null)
  assert.equal(validatedLever(null), null)
})

// ---------------------------------------------------------------------------
// SOURCE-TEXT: app/api/events/route.ts itself does not import under plain
// `node --test` (see file header) -- checked as source text instead.
// ---------------------------------------------------------------------------

const ROUTE = 'app/api/events/route.ts'
const routeSrc = readFileSync(ROUTE, 'utf8')

test(`${ROUTE}: imports EVENT_LEVERS from lib/game/engine and validates against it`, () => {
  assert.match(routeSrc, /import \{ EVENT_LEVERS \} from '@\/lib\/game\/engine'/)
  assert.match(routeSrc, /const ALLOWED_EVENT_LEVERS = new Set<string>\(EVENT_LEVERS\)/)
})

test(`${ROUTE}: an illegal lever is DROPPED (deleted), never causes a rejection`, () => {
  assert.match(
    routeSrc,
    /if \(typeof e\.lever !== 'string' \|\| !ALLOWED_EVENT_LEVERS\.has\(e\.lever\)\) \{/,
    `${ROUTE} must validate e.lever against ALLOWED_EVENT_LEVERS before the insert`
  )
  assert.match(
    routeSrc,
    /if \(typeof e\.lever !== 'string' \|\| !ALLOWED_EVENT_LEVERS\.has\(e\.lever\)\) \{[\s\S]{0,400}delete e\.lever\s*\n\s*\}/,
    `${ROUTE} must delete (not reject) an illegal lever, same idiom as board_id`
  )
  // Never a 403/4xx tied to the lever check specifically -- board_id's own
  // validator (FIX 6, right above) is the nearest precedent and also never
  // returns a Response; this asserts the lever block follows suit by
  // confirming no `return Response.json` sits between the lever-validation
  // `if` and its closing brace.
  const leverBlockStart = routeSrc.indexOf("if (typeof e.lever !== 'string'")
  assert.ok(leverBlockStart !== -1)
  const deleteIdx = routeSrc.indexOf('delete e.lever', leverBlockStart)
  assert.ok(deleteIdx !== -1)
  const leverBlockEnd = routeSrc.indexOf('}', deleteIdx) // closing brace of the outer if
  const leverBlock = routeSrc.slice(leverBlockStart, leverBlockEnd)
  assert.doesNotMatch(leverBlock, /return Response\.json/, 'the lever validator must drop the field, never reject the request')
})

test(`${ROUTE}: warns (does not error/reject) when dropping a genuinely illegal, non-missing lever`, () => {
  assert.match(
    routeSrc,
    /if \(e\.lever !== undefined && e\.lever !== null\) \{\s*\n\s*console\.warn\('events: dropping illegal lever value, writing null instead'/,
    `${ROUTE} must only warn for an actually-illegal value, not for the common missing-lever case`
  )
})
