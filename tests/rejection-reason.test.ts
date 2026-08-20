// Covers lib/instructor/rejection-reason.ts -- the validator submitReviews
// (app/instructor/courses/[id]/actions.ts) uses to check a bulk-review
// rejection's retired_reason before it reaches the UPDATE. Extracted into a
// plain module specifically so it's unit-testable without a Next.js runtime
// (submitReviews itself imports next/cache and lib/auth/current-instructor,
// which `node --test` can't load -- see tests/instructor-review-scoping.test.ts
// for why that file asserts on source text instead).
//
// Fixes the bug where every bulk rejection hardcoded retired_reason =
// 'superseded' regardless of cause, which db/009 added specifically so the
// paper's methods section could report the distribution of rejection causes.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  REJECTION_REASONS,
  DEFAULT_REJECTION_REASON,
  isValidRejectionReason,
} from '../lib/instructor/rejection-reason.ts'

test('isValidRejectionReason accepts every value in the allowlist', () => {
  for (const reason of REJECTION_REASONS) {
    assert.equal(isValidRejectionReason(reason), true, `${reason} should be valid`)
  }
})

test('isValidRejectionReason rejects a value outside the allowlist', () => {
  // In particular: 'corrected' and 'pre-pilot-reset' are permitted by
  // content_items' CHECK constraint (db/schema.sql) but deliberately
  // excluded from this allowlist -- 'corrected' is reserved for
  // updateContentItem's retire-and-replace edit path, not a rejection
  // verdict, and 'pre-pilot-reset' is a one-time data-reset reason.
  assert.equal(isValidRejectionReason('corrected'), false)
  assert.equal(isValidRejectionReason('pre-pilot-reset'), false)
  assert.equal(isValidRejectionReason('not-a-real-reason'), false)
  assert.equal(isValidRejectionReason(''), false)
})

test('isValidRejectionReason rejects non-string and absent values', () => {
  assert.equal(isValidRejectionReason(undefined), false)
  assert.equal(isValidRejectionReason(null), false)
  assert.equal(isValidRejectionReason(42), false)
  assert.equal(isValidRejectionReason(['superseded']), false)
})

test('DEFAULT_REJECTION_REASON is itself a member of the allowlist', () => {
  assert.equal(isValidRejectionReason(DEFAULT_REJECTION_REASON), true)
})
