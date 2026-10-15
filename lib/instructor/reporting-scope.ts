export type AttemptBasis = 'first' | 'repeat' | 'all'

export interface ReportingScope {
  courseId: number
  section: string | null
  from: string | null // ISO 8601 string or null for all recorded history
  to: string | null   // ISO 8601 string or null for unbounded end
  releaseId: string | null
  attemptBasis: AttemptBasis
  gameType: string | null
  asOf: string        // ISO 8601 generation timestamp
  metricVersion: string // e.g. '2026.10'
}

export interface ScopeValidationResult {
  valid: boolean
  scope: ReportingScope
  errors: string[]
  warnings: string[]
}

export const CURRENT_METRIC_VERSION = '2026.10.14'

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000
function isZonedTimestamp(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && parseIstCalendarDate(value.slice(0,10)) !== null && Number.isFinite(Date.parse(value))
}

/**
 * Parses a YYYY-MM-DD calendar date in Asia/Kolkata (IST = UTC+05:30)
 * to an ISO 8601 string representing 00:00:00.000+05:30 (UTC previous day 18:30:00.000Z).
 */
export function parseIstCalendarDate(dateStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  const [year, month, day] = dateStr.split('-').map(Number)
  if (!year || !month || !day) return null
  const testDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0))
  if (testDate.getUTCFullYear() !== year || testDate.getUTCMonth() !== month - 1 || testDate.getUTCDate() !== day) {
    return null
  }
  const utcMs = Date.UTC(year, month - 1, day, 0, 0, 0, 0) - IST_OFFSET_MS
  const d = new Date(utcMs)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Parses a YYYY-MM-DD calendar date in Asia/Kolkata (IST = UTC+05:30)
 * to an exclusive upper bound ISO 8601 string representing (date + 1 day) 00:00:00.000+05:30
 * (UTC dateStr at 18:30:00.000Z).
 */
export function parseIstExclusiveUpperBound(dateStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null
  const [year, month, day] = dateStr.split('-').map(Number)
  if (!year || !month || !day) return null
  const testDate = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0))
  if (testDate.getUTCFullYear() !== year || testDate.getUTCMonth() !== month - 1 || testDate.getUTCDate() !== day) {
    return null
  }
  const utcMs = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) - IST_OFFSET_MS
  const d = new Date(utcMs)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Parses and validates raw search parameters into a standardized server-validated ReportingScope.
 * All date boundaries are validated against ISO 8601 or IST calendar dates; default scope is 'All recorded activity'.
 */
export function parseReportingScope(
  rawParams: URLSearchParams | Record<string, string | string[] | undefined>,
  courseId: number,
  nowIso = new Date().toISOString(),
): ReportingScope {
  const getParam = (key: string): string | null => {
    if (!rawParams) return null
    if (rawParams instanceof URLSearchParams) {
      const v = rawParams.get(key)
      return v && v.trim() !== '' ? v.trim() : null
    }
    const val = rawParams[key]
    if (Array.isArray(val)) return val[0] && val[0].trim() !== '' ? val[0].trim() : null
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
    return null
  }

  const sectionRaw = getParam('section')
  const section = sectionRaw && sectionRaw.toLowerCase() !== 'all' ? sectionRaw : null

  const releaseIdRaw = getParam('releaseId')
  const releaseId = releaseIdRaw && releaseIdRaw.toLowerCase() !== 'all' ? releaseIdRaw : null

  const gameTypeRaw = getParam('gameType')
  const gameType = gameTypeRaw && gameTypeRaw.toLowerCase() !== 'all' ? gameTypeRaw.toLowerCase() : null

  const basisRaw = getParam('basis')?.toLowerCase()
  const attemptBasis: AttemptBasis =
    basisRaw === 'repeat' ? 'repeat' : basisRaw === 'all' ? 'all' : 'first'

  let from: string | null = null
  let to: string | null = null

  const fromRaw = getParam('from')
  if (fromRaw) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromRaw)) {
      from = parseIstCalendarDate(fromRaw)
    } else {
      const d = new Date(fromRaw)
      if (!Number.isNaN(d.getTime())) {
        from = d.toISOString()
      }
    }
  }

  const toRaw = getParam('to')
  if (toRaw) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
      to = parseIstExclusiveUpperBound(toRaw)
    } else {
      const d = new Date(toRaw)
      if (!Number.isNaN(d.getTime())) {
        to = d.toISOString()
      }
    }
  }

  // Strict date validation: do NOT swap if from > to

  const asOfParam = getParam('asOf')
  let asOf = nowIso
  if (asOfParam) {
    const parsed = new Date(asOfParam)
    if (!Number.isNaN(parsed.getTime())) {
      asOf = parsed.toISOString()
      if (new Date(asOf).getTime() > new Date(nowIso).getTime()) {
        asOf = nowIso
      }
    }
  }

  return {
    courseId,
    section,
    from,
    to,
    releaseId,
    attemptBasis,
    gameType,
    asOf,
    metricVersion: CURRENT_METRIC_VERSION,
  }
}

