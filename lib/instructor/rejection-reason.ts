// The `retired_reason` values a bulk-review REJECTION may record for
// content_items, per db/schema.sql's content_items_retired_reason_check
// (widened across db/009, db/010, db/023, db/026 -- the full permitted set
// there is 'chart-title-term', 'superseded', 'under-determined', 'trivia',
// 'pre-pilot-reset', 'corrected').
//
// This list is deliberately a SUBSET of that constraint, not the whole
// thing: 'pre-pilot-reset' is a one-time data-reset reason, not a review
// verdict, and 'corrected' is reserved for updateContentItem's
// retire-and-replace edit path (app/instructor/courses/[id]/actions.ts) --
// its own comment there explains that 'corrected' exists specifically so
// analysis can tell "instructor rejected this" from "instructor corrected
// and replaced this" (db/026). Offering 'corrected' as a rejection choice
// would blur exactly that distinction. This is what the review-queue UI
// offers and what submitReviews validates a bulk rejection against -- never
// the raw CHECK-constraint list.
export const REJECTION_REASONS = ['under-determined', 'trivia', 'chart-title-term', 'superseded'] as const

export type RejectionReason = (typeof REJECTION_REASONS)[number]

// Short instructor-facing labels for the review-queue select. Kept next to
// the allowlist so the two can't drift apart.
export const REJECTION_REASON_LABELS: Record<RejectionReason, string> = {
  'under-determined': 'Ambiguous / under-determined',
  trivia: 'Trivia, not real learning content',
  'chart-title-term': 'Chart/table caption, not a concept',
  superseded: 'Superseded or duplicate',
}

// Bulk rejection used to hardcode 'superseded' for every item regardless of
// why it was actually rejected (the bug this module fixes). 'under-determined'
// is a more honest default for a queue rejection than claiming the item was
// specifically replaced by something else -- most rejections are a quality
// call, not a replacement.
export const DEFAULT_REJECTION_REASON: RejectionReason = 'under-determined'

// Server-side validation for submitReviews' bulk-rejection reason -- a
// client-supplied string must never reach the UPDATE unvalidated.
export function isValidRejectionReason(value: unknown): value is RejectionReason {
  return typeof value === 'string' && (REJECTION_REASONS as readonly string[]).includes(value)
}
