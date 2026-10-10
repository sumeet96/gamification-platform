'use client'

import { useActionState } from 'react'
import { Timer, Clock, ArrowRightLeft, ShieldAlert } from 'lucide-react'
import GlassPanel from '@/components/GlassPanel'
import { updateSectionTimerSetting, type SectionTimerState } from './roster/roster-actions'

export interface SectionTimerInfo {
  section: string
  timerArm: 'time-tight' | 'time-off'
  studentCount: number
  claimedCount: number
}

const initialState: SectionTimerState = { success: false }

function SectionRow({
  courseId,
  info,
}: {
  courseId: number
  info: SectionTimerInfo
}) {
  const [state, formAction, isPending] = useActionState(updateSectionTimerSetting, initialState)
  const isTimed = info.timerArm === 'time-tight'
  const nextArm = isTimed ? 'time-off' : 'time-tight'

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-slate-900/60 border border-slate-800">
      <div className="space-y-1">
        <div className="flex items-center gap-2.5">
          <span className="font-bold text-white text-base">{info.section}</span>
          {isTimed ? (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
              <Timer className="w-3.5 h-3.5" />
              Timed
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-700/50 text-slate-300 border border-slate-600/50">
              <Clock className="w-3.5 h-3.5" />
              Untimed
            </span>
          )}
        </div>
        <p className="text-xs text-slate-400">
          {info.studentCount} student{info.studentCount !== 1 ? 's' : ''}
          {info.claimedCount > 0 && ` (${info.claimedCount} signed up)`} •{' '}
          {isTimed ? 'Students receive strict timer countdowns' : 'Students play without timer pressure'}
        </p>
        {state.error && <p className="text-xs text-rose-400">{state.error}</p>}
      </div>

      <form action={formAction} className="shrink-0">
        <input type="hidden" name="courseId" value={courseId} />
        <input type="hidden" name="section" value={info.section} />
        <input type="hidden" name="timerArm" value={nextArm} />
        <button
          type="submit"
          disabled={isPending}
          className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
            isTimed
              ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
              : 'bg-amber-500 hover:bg-amber-400 text-slate-950 shadow-xs'
          }`}
        >
          <ArrowRightLeft className="w-3.5 h-3.5" />
          {isPending
            ? 'Updating...'
            : isTimed
            ? 'Switch to Untimed'
            : 'Switch to Timed'}
        </button>
      </form>
    </div>
  )
}

export default function SectionTimerControls({
  courseId,
  sections,
}: {
  courseId: number
  sections: SectionTimerInfo[]
}) {
  if (sections.length === 0) return null

  return (
    <GlassPanel className="p-6">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Timer className="w-5 h-5 text-amber-400" />
            Section Timer Settings
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Configure Timed vs Untimed rules per section. Each section experiences uniform rules across all timed games
            (Quiz, Match, Choose the Word, Crossword). Standings are ranked separately per section.
          </p>
        </div>
      </div>

      <div className="space-y-3">
        {sections.map((sec) => (
          <SectionRow key={sec.section} courseId={courseId} info={sec} />
        ))}
      </div>
    </GlassPanel>
  )
}
