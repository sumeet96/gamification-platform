// Covers lib/game/safe-int32.ts -- the HIGH 1 fix (8 Aug 2026, two
// independent adversarial reviews of crossword's per-letter-check diff).
// Extracted from app/api/crossword/submit/route.ts specifically so it is
// unit-testable without a Next.js runtime (see that file's own header for
// why route.ts itself cannot be loaded under `node --test`).
//
// The concrete exploit this closes: `round: 2147483648` (one past int4's
// max) used to reach the `check_spent` INSERT unvalidated, Postgres would
// throw 22003, and the route returned `cells` (the per-letter answer key)
// anyway because the insert's own outcome was never checked. This file only
// covers the VALIDATION boundary itself; the route-level guarantee that a
// rejected value now short-circuits before any DB call, and that a failed
// insert withholds `cells`, is enforced by app/api/crossword/submit/
// route.ts's 'check' handler (see that file's HIGH 1 FIX comments) and is
// not independently re-verifiable here for the same next/headers reason.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseSafeInt32 } from '../lib/game/safe-int32.ts'

test('parseSafeInt32: undefined and null both map to a valid null (not provided)', () => {
  assert.deepEqual(parseSafeInt32(undefined), { ok: true, value: null })
  assert.deepEqual(parseSafeInt32(null), { ok: true, value: null })
})

test('parseSafeInt32: an ordinary in-range integer is accepted as-is', () => {
  assert.deepEqual(parseSafeInt32(3), { ok: true, value: 3 })
  assert.deepEqual(parseSafeInt32(0), { ok: true, value: 0 })
  assert.deepEqual(parseSafeInt32(-1), { ok: true, value: -1 })
})

test('parseSafeInt32: the int32 boundaries themselves are still valid (inclusive)', () => {
  assert.deepEqual(parseSafeInt32(2147483647), { ok: true, value: 2147483647 })
  assert.deepEqual(parseSafeInt32(-2147483648), { ok: true, value: -2147483648 })
})

test('parseSafeInt32: THE EXPLOIT -- one past either int32 boundary is rejected, not clamped', () => {
  assert.deepEqual(parseSafeInt32(2147483648), { ok: false })
  assert.deepEqual(parseSafeInt32(-2147483649), { ok: false })
})

test('parseSafeInt32: a wildly out-of-range number is rejected', () => {
  assert.deepEqual(parseSafeInt32(Number.MAX_SAFE_INTEGER), { ok: false })
  assert.deepEqual(parseSafeInt32(-Number.MAX_SAFE_INTEGER), { ok: false })
})

test('parseSafeInt32: a non-integer number is rejected -- Postgres would reject it too, just later', () => {
  assert.deepEqual(parseSafeInt32(1.5), { ok: false })
  assert.deepEqual(parseSafeInt32(0.1), { ok: false })
})

test('parseSafeInt32: NaN and Infinity are rejected, not silently coerced', () => {
  assert.deepEqual(parseSafeInt32(Number.NaN), { ok: false })
  assert.deepEqual(parseSafeInt32(Number.POSITIVE_INFINITY), { ok: false })
  assert.deepEqual(parseSafeInt32(Number.NEGATIVE_INFINITY), { ok: false })
})

test('parseSafeInt32: a non-number type (string, boolean, object, array) is rejected, never coerced', () => {
  assert.deepEqual(parseSafeInt32('3'), { ok: false })
  assert.deepEqual(parseSafeInt32(true), { ok: false })
  assert.deepEqual(parseSafeInt32({}), { ok: false })
  assert.deepEqual(parseSafeInt32([3]), { ok: false })
})
