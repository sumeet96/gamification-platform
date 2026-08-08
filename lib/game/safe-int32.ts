// HIGH 1 fix (8 Aug 2026, two independent adversarial reviews of crossword's
// per-letter-check diff -- app/api/crossword/submit/route.ts). Extracted
// into its own pure, DB-free file (rather than kept as a route-local
// function) purely so it is directly unit-testable under `node --test`:
// route.ts statically imports getCurrentStudent (lib/auth/current-student.ts),
// which pulls in `next/headers` at module load -- unresolvable outside the
// Next.js runtime -- so nothing route.ts exports, however pure, can be
// imported from a plain node test. Same reasoning lib/games/crossword-serve-
// anchor.ts's own header already documents for its pure/glue split.
//
// WHY THIS EXISTS: `round` and `time_taken_ms` are `int` (int4) columns in
// `events` (db/schema.sql) but were accepted from request bodies as any JS
// `number`, unranged. A client-supplied value outside int4's range (e.g.
// `round: 2147483648`) reaches Postgres and throws a 22003
// (numeric_value_out_of_range) on insert -- which, before this fix, still
// let app/api/crossword/submit/route.ts's `check` handler return `cells`
// (the per-letter answer key) regardless, because the insert's own outcome
// was never checked. Rejecting an out-of-range or non-integer value at the
// door, before it ever reaches a query, closes that specific trigger.
//
// Currently consumed only by app/api/crossword/submit/route.ts. `round` is
// written by several other games' submit routes too (e.g.
// app/api/match/submit/route.ts, app/api/connections/submit/route.ts) with
// the same unranged `typeof body.round === 'number'` pattern -- none of them
// return an answer key on a failed insert the way crossword's `check` does,
// so the same 22003 there is a lower-severity, purely accepted-loss failure
// mode, not a key-extraction path. Left unfixed elsewhere; flagged
// separately rather than fixed in this pass (out of scope for this review).

const INT32_MIN = -2147483648
const INT32_MAX = 2147483647

export type SafeInt32Result = { ok: true; value: number | null } | { ok: false }

/** `raw` must be either absent (undefined/null, which maps to a valid `null`
 *  -- these columns are nullable and every existing caller already treats a
 *  missing value as "not provided", not an error) or a JS number that is a
 *  safe, in-range int32: an integer (Number.isInteger, so `1.5` is
 *  rejected -- Postgres would reject it too, just later and less clearly)
 *  and within [-2147483648, 2147483647] inclusive. Anything else (a string,
 *  a boolean, NaN, Infinity, or an out-of-range number) is rejected outright
 *  -- callers must respond 400, never coerce or clamp. */
export function parseSafeInt32(raw: unknown): SafeInt32Result {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < INT32_MIN || raw > INT32_MAX) {
    return { ok: false }
  }
  return { ok: true, value: raw }
}
