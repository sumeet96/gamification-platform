'use client'

import React, { useMemo } from 'react'
import type {
  AccuracyDistributionStats,
  StudentPerformanceRow,
} from '@/lib/instructor/student-performance-stats'
import { computeAccuracyDistribution } from '@/lib/instructor/student-performance-stats'

export interface AccuracyHistogramChartProps {
  distribution?: AccuracyDistributionStats
  students?: StudentPerformanceRow[]
  selectedBin?: number | null
  onSelectBin?: (binIndex: number | null) => void
  className?: string
  excludedCount?: number
  onSelectStudent?: (student:StudentPerformanceRow)=>void
}

export default function AccuracyHistogramChart({
  distribution,
  students,
  selectedBin = null,
  onSelectBin,
  className = '',
  excludedCount = 0,
  onSelectStudent,
}: AccuracyHistogramChartProps) {
  // Use provided distribution or compute from students rows
  const stats: AccuracyDistributionStats = useMemo(() => {
    if (distribution) return distribution
    if (students && students.length > 0) {
      const activeAccs = students
        .filter((s) => (s.scopedQuestionsAttempted ?? s.questionsAttempted) > 0)
        .map((s) => s.accuracyRate ?? s.accuracyPct)
      return computeAccuracyDistribution(activeAccs)
    }
    return computeAccuracyDistribution([])
  }, [distribution, students])

  const { bins, sampleSize } = stats
  const respondents=(students ?? []).filter(student=>(student.scopedQuestionsAttempted ?? student.questionsAttempted)>0)
  if (respondents.length>0 && respondents.length<=8) return <div className={`space-y-3 ${className}`}>
    {respondents.map(student=><button key={student.rollNumber} type="button" onClick={()=>onSelectStudent?.(student)} disabled={!onSelectStudent} className="block w-full rounded-lg p-2 text-left enabled:hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-emerald-400">
      <span className="flex flex-wrap justify-between gap-2 text-sm"><span className="font-medium text-slate-200">{student.name}</span><span className="tabular-nums text-slate-300">{student.scopedCorrectCount ?? '—'} / {student.scopedQuestionsAttempted ?? student.questionsAttempted} correct</span></span>
      <span className="mt-2 block h-2 overflow-hidden rounded bg-slate-800" aria-hidden="true"><span className="block h-full rounded bg-sky-500" style={{width:`${Math.max(0,Math.min(100,student.accuracyRate ?? student.accuracyPct ?? 0))}%`}} /></span>
    </button>)}
    <p className="text-xs text-slate-400">{sampleSize} students have checked answers; {excludedCount} have none for these filters. Bar length shows percent correct.</p>
  </div>
  if (sampleSize===0) return <p className="py-6 text-sm text-slate-400">No checked answers for these filters.</p>

  // Geometry
  const left = 40
  const plotWidth = 400
  const plotHeight = 140
  const baselineY = 175

  const maxCount = Math.max(1, ...bins.map((b) => b.count))
  const slotWidth = plotWidth / 5 // 80
  const barWidth = 62
  const barOffset = (slotWidth - barWidth) / 2 // 9

  // Factual descriptive synthesis (zero psychological, trait, or false mastery assertions)

  return (
    <div className={`flex flex-col justify-between space-y-4 ${className}`}>
      {/* SVG Frequency Distribution Visual */}
      <div className="w-full">
        <svg
          viewBox="0 0 460 215"
          className="w-full h-auto select-none overflow-visible"
          aria-label={`Accuracy histogram: ${sampleSize} students with checked answers`}
        >
          {/* Subtle Gridlines */}
          <line
            x1={left}
            y1={baselineY}
            x2={left + plotWidth}
            y2={baselineY}
            stroke="#334155"
            strokeWidth="1"
          />
          <line
            x1={left}
            y1={baselineY - plotHeight / 2}
            x2={left + plotWidth}
            y2={baselineY - plotHeight / 2}
            stroke="#1e293b"
            strokeDasharray="3,3"
            strokeWidth="1"
          />
          <line
            x1={left}
            y1={baselineY - plotHeight}
            x2={left + plotWidth}
            y2={baselineY - plotHeight}
            stroke="#1e293b"
            strokeDasharray="3,3"
            strokeWidth="1"
          />

          {/* Y-Axis Reference Labels */}
          <text
            x={left - 8}
            y={baselineY + 4}
            textAnchor="end"
            className="text-[10px] font-mono fill-slate-500"
          >
            0
          </text>
          <text
            x={left - 8}
            y={baselineY - plotHeight / 2 + 4}
            textAnchor="end"
            className="text-[10px] font-mono fill-slate-500"
          >
            {Math.round(maxCount / 2)}
          </text>
          <text
            x={left - 8}
            y={baselineY - plotHeight + 4}
            textAnchor="end"
            className="text-[10px] font-mono fill-slate-500"
          >
            {maxCount}
          </text>

          {/* Histogram Bins with Accessible Clickable Group Buttons */}
          {bins.map((bin, i) => {
            const barX = left + i * slotWidth + barOffset
            const barHeight = sampleSize > 0 ? (bin.count / maxCount) * (plotHeight - 15) : 0
            const barY = baselineY - barHeight
            const isSelected = selectedBin === i
            const isDimmed = selectedBin !== null && !isSelected

            const barFill =
              sampleSize === 0 || bin.count === 0
                ? '#334155'
                : isSelected
                  ? '#059669'
                  : isDimmed
                    ? '#0284c7'
                    : '#0284c7'

            const barStroke =
              sampleSize === 0 || bin.count === 0
                ? '#475569'
                : isSelected
                  ? '#34d399'
                  : isDimmed
                    ? '#0369a1'
                    : '#38bdf8'

            const barOpacity =
              sampleSize === 0 || bin.count === 0
                ? 0.5
                : isSelected
                  ? 1
                  : isDimmed
                    ? 0.35
                    : 0.85

            return (
              <g
                key={bin.tier}
                role="button"
                tabIndex={0}
                aria-label={`Bin ${bin.tier}: ${bin.count} students (${bin.pct}%). Click to filter student table.`}
                aria-pressed={isSelected}
                className="cursor-pointer focus:outline-none group/bin"
                onClick={() => onSelectBin?.(isSelected ? null : i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onSelectBin?.(isSelected ? null : i)
                  }
                }}
              >
                {/* Bar Rectangle */}
                <rect
                  x={barX}
                  y={sampleSize > 0 && bin.count > 0 ? barY : baselineY - 2}
                  width={barWidth}
                  height={sampleSize > 0 && bin.count > 0 ? barHeight : 2}
                  fill={barFill}
                  fillOpacity={barOpacity}
                  stroke={barStroke}
                  strokeWidth={isSelected ? '2' : '1'}
                  rx="3"
                  className="transition-all duration-200"
                />

                {/* Count & Percentage Atop Bar */}
                {sampleSize > 0 && bin.count > 0 && (
                  <text
                    x={barX + barWidth / 2}
                    y={barY - 6}
                    textAnchor="middle"
                    className={`text-[10px] font-mono font-bold transition-opacity ${
                      isSelected ? 'fill-emerald-300' : isDimmed ? 'fill-slate-500' : 'fill-white'
                    }`}
                  >
                    {bin.count} ({bin.pct}%)
                  </text>
                )}

                {/* X-Axis Tier Label */}
                <text
                  x={barX + barWidth / 2}
                  y={baselineY + 16}
                  textAnchor="middle"
                  className={`text-[10px] font-medium transition-colors ${
                    isSelected ? 'fill-emerald-300 font-semibold' : 'fill-slate-400'
                  }`}
                >
                  {bin.tier}
                </text>
              </g>
            )
          })}

        </svg>
      </div>

      <p className="text-xs text-slate-400">{sampleSize} students have checked answers; {excludedCount} have none for these filters. Select a bar to see those students.</p>
    </div>
  )
}