/**
 * Validates search parameters and returns validation status with errors and warnings.
 */
export function validateReportingScope(
  rawParams: URLSearchParams | Record<string, string | string[] | undefined>,
  courseId: number,
  nowIso = new Date().toISOString(),
  membership?: { sections: readonly string[]; releaseIds: readonly string[] },
): ScopeValidationResult {
  const warnings: string[] = []
  const errors: string[] = []

  const getParam = (key: string): string | null => {
    if (!rawParams) return null
    if (rawParams instanceof URLSearchParams) {
      const v = rawParams.get(key)
      return v && v.trim() !== '' ? v.trim() : null
    }
    const val = rawParams[key]
    if (Array.isArray(val)) return val[0] && val[0].trim() !== '' ? val[0].trim() : null
    if (typeof val === 'string' && val.trim() !== '') return val.trim()
    return null
  }

  const fromRaw = getParam('from')
  const toRaw = getParam('to')
  const asOfRaw = getParam('asOf')
  const basisRaw = getParam('basis')?.toLowerCase()
  const gameTypeRaw = getParam('gameType')?.toLowerCase()

  for (const key of ['section','releaseId','gameType','basis','from','to','asOf','metricVersion']) {
    const value = rawParams instanceof URLSearchParams ? rawParams.get(key) : rawParams[key]
    const values = Array.isArray(value) ? value : [value]
    if (values.some(value => typeof value === 'string' && /[\u0000-\u001f\u007f]/.test(value))) errors.push(`Control characters are not allowed in ${key}`)
  }
  const sectionRaw = getParam('section')
  const releaseRaw = getParam('releaseId')
  if (membership && sectionRaw && sectionRaw.toLowerCase() !== 'all' && !membership.sections.includes(sectionRaw)) errors.push('Section is not in this course')
  if (membership && releaseRaw && releaseRaw.toLowerCase() !== 'all' && !membership.releaseIds.includes(releaseRaw)) errors.push('Release is not in this course')
  const versionRaw = getParam('metricVersion')
  if (versionRaw && versionRaw !== CURRENT_METRIC_VERSION) errors.push('Metric definition changed. Reload the dashboard.')
  if (asOfRaw && !isZonedTimestamp(asOfRaw)) errors.push('Invalid as-of timestamp: use ISO date-time with an explicit timezone')

  if (basisRaw && !['first', 'repeat', 'all'].includes(basisRaw)) {
    errors.push(`Invalid attempt basis: ${basisRaw}. Must be first, repeat, or all.`)
  }

  if (gameTypeRaw && !['all', 'quiz', 'match', 'choose-word', 'connections', 'crossword', 'quiz-normal', 'quiz-rapid'].includes(gameTypeRaw)) {
    errors.push(`Unsupported game type: ${gameTypeRaw}`)
  }

  if (fromRaw) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromRaw)) {
      if (parseIstCalendarDate(fromRaw) === null) {
        errors.push(`Invalid from date: ${fromRaw} is not a valid calendar date`)
      }
    } else if (!isZonedTimestamp(fromRaw)) {
      errors.push('Invalid from date format')
    }
  }

  if (toRaw) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(toRaw)) {
      if (parseIstExclusiveUpperBound(toRaw) === null) {
        errors.push(`Invalid to date: ${toRaw} is not a valid calendar date`)
      }
    } else if (!isZonedTimestamp(toRaw)) {
      errors.push('Invalid to date format')
    }
  }

  const scope = parseReportingScope(rawParams, courseId, nowIso)

  if (scope.from && scope.to && scope.from >= scope.to) {
    errors.push('Start date cannot be after end date')
  }
  if (scope.from && new Date(scope.to ?? scope.asOf).getTime()-new Date(scope.from).getTime()>3660*86400000) errors.push('Observation window exceeds the supported ten-year reporting range')

  if (asOfRaw) {
    const asOfDate = new Date(asOfRaw)
    if (!Number.isNaN(asOfDate.getTime()) && asOfDate.getTime() > new Date(nowIso).getTime()) {
      warnings.push('As-of timestamp clamped to current server time')
    }
  }

  return {
    valid: errors.length === 0,
    scope,
    errors,
    warnings,
  }
}

