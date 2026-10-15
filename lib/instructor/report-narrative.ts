
export interface DiagnosticReportSection {
  heading: string
  summary: string
  bullets: string[]
  keyFinding?: string
  svgChart?: string
  rows?: Array<{ label: string; value: string; detail?: string; barPct?: number }>
  benchmarks?: Array<{ label: string; value: string | number }>
  calloutBox?: {
    title: string
    type?: 'lecture-prompt' | 'recommendation' | 'alert'
    bullets: string[]
  }
}

export interface DiagnosticReportNarrative {
  title: string
  subtitle: string
  generatedAt: string
  sections: DiagnosticReportSection[]
  notes?: string[]
}

export interface MetricSummaryItem {
  label: string
  value: string | number
  detail?: string
}

export interface DonutSegment {
  label: string
  count: number
  pct: number
  color: string
}

export interface DonutOptions {
  centerCount?: number | string
  centerLabel?: string
  width?: number
  height?: number
}

export interface HistogramBin {
  tier: string
  count: number
  pct: number
}

export interface DescriptiveStats {
  mean: number | null
  median: number | null
  stdDev: number | null
  q1: number | null
  q3: number | null
  iqr: number | null
}

export interface HistogramOptions {
  width?: number
  height?: number
  showIqr?: boolean
  showMedian?: boolean
}

export interface SectionComparisonMetric {
  metricLabel: string
  secAValue: number
  secBValue: number
  secAName?: string
  secBName?: string
  unit?: string
}

export interface ComparisonOptions {
  width?: number
  height?: number
  secAColor?: string
  secBColor?: string
}

export interface OptionBarItem {
  index: number
  text: string
  isCorrect: boolean
  pct: number
  count: number
}

export interface OptionBarConfig {
  width?: number
  height?: number
  maxBarWidth?: number
}

export interface GaugeOptions {
  cohortPercentile?: number
  cohortMedian?: number
  width?: number
  height?: number
}

/**
 * Safely encodes untrusted strings to prevent HTML/XSS injection in rendered reports.
 */
export function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function safeNum(val: unknown, fallback = 0): number {
  const num = typeof val === 'number' ? val : Number(val)
  return Number.isFinite(num) ? num : fallback
}

/**
 * Strips script tags, javascript: uris, and onload/onerror event handlers from SVG markup.
 */
export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/\bon\w+\s*=\s*(?:'[^']*'|"[^"]*"|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
}

/**
 * Renders pure vector inline SVG multi-segment donut chart with central counter and right legend.
 */
