'use client'

import React from 'react'

export interface ParticipationCompositionBarsProps {
  totalRoster: number
  claimedCount: number
  activeStudentCount: number
  selectedFilter?: 'all' | 'not-joined' | 'joined' | 'played'
  onSelectFilter?: (filter: 'all' | 'not-joined' | 'joined' | 'played') => void
  className?: string
}

export default function ParticipationCompositionBars({
  totalRoster,
  claimedCount,
  activeStudentCount,
  selectedFilter = 'all',
  onSelectFilter,
  className = '',
}: ParticipationCompositionBarsProps) {
  const safeRoster = Math.max(0, totalRoster)
  const safeClaimed = Math.min(safeRoster, Math.max(0, claimedCount))
  const played = Math.min(safeClaimed, Math.max(0, activeStudentCount))
  const joinedNoPlay = Math.max(0, safeClaimed - played)
  const notJoined = Math.max(0, safeRoster - safeClaimed)

  const participationPct = safeRoster > 0 ? Math.round((played / safeRoster) * 100) : 0

  const handleClick = (key: 'not-joined' | 'joined' | 'played') => {
    if (!onSelectFilter) return
    if (selectedFilter === key) {
      onSelectFilter('all')
    } else {
      onSelectFilter(key)
    }
  }

  const readings: Record<string, string> = {
    'all': safeRoster === 0
      ? 'Course roster is empty. No enrollments have been loaded.'
      : `${played} of ${safeRoster} students have recorded gameplay; ${safeRoster - played} have neither in this scope.`,
    'not-joined': `${notJoined} students have not linked an account. Check expected access and onboarding before interpreting non-use.`,
    'joined': `${joinedNoPlay} students have joined but have no recorded answers or board outcomes in this scope.`,
    'played': `${played} students have recorded answers or board outcomes in this scope. Their responses provide the evidence shown here.`,
  }

  return (
    <div className={`space-y-4 ${className}`}>
      <div className="flex items-baseline justify-between">
        <div>
          <h2 className="text-base font-semibold text-white">How much of the class has participated?</h2>
          <p className="text-xs text-slate-400 mt-0.5">Students out of the full roster · account and gameplay status</p>
        </div>
        <div className="text-right">
          <span className="text-2xl font-bold text-white tabular-nums">{participationPct}%</span>
          <span className="text-xs text-slate-400 ml-1.5 font-medium">participated</span>
        </div>
      </div>

      {/* Stacked Composition Bar */}
      <div className="h-7 w-full flex rounded-md overflow-hidden bg-slate-800/80 p-0.5 gap-0.5">
        {safeRoster === 0 ? (
          <div className="w-full h-full bg-slate-800 rounded flex items-center justify-center text-xs text-slate-500">
            No roster data
          </div>
        ) : (
          <>
            {notJoined > 0 && (
              <button
                type="button"
                onClick={() => handleClick('not-joined')}
                title={`Not joined: ${notJoined} students`}
                style={{ flex: notJoined }}
                className={`h-full transition-opacity cursor-pointer bg-slate-500 hover:opacity-90 rounded-sm ${
                  selectedFilter === 'not-joined' ? 'ring-2 ring-white ring-inset' : ''
                }`}
              />
            )}
            {joinedNoPlay > 0 && (
              <button
                type="button"
                onClick={() => handleClick('joined')}
                title={`Joined, no gameplay: ${joinedNoPlay} students`}
                style={{ flex: joinedNoPlay }}
                className={`h-full transition-opacity cursor-pointer bg-sky-500 hover:opacity-90 rounded-sm ${
                  selectedFilter === 'joined' ? 'ring-2 ring-white ring-inset' : ''
                }`}
              />
            )}
            {played > 0 && (
              <button
                type="button"
                onClick={() => handleClick('played')}
                title={`Recorded gameplay: ${played} students`}
                style={{ flex: played }}
                className={`h-full transition-opacity cursor-pointer bg-emerald-500 hover:opacity-90 rounded-sm ${
                  selectedFilter === 'played' ? 'ring-2 ring-white ring-inset' : ''
                }`}
              />
            )}
          </>
        )}
      </div>

      {/* Legend & Breakdown Rows */}
      <div className="space-y-1.5 pt-1">
        <button
          type="button"
          onClick={() => handleClick('not-joined')}
          className={`w-full flex items-center justify-between py-1 px-2 rounded text-xs transition-colors cursor-pointer text-left ${
            selectedFilter === 'not-joined' ? 'bg-slate-800 font-semibold text-white' : 'hover:bg-slate-800/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-500 shrink-0" />
            <span>Not joined</span>
          </div>
          <span className="tabular-nums font-medium text-slate-400">
            {notJoined} / {safeRoster}
          </span>
        </button>

        <button
          type="button"
          onClick={() => handleClick('joined')}
          className={`w-full flex items-center justify-between py-1 px-2 rounded text-xs transition-colors cursor-pointer text-left ${
            selectedFilter === 'joined' ? 'bg-slate-800 font-semibold text-white' : 'hover:bg-slate-800/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-sm bg-sky-500 shrink-0" />
            <span>Joined, no recorded gameplay</span>
          </div>
          <span className="tabular-nums font-medium text-slate-400">
            {joinedNoPlay} / {safeRoster}
          </span>
        </button>

        <button
          type="button"
          onClick={() => handleClick('played')}
          className={`w-full flex items-center justify-between py-1 px-2 rounded text-xs transition-colors cursor-pointer text-left ${
            selectedFilter === 'played' ? 'bg-slate-800 font-semibold text-white' : 'hover:bg-slate-800/50 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 shrink-0" />
            <span>Recorded gameplay</span>
          </div>
          <span className="tabular-nums font-medium text-slate-400">
            {played} / {safeRoster}
          </span>
        </button>
      </div>

      {/* Observation Annotation */}
      <div className="text-xs text-slate-400 border-t border-slate-800/80 pt-2.5 min-h-[36px] italic">
        {readings[selectedFilter] ?? readings.all}
      </div>
    </div>
  )
}
