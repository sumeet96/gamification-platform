const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const REFRESH_HOURS = [9, 14, 20] as const

/** The most recent 09:00, 14:00, or 20:00 Asia/Kolkata boundary. */
export function leaderboardBoundary(now: Date): Date {
  const local = new Date(now.getTime() + IST_OFFSET_MS)
  const hour = local.getUTCHours()
  const chosen = [...REFRESH_HOURS].reverse().find((candidate) => candidate <= hour)
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  const boundary = chosen === undefined
    ? localMidnight - 24 * 60 * 60 * 1000 + 20 * 60 * 60 * 1000
    : localMidnight + chosen * 60 * 60 * 1000
  return new Date(boundary - IST_OFFSET_MS)
}

/** First scheduled refresh strictly after the supplied instant. */
export function nextLeaderboardBoundary(now: Date): Date {
  const local = new Date(now.getTime() + IST_OFFSET_MS)
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  const next = REFRESH_HOURS.map((hour) => localMidnight + hour * 60 * 60 * 1000)
    .find((boundary) => boundary > local.getTime())
    ?? localMidnight + 24 * 60 * 60 * 1000 + REFRESH_HOURS[0] * 60 * 60 * 1000
  return new Date(next - IST_OFFSET_MS)
}