export function renderSvgDonut(
  segments: DonutSegment[],
  options?: DonutOptions,
): string {
  const width = safeNum(options?.width, 340)
  const height = safeNum(options?.height, 180)
  const cx = 85
  const cy = 90
  const r = 56
  const strokeWidth = 22
  const C = 2 * Math.PI * r

  const total = segments.reduce((sum, s) => sum + Math.max(0, safeNum(s.count, 0)), 0)
  const centerCount = options?.centerCount !== undefined ? options.centerCount : total
  const centerLabel = options?.centerLabel ?? 'Active'

  let ringsHtml = ''
  if (total <= 0) {
    ringsHtml = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#374151" stroke-width="${strokeWidth}" />`
  } else {
    let accumulatedOffset = 0
    ringsHtml = segments
      .map((seg) => {
        const count = Math.max(0, safeNum(seg.count, 0))
        const frac = total > 0 ? count / total : 0
        const dash = frac * C
        const currentOffset = accumulatedOffset
        accumulatedOffset += dash
        const color = seg.color || '#3b82f6'

        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${strokeWidth}" stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}" stroke-dashoffset="${(-currentOffset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" />`
      })
      .join('\n    ')
  }

  const legendHtml = segments
    .map((seg, i) => {
      const y = 38 + i * 36
      const color = seg.color || '#3b82f6'
      return `
    <rect x="175" y="${y}" width="12" height="12" rx="3" fill="${escapeHtml(color)}" />
    <text x="195" y="${y + 10}" font-size="12" font-weight="600" fill="#e5e7eb">${escapeHtml(seg.label)}</text>
    <text x="195" y="${y + 24}" font-size="11" fill="#9ca3af">${safeNum(seg.count)} (${safeNum(seg.pct)}%)</text>
  `
    })
    .join('')

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Participation Donut Chart">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1f2937" stroke-width="${strokeWidth}" />
    ${ringsHtml}
    <text x="${cx}" y="86" text-anchor="middle" font-size="22" font-weight="800" fill="#ffffff">${escapeHtml(centerCount)}</text>
    <text x="${cx}" y="104" text-anchor="middle" font-size="11" fill="#9ca3af">${escapeHtml(centerLabel)}</text>
    ${legendHtml}
  </svg>`
}

/**
 * Renders pure vector inline SVG 5-tier accuracy frequency histogram with IQR shaded zone and median marker.
 */
export function renderSvgHistogram(
  bins: HistogramBin[],
  stats: DescriptiveStats,
  options?: HistogramOptions,
): string {
  const width = safeNum(options?.width, 480)
  const height = safeNum(options?.height, 200)
  const baselineY = 145
  const maxPlotHeight = 110
  const startX = 62
  const barWidth = 52
  const barGap = 24

  const maxCount = Math.max(...bins.map((b) => safeNum(b.count, 0)), 1)
  const plotWidth = 5 * barWidth + 4 * barGap

  const pctToX = (pct: number | null | undefined) => {
    const clamped = Math.max(0, Math.min(100, safeNum(pct, 0)))
    return startX + (clamped / 100) * plotWidth
  }

  const barsHtml = bins
    .map((bin, i) => {
      const count = safeNum(bin.count, 0)
      const barX = startX + i * (barWidth + barGap)
      const barH = count > 0 ? Math.max(4, Math.round((count / maxCount) * maxPlotHeight)) : 0
      const barY = baselineY - barH
      const labelY = Math.max(barY - 6, 18)

      return `
    <rect x="${barX}" y="${barY}" width="${barWidth}" height="${barH}" rx="4" fill="#3b82f6" />
    ${count > 0 ? `<text x="${barX + barWidth / 2}" y="${labelY}" text-anchor="middle" font-size="11" font-weight="700" fill="#ffffff">${count}</text>` : ''}
    <text x="${barX + barWidth / 2}" y="${baselineY + 16}" text-anchor="middle" font-size="10" fill="#9ca3af">${escapeHtml(bin.tier)}</text>
  `
    })
    .join('')

  let iqrHtml = ''
  if (options?.showIqr !== false && stats.iqr !== null && (stats.iqr > 0 || (stats.q3 ?? 0) > (stats.q1 ?? 0))) {
    const q1X = pctToX(stats.q1)
    const q3X = pctToX(stats.q3)
    const iqrW = Math.max(4, q3X - q1X)
    iqrHtml = `
    <rect x="${q1X.toFixed(1)}" y="25" width="${iqrW.toFixed(1)}" height="${baselineY - 25}" fill="#3b82f6" fill-opacity="0.12" stroke="#3b82f6" stroke-opacity="0.3" stroke-dasharray="3 3" rx="2" />
    <text x="${((q1X + q3X) / 2).toFixed(1)}" y="36" text-anchor="middle" font-size="9" font-weight="600" fill="#93c5fd">IQR Zone (${safeNum(stats.q1)}–${safeNum(stats.q3)}%)</text>
  `
  }

  let medianHtml = ''
  if (options?.showMedian !== false && stats.median !== undefined && stats.median !== null) {
    const medX = pctToX(stats.median)
    medianHtml = `
    <line x1="${medX.toFixed(1)}" y1="20" x2="${medX.toFixed(1)}" y2="${baselineY}" stroke="#f59e0b" stroke-width="2" stroke-dasharray="4 3" />
    <text x="${medX.toFixed(1)}" y="16" text-anchor="middle" font-size="10" font-weight="700" fill="#f59e0b">Median: ${safeNum(stats.median)}%</text>
  `
  }

  const footerText = `μ: ${safeNum(stats.mean)}% · Median: ${safeNum(stats.median)}% · σ: ${safeNum(stats.stdDev)}% · IQR: ${safeNum(stats.iqr)}% [Q1: ${safeNum(stats.q1)}%, Q3: ${safeNum(stats.q3)}%]`

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Accuracy Distribution Histogram">
    ${iqrHtml}
    ${barsHtml}
    <line x1="${startX - 15}" y1="${baselineY}" x2="${startX + plotWidth + 15}" y2="${baselineY}" stroke="#374151" stroke-width="1.5" />
    ${medianHtml}
    <text x="${width / 2}" y="${height - 12}" text-anchor="middle" font-size="11" fill="#9ca3af">${escapeHtml(footerText)}</text>
  </svg>`
}

/**
 * Renders pure vector inline SVG paired comparative horizontal bars contrasting Section A vs Section B.
 */
export function renderSvgComparisonBars(
  metrics: SectionComparisonMetric[],
  options?: ComparisonOptions,
): string {
  const width = safeNum(options?.width, 480)
  const height = safeNum(options?.height, Math.max(160, 45 + metrics.length * 42))
  const secAColor = options?.secAColor ?? '#8b5cf6'
  const secBColor = options?.secBColor ?? '#10b981'
  const secAName = metrics[0]?.secAName ?? 'Section A (Timed)'
  const secBName = metrics[0]?.secBName ?? 'Section B (Untimed)'
  const maxBarWidth = 210
  const barStartX = 130

  const rowsHtml = metrics
    .map((m, i) => {
      const y = 48 + i * 40
      const aVal = safeNum(m.secAValue, 0)
      const bVal = safeNum(m.secBValue, 0)
      const maxVal = Math.max(aVal, bVal, 1)
      const barAW = Math.max(0, Math.min(maxBarWidth, (aVal / maxVal) * maxBarWidth))
      const barBW = Math.max(0, Math.min(maxBarWidth, (bVal / maxVal) * maxBarWidth))
      const delta = bVal - aVal
      const unit = m.unit ?? ''

      return `
    <text x="${barStartX - 10}" y="${y + 14}" text-anchor="end" font-size="11" font-weight="600" fill="#9ca3af">${escapeHtml(m.metricLabel)}</text>
    <rect x="${barStartX}" y="${y}" width="${barAW.toFixed(1)}" height="11" rx="2" fill="${escapeHtml(secAColor)}" />
    <text x="${(barStartX + barAW + 6).toFixed(1)}" y="${y + 9}" font-size="10" font-weight="600" fill="#ffffff">${aVal}${escapeHtml(unit)}</text>
    <rect x="${barStartX}" y="${y + 14}" width="${barBW.toFixed(1)}" height="11" rx="2" fill="${escapeHtml(secBColor)}" />
    <text x="${(barStartX + barBW + 6).toFixed(1)}" y="${y + 23}" font-size="10" font-weight="600" fill="#ffffff">${bVal}${escapeHtml(unit)}</text>
    <text x="${width - 15}" y="${y + 16}" text-anchor="end" font-size="10" font-weight="600" fill="#9ca3af">Δ: ${(delta >= 0 ? '+' : '') + delta.toFixed(1)}${escapeHtml(unit)}</text>
  `
    })
    .join('')

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Section Comparison Bar Chart">
    <rect x="130" y="14" width="12" height="12" rx="3" fill="${escapeHtml(secAColor)}" />
    <text x="148" y="24" font-size="11" fill="#d1d5db">${escapeHtml(secAName)}</text>
    <rect x="290" y="14" width="12" height="12" rx="3" fill="${escapeHtml(secBColor)}" />
    <text x="308" y="24" font-size="11" fill="#d1d5db">${escapeHtml(secBName)}</text>
    ${rowsHtml}
  </svg>`
}

/**
 * Renders pure vector inline SVG option distribution bars with correct and trap options highlighted.
 */
export function renderSvgOptionBars(
  options: OptionBarItem[],
  trapDistractorIndex?: number | null,
  optionsConfig?: OptionBarConfig,
): string {
  const width = safeNum(optionsConfig?.width, 520)
  const height = safeNum(optionsConfig?.height, Math.max(160, 24 + options.length * 36))
  const maxBarWidth = safeNum(optionsConfig?.maxBarWidth, 150)
  const barStartX = 260

  const optionsHtml = options
    .map((opt, i) => {
      const y = 20 + i * 36
      const isTrap =
        trapDistractorIndex !== null && trapDistractorIndex !== undefined && opt.index === trapDistractorIndex
      let color = '#64748b'
      if (opt.isCorrect) color = '#10b981'
      else if (isTrap) color = '#ef4444'

      const letter = String.fromCharCode(65 + (Number.isFinite(opt.index) ? opt.index : i))
      const text = String(opt.text ?? '')
      const textTrunc = text.length > 30 ? text.slice(0, 30) + '…' : text
      const pct = Math.max(0, Math.min(100, safeNum(opt.pct, 0)))
      const barW = Math.max(0, Math.min(maxBarWidth, Math.round((pct / 100) * maxBarWidth)))
      const badge = opt.isCorrect ? ' [Correct]' : (isTrap ? ' [Trap]' : '')

      return `
    <rect x="20" y="${y}" width="20" height="20" rx="4" fill="${color}" fill-opacity="0.2" stroke="${color}" stroke-width="1.5" />
    <text x="30" y="${y + 14}" text-anchor="middle" font-size="11" font-weight="700" fill="${color}">${letter}</text>
    <text x="48" y="${y + 14}" font-size="11" fill="#e5e7eb">${escapeHtml(textTrunc)}</text>
    <rect x="${barStartX}" y="${y + 4}" width="${barW}" height="12" rx="3" fill="${color}" />
    <text x="${barStartX + barW + 8}" y="${y + 14}" font-size="10" font-weight="600" fill="${color}">${pct}% (${safeNum(opt.count)})${badge}</text>
  `
    })
    .join('')

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Option Distribution Breakdown">
    ${optionsHtml}
  </svg>`
}

/**
 * Renders a neutral response-accuracy gauge with an optional observed reference.
 */
export function renderSvgGauge(
  value: number,
  label: string,
  options?: GaugeOptions,
): string {
  const width = safeNum(options?.width, 220)
  const height = safeNum(options?.height, 180)
  const cx = 110
  const cy = 85
  const r = 55
  const strokeWidth = 12
  const C = 2 * Math.PI * r
  const arcSweep = 220
  const arcLength = (arcSweep / 360) * C

  const valClamped = Math.max(0, Math.min(100, safeNum(value, 0)))
  const filledLength = (valClamped / 100) * arcLength

  const meterColor = '#0284c7'

  let benchmarkHtml = ''
  if (options?.cohortPercentile !== undefined) {
    const rank = Math.max(0, Math.min(100, safeNum(options.cohortPercentile, 0)))
    const trackStartX = 30
    const trackWidth = 160
    const markerX = trackStartX + (rank / 100) * trackWidth

    benchmarkHtml = `
    <line x1="${trackStartX}" y1="145" x2="${trackStartX + trackWidth}" y2="145" stroke="#374151" stroke-width="4" stroke-linecap="round" />
    <circle cx="${markerX.toFixed(1)}" cy="145" r="5" fill="#3b82f6" />
    <text x="${cx}" y="165" text-anchor="middle" font-size="10" fill="#93c5fd">${rank}th Cohort Percentile</text>
  `
  } else if (options?.cohortMedian !== undefined && Number.isFinite(options.cohortMedian)) {
    benchmarkHtml = `
    <text x="${cx}" y="150" text-anchor="middle" font-size="10" fill="#6b7280">Selected-scope median: ${safeNum(options.cohortMedian)}%</text>
  `
  }

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escapeHtml(label)} Gauge">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#1f2937" stroke-width="${strokeWidth}" stroke-dasharray="${arcLength.toFixed(2)} ${C.toFixed(2)}" transform="rotate(160 ${cx} ${cy})" stroke-linecap="round" />
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${meterColor}" stroke-width="${strokeWidth}" stroke-dasharray="${filledLength.toFixed(2)} ${C.toFixed(2)}" transform="rotate(160 ${cx} ${cy})" stroke-linecap="round" />
    <text x="${cx}" y="82" text-anchor="middle" font-size="24" font-weight="800" fill="#ffffff">${valClamped}%</text>
    <text x="${cx}" y="100" text-anchor="middle" font-size="11" font-weight="600" fill="#9ca3af">${escapeHtml(label)}</text>
    ${benchmarkHtml}
  </svg>`
}

export { buildDeterministicCohortNarrative, buildDeterministicStudentNarrative } from './factual-report-narrative.ts'

export interface ReportProvenance {
  observationInterval: string // e.g. "All recorded activity" or "[13 Oct 2026, 00:00 – 14 Oct 2026, 00:00) IST"
  attemptBasis: string        // "First recorded response" | "Repeat attempts only" | "All attempts"
  asOfIst: string             // e.g. "14 Oct 2026, 05:30 am IST"
  metricVersion: string       // e.g. "2026.10"
  sectionFilter?: string | null
  exactBounds?: string
  readableScope?: string
  releaseId?: string | null
}

export { renderStandaloneReportHtml } from './report-html.ts'
