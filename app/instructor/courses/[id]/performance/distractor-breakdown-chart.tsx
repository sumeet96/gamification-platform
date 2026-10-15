'use client'

import React, { useMemo } from 'react'
import type { ItemMisconception } from '@/lib/instructor/student-performance-stats'
import KeyTakeawayBadge from './key-takeaway-badge'

export interface DistractorBreakdownChartProps {
  item?: ItemMisconception
  stem?: string
  sourceTitle?: string
  firstAttemptAccuracyPct?: number
  trapDistractor?: {
    text: string
    selectionPct: number
  } | null
  optionsDistribution?: Array<{
    index: number
    text: string
    isCorrect: boolean
    count: number
    pct: number
  }>
  className?: string
}

export default function DistractorBreakdownChart({
  item,
  stem: propStem,
  sourceTitle: propSourceTitle,
  firstAttemptAccuracyPct: propFirstAttemptAccuracyPct,
  trapDistractor: propTrapDistractor,
  optionsDistribution: propOptionsDistribution,
  className = '',
}: DistractorBreakdownChartProps) {
  const stem = item?.stem ?? propStem ?? ''
  const sourceTitle = item?.sourceTitle ?? propSourceTitle ?? ''
  const firstAttemptAccuracy = item?.firstAttemptAccuracyPct ?? propFirstAttemptAccuracyPct ?? 0
  const trapDistractor = item?.trapDistractor ?? propTrapDistractor ?? null
  const options = useMemo(() => {
    return item?.optionsDistribution ?? propOptionsDistribution ?? []
  }, [item, propOptionsDistribution])

  // Geometry
  const barWidth = 420
  const barHeight = 22
  const barY = 5

  // Normalize widths so they sum exactly to barWidth
  const totalPct = options.reduce((sum, opt) => sum + opt.pct, 0) || 100

  let cumulativeX = 0
  const segments = options.map((opt) => {
    const rawWidth = (opt.pct / totalPct) * barWidth
    const width = Math.max(0, rawWidth)
    const currentX = cumulativeX
    cumulativeX += width

    const isTrap = Boolean(
      trapDistractor && !opt.isCorrect && opt.text === trapDistractor.text,
    )

    let fill = '#334155' // slate-700
    let stroke = '#475569'
    let textColor = 'fill-slate-300'

    if (opt.isCorrect) {
      fill = '#10b981' // emerald-500
      stroke = '#34d399'
      textColor = 'fill-white'
    } else if (isTrap) {
      fill = '#f59e0b' // amber-500
      stroke = '#fbbf24'
      textColor = 'fill-amber-950 font-black'
    }

    return {
      ...opt,
      isTrap,
      x: currentX,
      width,
      fill,
      stroke,
      textColor,
    }
  })

  const basisLabel = useMemo(() => {
    if (item?.attemptBasis === 'repeat') return 'Repeat Facility'
    if (item?.attemptBasis === 'all') return 'Overall Facility'
    return 'First-Attempt Facility'
  }, [item?.attemptBasis])

  // Takeaway annotation
  const takeawayMessage = useMemo(() => {
    if (trapDistractor && trapDistractor.selectionPct > 0) {
      return `Recorded wrong choice: ${trapDistractor.selectionPct}% of scored responses selected "${trapDistractor.text}". This is not a validated misconception.`
    }
    return `Option distribution: ${basisLabel} recorded at ${firstAttemptAccuracy}%.`
  }, [trapDistractor, firstAttemptAccuracy, basisLabel])

  return (
    <div className={`space-y-3 ${className}`}>
      {/* Question Header & Facility Badge */}
      <div className="flex items-start justify-between gap-3">
        {sourceTitle && (
          <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            {sourceTitle}
          </span>
        )}
        <span
          className="text-xs font-mono font-bold px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/20"
        >
          {firstAttemptAccuracy}% {basisLabel}
        </span>
      </div>

      {stem && <p className="text-sm font-medium text-slate-200 line-clamp-2">{stem}</p>}

      {/* SVG Stacked Proportional Horizontal Bar */}
      <div className="w-full">
        <svg
          viewBox={`0 0 ${barWidth} 32`}
          className="w-full h-auto select-none rounded-lg overflow-hidden"
          aria-label={`Options breakdown: ${firstAttemptAccuracy}% correct`}
        >
          {/* Base background track */}
          <rect x="0" y={barY} width={barWidth} height={barHeight} fill="#1e293b" rx="6" />

          {/* Stacked Option Segments */}
          {segments.map((seg, idx) => {
            if (seg.width <= 0) return null
            return (
              <g key={seg.index ?? idx}>
                <rect
                  x={seg.x}
                  y={barY}
                  width={seg.width}
                  height={barHeight}
                  fill={seg.fill}
                  stroke={seg.stroke}
                  strokeWidth="0.5"
                  className="transition-all duration-300"
                />
                {seg.width >= 24 && (
                  <text
                    x={seg.x + seg.width / 2}
                    y={barY + 15}
                    textAnchor="middle"
                    className={`text-[10px] font-mono font-bold ${seg.textColor}`}
                  >
                    {seg.pct}%
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>

      {/* Options Sub-Legend */}
      <div className="space-y-1.5 pt-1">
        {segments.map((opt) => (
          <div
            key={opt.index}
            className={`flex items-center justify-between text-xs px-2.5 py-1.5 rounded-md border ${
              opt.isCorrect
                ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-200'
                : opt.isTrap
                  ? 'bg-amber-500/10 border-amber-500/25 text-amber-200'
                  : 'bg-slate-900/50 border-slate-800 text-slate-300'
            }`}
          >
            <div className="flex items-center gap-2 truncate">
              {opt.isCorrect ? (
                <span className="text-emerald-400 font-bold shrink-0">✓</span>
              ) : opt.isTrap ? (
                <span className="text-amber-400 font-bold shrink-0">⚠️</span>
              ) : (
                <span className="text-slate-500 font-bold shrink-0">•</span>
              )}
              <span className={`truncate ${opt.isCorrect ? 'font-semibold' : ''}`}>
                {opt.text}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 font-mono text-[11px] ml-2">
              <span className="text-slate-400">{opt.count} picks</span>
              <span
                className={`font-bold ${
                  opt.isCorrect
                    ? 'text-emerald-400'
                    : opt.isTrap
                      ? 'text-amber-400'
                      : 'text-slate-400'
                }`}
              >
                ({opt.pct}%)
              </span>
            </div>
          </div>
        ))}
      </div>

      {/* 1-Sentence High-Signal Key Takeaway */}
      <KeyTakeawayBadge
        variant={trapDistractor ? 'amber' : 'emerald'}
        icon={trapDistractor ? 'alert' : 'sparkles'}
        title="Distractor Signal"
        message={takeawayMessage}
      />
    </div>
  )
}
