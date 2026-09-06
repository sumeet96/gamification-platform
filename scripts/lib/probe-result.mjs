// scripts/lib/probe-result.mjs -- pure pass/fail and retry logic for
// scripts/check-deployed-secrets.mjs. No fetch, no fs, no env: given a probe's expected status and
// what actually came back (a real HTTP status, or "no response at all"), decides whether to retry
// and whether the probe passed. Split out so this is unit-testable without hitting the live
// function, same convention as the rest of scripts/lib.

export const MAX_PROBE_ATTEMPTS = 3

/**
 * A probe with NO HTTP status at all (fetch threw, or the connection was reset -- observed once
 * against a healthy function on 6 Sep 2026, the kind of thing curl reports as status 000) proved
 * nothing about the credential, so it is retried while attempts remain. A probe that DID get a
 * real status, even a wrong one, is a genuine result and must never be retried -- retrying past a
 * real mismatch would let a flaky-looking run hide an actual auth regression.
 */
export function shouldRetry(attempt, hadResponse) {
  return !hadResponse && attempt < MAX_PROBE_ATTEMPTS
}

/** True iff the probe's actual status matches what it was expected to return. */
export function probePassed(expectedStatus, actualStatus) {
  return actualStatus === expectedStatus
}

/** Rolls a list of {pass} probe outcomes into a single exit decision. */
export function allProbesPassed(results) {
  return results.length > 0 && results.every((r) => r.pass)
}