/**
 * Formats a ReportingScope into a clean query string for client navigation and export links.
 * Preserves all parameters including asOf, gameType, releaseId, and metricVersion.
 */
export function buildScopeQueryString(scope: Partial<ReportingScope>): string {
  const params = new URLSearchParams()
  if (scope.section) params.set('section', scope.section)
  if (scope.from) params.set('from', scope.from)
  if (scope.to) params.set('to', scope.to)
  if (scope.releaseId) params.set('releaseId', scope.releaseId)
  if (scope.attemptBasis) params.set('basis', scope.attemptBasis)
  if (scope.gameType) params.set('gameType', scope.gameType)
  if (scope.asOf) params.set('asOf', scope.asOf)
  if (scope.metricVersion) params.set('metricVersion', scope.metricVersion)
  return params.toString()
}

/**
 * Formats scope into an unambiguous human-readable string in Asia/Kolkata (IST).
 */
export function formatScopeLabel(scope: ReportingScope): string {
  const parts: string[] = []
  parts.push(scope.section ? scope.section : 'All sections')

  if (scope.from && scope.to) {
    const istMidnight = (value: string) => (Date.parse(value)+IST_OFFSET_MS)%86400000 === 0
    if (!istMidnight(scope.from) || !istMidnight(scope.to)) {
      parts.push(`${formatIstDateTime(scope.from)} inclusive – ${formatIstDateTime(scope.to)} exclusive (IST)`)
    } else {
    const fromStr = new Date(scope.from).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric' })
    const inclusiveTo = new Date(new Date(scope.to).getTime() - 1000)
    const toStr = inclusiveTo.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', year: 'numeric' })
    const fromFull = new Date(scope.from).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric', year: 'numeric' })
    if (fromFull === toStr) {
      parts.push(`${toStr} (IST)`)
    } else {
      parts.push(`${fromStr} – ${toStr} (IST)`)
    }
    }
  } else if (scope.from) {
    const fromStr = formatIstDateTime(scope.from)
    parts.push(`Since ${fromStr} (IST)`)
  } else if (scope.to) {
    parts.push(`Before ${formatIstDateTime(scope.to)} (IST)`)
  } else {
    parts.push('All recorded activity')
  }

  if (scope.gameType) parts.push(`Format: ${scope.gameType}`)
  else parts.push('All gameplay · Quiz learning evidence')
  parts.push(scope.releaseId ? `Release: ${scope.releaseId}` : 'All represented releases')

  if (scope.attemptBasis !== 'first') {
    parts.push(scope.attemptBasis === 'repeat' ? 'Repeat attempts only' : 'All attempts (including retries)')
  } else {
    parts.push('First recorded response')
  }

  return parts.join(' · ')
}

/**
 * Formats a Date or ISO timestamp into IST date string (e.g. "13 Oct 2026").
 */
export function formatIstDate(dateInput: Date | string | number): string {
  const d = typeof dateInput === 'string' || typeof dateInput === 'number' ? new Date(dateInput) : dateInput
  return d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/**
 * Formats a Date or ISO timestamp into IST date and time string (e.g. "13 Oct 2026, 05:30 pm").
 */
export function formatIstDateTime(dateInput: Date | string | number): string {
  const d = typeof dateInput === 'string' || typeof dateInput === 'number' ? new Date(dateInput) : dateInput
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}
