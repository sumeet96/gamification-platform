const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
const REFRESH_HOURS = [8, 10, 12, 14, 16, 18, 20, 22] as const

/** The most recent scheduled Asia/Kolkata boundary (every 2 hours on even hours from 08:00 to 22:00 IST). */
export function leaderboardBoundary(now: Date): Date {
  const local = new Date(now.getTime() + IST_OFFSET_MS)
  const hour = local.getUTCHours()
  const chosen = [...REFRESH_HOURS].reverse().find((candidate) => candidate <= hour)
  const localMidnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())
  const lastHourOfPreviousDay = REFRESH_HOURS[REFRESH_HOURS.length - 1]
  const boundary = chosen === undefined
    ? localMidnight - 24 * 60 * 60 * 1000 + lastHourOfPreviousDay * 60 * 60 * 1000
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

/** Formats the next scheduled refresh time for student-facing display. */
export function formatNextUpdate(target: Date, now: Date = new Date()): string | null {
  if (Number.isNaN(target.getTime())) return null
  const localTarget = new Date(target.getTime() + IST_OFFSET_MS)
  const localNow = new Date(now.getTime() + IST_OFFSET_MS)
  const isDifferentDay =
    localTarget.getUTCFullYear() !== localNow.getUTCFullYear() ||
    localTarget.getUTCMonth() !== localNow.getUTCMonth() ||
    localTarget.getUTCDate() !== localNow.getUTCDate()

  const timeStr = target.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
    timeZoneName: 'short',
  })

  return isDifferentDay ? `${timeStr} tomorrow` : timeStr
}
