'use client'

import React from 'react'
import type { GameOutcomeSummary } from '@/lib/instructor/student-performance-stats'

export interface GameBreakdownPanelProps {
  gameOutcomes?: GameOutcomeSummary[]
  className?: string
}

export default function GameBreakdownPanel({
  gameOutcomes = [],
  className = '',
}: GameBreakdownPanelProps) {
  if (!gameOutcomes || gameOutcomes.length === 0) {
    return null
  }

  return (
    <div className={`p-5 rounded-lg bg-slate-900/80 border border-slate-800 space-y-4 ${className}`}>
      <div className="flex items-baseline justify-between border-b border-slate-800 pb-2.5">
        <div>
          <h2 className="text-base font-semibold text-white">What happened across games?</h2>
          <p className="text-xs text-slate-400 mt-0.5">Item answers use the selected response basis. Board starts and endings use their own timestamps; open counts refer to starts in this window still open as-of.</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3.5">
        {gameOutcomes.map((game) => (
          <div
            key={game.gameType}
            className="p-3.5 rounded-md bg-slate-950/60 border border-slate-800/80 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">{game.displayName}</span>
              <span
                className={`text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded border ${
                  game.isAvailable
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                    : 'bg-slate-800 text-slate-400 border-slate-700'
                }`}
              >
                {game.isAvailable ? 'Currently ready' : 'Readiness not confirmed'}
              </span>
            </div>

            {game.gameType === 'quiz' || game.gameType === 'choose-word' ? (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400 block">Scored responses</span>
                  <span className="text-sm font-bold text-white tabular-nums">{game.startedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Correct</span>
                  <span className="text-sm font-bold text-emerald-400 tabular-nums">{game.solvedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Incorrect</span>
                  <span className="text-sm font-bold text-slate-300 tabular-nums">{game.unsolvedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Accuracy</span>
                  <span className="text-sm font-bold text-sky-400 tabular-nums">
                    {game.startedCount > 0 ? `${Math.round((game.solvedCount / game.startedCount) * 100)}%` : '—'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[11px] text-slate-400 block">Boards Started</span>
                  <span className="text-sm font-bold text-white tabular-nums">{game.startedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Solved</span>
                  <span className="text-sm font-bold text-emerald-400 tabular-nums">{game.solvedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Unsolved</span>
                  <span className="text-sm font-bold text-slate-300 tabular-nums">{game.unsolvedCount}</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400 block">Expired</span>
                  <span className="text-sm font-bold text-amber-400 tabular-nums">{game.expiredCount}</span>
                </div>
              </div>
            )}
            <p className="text-[11px] text-slate-400">{game.gameType==='quiz' || game.gameType==='choose-word' ? `${game.unscoredCount ?? 0} unscored responses` : `${game.openCount ?? 0} starts still open · ${game.unknownReleaseCount ?? 0} starts with unknown release`}</p>
            <p className="text-[11px] text-slate-500">{game.interactionEventCount ?? 0} accepted interaction event records (not a count of clicks).</p>
          </div>
        ))}
      </div>
    </div>
  )
}
