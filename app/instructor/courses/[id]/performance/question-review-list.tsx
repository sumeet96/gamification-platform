'use client'

import React, { useState } from 'react'
import { ChevronDown, ChevronUp, CheckCircle2, AlertCircle } from 'lucide-react'
import type { ItemMisconception } from '@/lib/instructor/student-performance-stats'

export interface QuestionReviewListProps {
  items: ItemMisconception[]
  className?: string
}

export default function QuestionReviewList({
  items,
  className = '',
}: QuestionReviewListProps) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(items[0]?.itemId ?? null)

  if (!items || items.length === 0) {
    return (
      <div className={`p-6 rounded-lg bg-slate-900 border border-slate-800 text-center ${className}`}>
        <p className="text-sm text-slate-400">No question response data recorded in this scope.</p>
      </div>
    )
  }

  const selectedItem = items.find((i) => i.itemId === selectedItemId) ?? items[0]

  return (
    <div className={`grid grid-cols-1 lg:grid-cols-12 gap-6 ${className}`}>
      {/* Ranked Question List Column */}
      <div className="lg:col-span-5 space-y-2.5">
        <div className="flex items-center justify-between pb-1">
          <h3 className="text-sm font-semibold text-slate-300">Questions to review</h3>
          <span className="text-xs text-slate-500">{items.length} ranked items</span>
        </div>

        <div className="space-y-2">
          {items.map((item, idx) => {
            const isSelected = item.itemId === selectedItemId
            const accuracy = item.firstAttemptAccuracyPct
            const responsesCount = item.firstAttemptCount

            return (
              <button
                key={item.itemId}
                type="button"
                onClick={() => setSelectedItemId(item.itemId)}
                className={`w-full text-left p-3 rounded-lg border transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-slate-800/90 border-emerald-500/50 shadow-sm'
                    : 'bg-slate-900/60 border-slate-800/80 hover:bg-slate-800/40 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-semibold px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700/60">
                    #{idx + 1} · {item.sourceTitle}
                  </span>
                  <div className="flex items-center gap-1.5 text-xs tabular-nums">
                    <span className="font-semibold text-slate-300">
                      {accuracy}% correct
                    </span>
                    <span className="text-slate-500">({responsesCount} resp)</span>
                  </div>
                </div>

                <p className="text-xs text-slate-200 line-clamp-2 leading-relaxed">
                  {item.stem}
                </p>

                {item.mostSelectedWrongOption && (
                  <p className="text-[11px] text-amber-400/90 mt-1.5 flex items-center gap-1 line-clamp-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                    Most-selected wrong choice{item.mostSelectedWrongOption.isTie ? 's (tie)' : ''}: {item.mostSelectedWrongOption.text} ({item.mostSelectedWrongOption.selectionPct}%)
                  </p>
                )}
              </button>
            )
          })}
        </div>
      </div>

      {/* Selected Question Detail & Aligned Choice Bars */}
      <div className="lg:col-span-7 p-5 rounded-lg bg-slate-900/90 border border-slate-800 space-y-4">
        {selectedItem ? (
          <>
            <div>
              <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                <span className="text-xs font-medium text-slate-400">
                  {selectedItem.sourceTitle} · Item detail
                </span>
                {selectedItem.isSparseEvidence && (
                  <span className="text-[11px] px-2 py-0.5 rounded bg-amber-950/60 border border-amber-800/60 text-amber-300">
                    Early responses (sparse sample)
                  </span>
                )}
              </div>
              <h3 className="text-sm font-medium text-white leading-snug">
                {selectedItem.stem}
              </h3>
            </div>

            {/* Answer Choices Track */}
            <div className="space-y-3 pt-2">
              <div className="text-xs font-semibold text-slate-300 flex items-center justify-between border-b border-slate-800 pb-1.5">
                <span>Answer choice breakdown</span>
                <span className="text-slate-400 font-normal">
                  {selectedItem.totalEligibleResponses ?? selectedItem.firstAttemptCount} scored responses
                </span>
              </div>

              <div className="space-y-2.5">
                {selectedItem.optionsDistribution.map((opt) => {
                  const isTopWrong = Boolean(selectedItem.mostSelectedWrongOption && !opt.isCorrect && opt.count === selectedItem.mostSelectedWrongOption.count)
                  const barColor = opt.isCorrect
                    ? 'bg-emerald-500'
                    : isTopWrong
                    ? 'bg-amber-500'
                    : 'bg-slate-600'

                  return (
                    <div key={opt.index} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 text-slate-200">
                          {opt.isCorrect && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
                          <span className={opt.isCorrect ? 'font-medium text-emerald-300' : ''}>
                            {opt.text}
                          </span>
                        </div>
                        <span className="tabular-nums text-slate-400 text-xs shrink-0">
                          {opt.count} ({opt.pct}%)
                        </span>
                      </div>

                      {/* Bar Track */}
                      <div className="h-2 w-full bg-slate-800 rounded-sm overflow-hidden flex">
                        <div
                          style={{ width: `${Math.max(0, Math.min(100, opt.pct))}%` }}
                          className={`h-full rounded-sm transition-all ${barColor}`}
                        />
                      </div>

                      {opt.isCorrect && (
                        <p className="text-[11px] text-emerald-400/90 font-medium">Keyed correct answer</p>
                      )}
                      {isTopWrong && (
                        <p className="text-[11px] text-amber-400/90">
                          Most-selected wrong option{selectedItem.mostSelectedWrongOption?.isTie ? ' (tied)' : ''}
                        </p>
                      )}
                    </div>
                  )
                })}
              </div>
              <p className="text-xs text-slate-400">
                {selectedItem.unselectedCount ?? 0} scored responses have no recorded choice;
                {' '}{selectedItem.invalidOptionCount ?? 0} have an invalid option index.
                {' '}{selectedItem.unscoredCount ?? 0} unscored responses are excluded from these percentages.
              </p>
            </div>

            <div className="text-[11px] text-slate-500 border-t border-slate-800/80 pt-2 flex items-center justify-between">
              <span>Bar length = share of scored responses (0–100%)</span>
              <span>Responses / responder: {selectedItem.avgAttemptsPerStudent}</span>
            </div>
          </>
        ) : (
          <p className="text-xs text-slate-400">Select a question to inspect answer distribution.</p>
        )}
      </div>
    </div>
  )
}
