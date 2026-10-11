export interface ConnectionsServeClock {
  deadlineAtEpochMs: number
  measuredAtEpochMs: number
  processingTimeMs: number
}

/**
 * Convert the server's absolute deadline to the browser's monotonic clock once.
 * Server processing is removed from the client's observed request duration,
 * so slow work before attempt creation does not consume answer time. The
 * remaining unmeasured duration is deducted once. No browser wall-clock value
 * participates in this conversion.
 */
export function connectionsClientDeadline(
  clock: ConnectionsServeClock,
  requestStartedAtMonotonicMs: number,
  responseReceivedAtMonotonicMs: number,
): number {
  const measuredWindowMs = Math.max(0, clock.deadlineAtEpochMs - clock.measuredAtEpochMs)
  const observedRequestMs = Math.max(0, responseReceivedAtMonotonicMs - requestStartedAtMonotonicMs)
  const unmeasuredTransportMs = Math.max(0, observedRequestMs - clock.processingTimeMs)
  const remainingMs = Math.max(0, measuredWindowMs - unmeasuredTransportMs)
  return responseReceivedAtMonotonicMs + remainingMs
}

/** Derive the whole-second display from a monotonic deadline. */
export function connectionsSecondsRemaining(deadline: number, monotonicNow: number): number {
  return Math.max(0, Math.ceil((deadline - monotonicNow) / 1000))
}
