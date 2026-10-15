'use client'

import React from 'react'
import type { DailyActivityPoint } from '@/lib/instructor/student-performance-stats'

export interface ParticipationTrendChartProps {
  trend?: DailyActivityPoint[]
  from?: string | null
  to?: string | null
  className?: string
}

function toIstDateString(isoOrDate: string | null | undefined, isExclusiveUpperBound = false): string {
  if (!isoOrDate) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate
  const d = new Date(isoOrDate)
  if (Number.isNaN(d.getTime())) return ''
  const targetDate = isExclusiveUpperBound ? new Date(d.getTime() - 1000) : d
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(targetDate)
}

function expandContinuousCalendar(
  trend: DailyActivityPoint[],
  fromIso?: string | null,
  toIso?: string | null,
): DailyActivityPoint[] {
  if (!trend || trend.length === 0) return []

  const trendMap = new Map<string, DailyActivityPoint>()
  for (const point of trend) {
    trendMap.set(point.date, point)
  }

  const sortedDates = [...trend.map((p) => p.date)].sort()
  const earliestDataDate = sortedDates[0]
  const latestDataDate = sortedDates[sortedDates.length - 1]

  const startDateStr = fromIso ? toIstDateString(fromIso) : earliestDataDate
  const endDateStr = toIso ? toIstDateString(toIso, true) : latestDataDate

  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDateStr) || !/^\d{4}-\d{2}-\d{2}$/.test(endDateStr)) {
    return trend
  }

  const startMs = new Date(`${startDateStr}T00:00:00+05:30`).getTime()
  const endMs = new Date(`${endDateStr}T00:00:00+05:30`).getTime()
  if (startMs > endMs) return trend

  const result: DailyActivityPoint[] = []
  const curr = new Date(`${startDateStr}T00:00:00+05:30`)
  const end = new Date(`${endDateStr}T00:00:00+05:30`)

  while (curr <= end) {
    const dStr = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(curr)
    const existing = trendMap.get(dStr)
    result.push(
      existing ?? {
        date: dStr,
        activeStudents: 0,
        questionsAnswered: 0,
        boardsEnded: 0,
      },
    )
    curr.setTime(curr.getTime() + 86400000)
  }

  return result.length > 0 ? result : trend
}

export default function ParticipationTrendChart({
  trend = [],
  from = null,
  to = null,
  className = '',
}: ParticipationTrendChartProps) {
  const expandedTrend = React.useMemo(() => expandContinuousCalendar(trend,from,to),[trend,from,to])
  if (!trend || trend.length === 0) {
    return (
      <div className={`p-5 rounded-lg bg-slate-900/80 border border-slate-800 space-y-2 ${className}`}>
        <h2 className="text-base font-semibold text-white">Activity trend over time</h2>
        <p className="text-xs text-slate-400">No timestamped gameplay events recorded in this observation window.</p>
      </div>
    )
  }

  const maxStudents = Math.max(1, ...expandedTrend.map((t) => t.activeStudents))
  const midStudents = Math.round(maxStudents / 2)
  const chartHeight = 84

  return (
    <div className={`p-5 rounded-lg bg-slate-900/80 border border-slate-800 space-y-3 ${className}`}>
      <div className="flex items-baseline justify-between border-b border-slate-800 pb-2.5">
        <div>
          <h2 className="text-base font-semibold text-white">Daily interacting student volume</h2>
          <p className="text-xs text-slate-400 mt-0.5">Unique participating students per calendar day (Asia/Kolkata / IST)</p>
        </div>
        <span className="text-xs text-slate-400">
          {trend.length} active day{trend.length === 1 ? '' : 's'} · {expandedTrend.length} days plotted
        </span>
      </div>

      <div className="pt-2">
        <div className="flex items-stretch gap-2 w-full">
          {/* Quantitative Y-Axis Column */}
          <div className="flex flex-col justify-between items-end pr-1 text-[10px] font-mono text-slate-500 select-none pb-5 w-7 shrink-0">
            <span title={`Maximum: ${maxStudents}`}>{maxStudents}</span>
            <span title={`Midpoint: ${midStudents}`}>{midStudents}</span>
            <span title="Baseline: 0">0</span>
          </div>

          {/* Chart Plot Area with Gridlines and Contiguous Bars */}
          <div className="flex-1 relative overflow-x-auto pb-1">
            {/* Subtle Horizontal Dashed Reference Gridlines */}
            <div className="absolute inset-x-0 top-0 h-[84px] pointer-events-none flex flex-col justify-between">
              <div className="w-full border-b border-slate-800/80 border-dashed" />
              <div className="w-full border-b border-slate-800/60 border-dashed" />
              <div className="w-full border-b border-slate-700" />
            </div>

            {/* Day Columns */}
            <div className="flex items-end gap-1.5 h-[108px] min-w-full">
              {expandedTrend.map((point) => {
                const hasActivity = point.activeStudents > 0
                const barHeight = hasActivity
                  ? Math.max(6, Math.round((point.activeStudents / maxStudents) * chartHeight))
                  : 2

                return (
                  <div
                    key={point.date}
                    className="flex-1 min-w-[20px] max-w-[48px] flex flex-col items-center gap-1 group relative cursor-pointer"
                    title={hasActivity ? `${point.date}: ${point.activeStudents} recorded participants (${point.questionsAnswered} answers, ${point.boardsEnded} endings)` : `${point.date}: no recorded interaction; logging coverage unverified`}
                  >
                    {/* Volume label atop bar: directly readable for active days */}
                    <span
                      className={`text-[10px] tabular-nums font-mono font-bold leading-none ${
                        hasActivity ? 'text-emerald-300' : 'text-slate-600 opacity-0 group-hover:opacity-100 transition-opacity'
                      }`}
                    >
                      {hasActivity ? point.activeStudents : '—'}
                    </span>

                    {/* Bar slot */}
                    <div className="w-full bg-slate-800/40 rounded-t-sm flex items-end overflow-hidden h-[84px]">
                      <div
                        style={{ height: `${barHeight}px` }}
                        className={`w-full transition-colors rounded-t-sm ${
                          hasActivity
                            ? 'bg-emerald-500 hover:bg-emerald-400'
                            : 'bg-slate-800/80'
                        }`}
                      />
                    </div>

                    {/* Date label */}
                    <span
                      className={`text-[10px] whitespace-nowrap font-mono leading-none ${
                        hasActivity ? 'text-slate-300 font-semibold' : 'text-slate-500'
                      }`}
                    >
                      {point.date.slice(5)}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>

      <div className="text-[11px] text-slate-500 border-t border-slate-800/80 pt-2 flex items-center justify-between">
        <span>Quantitative Y-axis: 0 to {maxStudents} participating students</span>
        <span>Missing days have no recorded interaction; logging coverage is unverified. Scroll to see the full interval.</span>
      </div>
    </div>
  )
}
