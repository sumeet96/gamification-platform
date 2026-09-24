/** Show a conservative whole-second countdown after a timed serve request.
 * The server deadline starts while the serve request is in flight. Reserve
 * that elapsed time again for the future answer request, which may take a
 * comparable duration; the extra 250 ms covers jitter and render scheduling.
 * The database deadline remains the scoring authority. */
export function visibleSecondsAfterServe(timeLimitSeconds: number, requestElapsedMs: number): number {
  if (!Number.isFinite(timeLimitSeconds) || timeLimitSeconds <= 0) return 0
  const elapsed = Number.isFinite(requestElapsedMs) ? Math.max(0, requestElapsedMs) : 0
  return Math.max(0, Math.floor((timeLimitSeconds * 1000 - 2 * elapsed - 250) / 1000))
}
