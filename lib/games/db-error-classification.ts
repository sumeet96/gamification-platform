// A transient Neon connection failure must never be reported to a student as "no more
// questions" -- that is a content outcome, not an infrastructure one. Confirmed live 7 Sep 2026:
// a DNS blip made the content_items query in app/api/questions/route.ts throw
// `NeonDbError: Error connecting to database: TypeError: fetch failed`, the route collapsed that
// into the same 409 "not enough mcq items" it uses for genuine pool exhaustion, and the student
// quit the round while 52 approved, eligible MCQs sat unserved. isConnectionClassError names the
// narrow set of failures worth retrying so the route (and only the route) can tell "the database
// was briefly unreachable" apart from "this query is wrong" -- a genuine SQL/constraint error
// (NeonDbError always carries a SQLSTATE `.code` for those) must fail immediately, never be masked
// by a retry that will only fail the same way three times in a row.
//
// Node's native TS test runner doesn't resolve the "@/*" tsconfig alias (see
// lib/games/item-select.ts's header comment for the fuller version of this), so this file stays a
// plain relative import with no aliases inside it.

const CONNECTION_ERROR_RE =
  /fetch failed|error connecting to database|econnreset|etimedout|enotfound|eai_again|socket hang up|network error|network timeout/i

/** True only for a connection/network-class failure: a NeonDbError with no SQLSTATE `.code` (a
 *  real SQL error -- syntax, constraint, permission -- always carries one) whose message or
 *  wrapped `.sourceError` matches a known connection-failure shape, or a bare (non-NeonDbError)
 *  error with the same shape. False for anything carrying a SQLSTATE code, and false for any
 *  error whose text doesn't match -- an unrecognised error is a bug to surface, not a connection
 *  blip to paper over with a retry. */
export function isConnectionClassError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const withExtras = err as Error & { code?: string; sourceError?: Error }
  if (typeof withExtras.code === 'string' && withExtras.code.length > 0) return false
  const text = `${err.message} ${withExtras.sourceError?.message ?? ''}`
  return CONNECTION_ERROR_RE.test(text)
}

export interface RetryOptions {
  attempts?: number
  backoffMs?: number
  /** Injectable so tests don't wait on real timers. Defaults to a real setTimeout. */
  sleep?: (ms: number) => Promise<void>
}

/** Retries `fn` up to `attempts` times (default 3) with a fixed `backoffMs` delay (default 300ms)
 *  between attempts, but ONLY when the thrown error is connection-class per
 *  isConnectionClassError above. A SQL/constraint error (or anything else unrecognised) throws
 *  straight through on the first attempt -- this is a narrow, local retry for one failure class,
 *  not a general-purpose retry framework. */
export async function withConnectionRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 3
  const backoffMs = opts.backoffMs ?? 300
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let lastErr: unknown
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastErr = err
      if (!isConnectionClassError(err) || attempt === attempts) throw err
      await sleep(backoffMs)
    }
  }
  // Unreachable (the loop always throws or returns), but keeps TypeScript happy about the
  // function's return type without an `as never` cast.
  throw lastErr
}
