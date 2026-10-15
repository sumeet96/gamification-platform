'use client'

import React from 'react'
import type { ParticipationBreakdown } from '@/lib/instructor/student-performance-stats'
import KeyTakeawayBadge from './key-takeaway-badge'

export interface ParticipationDonutChartProps {
  totalRoster: number
  claimedCount: number
  activeStudentCount: number
  participationPct: number
  breakdown?: ParticipationBreakdown
  className?: string
}

export default function ParticipationDonutChart({
  totalRoster,
  claimedCount,
  activeStudentCount,
  participationPct,
  breakdown,
  className = '',
}: ParticipationDonutChartProps) {
  const safeRoster = Math.max(0, totalRoster)
  const activeCount = breakdown ? breakdown.active.count : Math.max(0, activeStudentCount)
  const claimedInactiveCount = breakdown
    ? breakdown.claimedInactive.count
    : Math.max(0, Math.min(safeRoster, claimedCount) - activeCount)
  const unclaimedCount = breakdown
    ? breakdown.unclaimed.count
    : Math.max(0, safeRoster - Math.min(safeRoster, claimedCount))

  const total = Math.max(0, breakdown ? breakdown.totalRoster : safeRoster)
  const safeTotal = Math.max(1, total)

  const activePct = total > 0 ? Math.round((activeCount / safeTotal) * 100) : 0
  const claimedInactivePct = total > 0 ? Math.round((claimedInactiveCount / safeTotal) * 100) : 0
  const unclaimedPct = total > 0 ? Math.max(0, 100 - activePct - claimedInactivePct) : 0
  const claimedPct = total > 0 ? Math.round((Math.min(safeRoster, claimedCount) / safeTotal) * 100) : 0

  // Geometry
  const radius = 68
  const strokeWidth = 24
  const circumference = 2 * Math.PI * radius // ~427.2566

  const activeLen = (activeCount / safeTotal) * circumference
  const claimedInactiveLen = (claimedInactiveCount / safeTotal) * circumference
  const unclaimedLen = (unclaimedCount / safeTotal) * circumference

  const takeawayMessage =
    total === 0
      ? 'Course roster is empty. No enrollments have been loaded yet.'
      : `${claimedPct}% of roster claimed (${Math.min(safeRoster, claimedCount)}/${safeRoster}); ${participationPct}% active in gameplay sessions.`

  return (
    <div className={`flex flex-col justify-between space-y-4 ${className}`}>
      <div className="flex flex-col sm:flex-row items-center justify-between gap-6">
        {/* SVG Donut Visual */}
        <div className="relative w-44 h-44 shrink-0 flex items-center justify-center">
          <svg
            viewBox="0 0 200 200"
            className="w-full h-full transform -rotate-90 select-none"
            aria-label={`Participation donut: ${participationPct}% active`}
          >
            {/* Background Track / Zero-State Ring */}
            <circle
              cx="100"
              cy="100"
              r={radius}
              fill="none"
              stroke="#1e293b" // slate-800
              strokeWidth={strokeWidth}
            />

            {total > 0 && (
              <>
                {/* Segment 1: Active Learners (Emerald) */}
                {activeCount > 0 && (
                  <circle
                    cx="100"
                    cy="100"
                    r={radius}
                    fill="none"
                    stroke="#10b981" // emerald-500
                    strokeWidth={strokeWidth}
                    strokeDasharray={`${activeLen} ${circumference - activeLen}`}
                    strokeDashoffset={0}
                    strokeLinecap="butt"
                    className="transition-all duration-500"
                  />
                )}

                {/* Segment 2: Claimed Inactive (Sky) */}
                {claimedInactiveCount > 0 && (
                  <circle
                    cx="100"
                    cy="100"
                    r={radius}
                    fill="none"
                    stroke="#38bdf8" // sky-400
                    strokeWidth={strokeWidth}
                    strokeDasharray={`${claimedInactiveLen} ${circumference - claimedInactiveLen}`}
                    strokeDashoffset={-activeLen}
                    strokeLinecap="butt"
                    className="transition-all duration-500"
                  />
                )}

                {/* Segment 3: Unclaimed Roster (Slate) */}
                {unclaimedCount > 0 && (
                  <circle
                    cx="100"
                    cy="100"
                    r={radius}
                    fill="none"
                    stroke="#475569" // slate-600
                    strokeWidth={strokeWidth}
                    strokeDasharray={`${unclaimedLen} ${circumference - unclaimedLen}`}
                    strokeDashoffset={-(activeLen + claimedInactiveLen)}
                    strokeLinecap="butt"
                    className="transition-all duration-500"
                  />
                )}
              </>
            )}
          </svg>

          {/* Center Callout Overlay */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
            <span className="text-2xl font-black text-white tracking-tight">
              {participationPct}%
            </span>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mt-0.5">
              Active
            </span>
            <span className="text-[11px] font-mono text-emerald-400 font-semibold mt-0.5">
              {activeCount} of {safeRoster}
            </span>
          </div>
        </div>

        {/* Legend Stack */}
        <div className="flex-1 w-full space-y-2.5">
          <div className="flex items-center justify-between p-2 rounded-lg bg-slate-900/60 border border-slate-800 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
              <span className="font-medium text-slate-200">Active Learners</span>
            </div>
            <div className="flex items-center gap-2 font-mono">
              <span className="font-bold text-white">{activeCount}</span>
              <span className="text-emerald-400 text-[11px] font-semibold">({activePct}%)</span>
            </div>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-slate-900/60 border border-slate-800 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-sky-400 shrink-0" />
              <span className="font-medium text-slate-200">Claimed Inactive</span>
            </div>
            <div className="flex items-center gap-2 font-mono">
              <span className="font-bold text-white">{claimedInactiveCount}</span>
              <span className="text-sky-400 text-[11px] font-semibold">({claimedInactivePct}%)</span>
            </div>
          </div>

          <div className="flex items-center justify-between p-2 rounded-lg bg-slate-900/60 border border-slate-800 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-500 shrink-0" />
              <span className="font-medium text-slate-200">Unclaimed Roster</span>
            </div>
            <div className="flex items-center gap-2 font-mono">
              <span className="font-bold text-white">{unclaimedCount}</span>
              <span className="text-slate-400 text-[11px] font-semibold">({unclaimedPct}%)</span>
            </div>
          </div>
        </div>
      </div>

      {/* 1-Sentence High-Signal Key Takeaway */}
      <KeyTakeawayBadge
        variant="emerald"
        icon="users"
        title="Engagement Funnel"
        message={takeawayMessage}
      />
    </div>
  )
}
