'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { BookOpen, Check, Plus, X } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'

// Course switcher + "join another course" form for the dashboard.
//
// WHY SWITCHING RESETS THE GAME SESSION
//
// The experimental arm is drawn per ENROLLMENT (lib/game/experimental-arm.ts:
// "the arm belongs to the (student, course) pair"), so a student in two courses
// carries two independent assignments, and the time dose their games run under
// changes when they switch.
//
// A round is client state that spans several requests. Without a reset, a round
// begun under one course's arm could be answered and scored after a switch,
// under the other course's dose -- a data point belonging to neither condition,
// in the table that IS the research output. So every switch calls
// resetSession(), the same thing a fresh login does, and the round in progress
// is abandoned rather than carried across.
//
// This is a UI-side guard, not the enforcement. The server resolves the course
// and the arm together from one row on every request
// (lib/auth/current-student.ts), so a switch mid-flight cannot produce a
// mismatched pair server-side; what this prevents is the student LOSING a round
// silently, or continuing one whose earlier answers were scored differently.

export interface EnrolledCourse {
  id: string
  name: string
  joinCode: string
}

export default function CourseSwitcher({
  courses,
  activeCourseId,
}: {
  courses: EnrolledCourse[]
  activeCourseId: string | null
}) {
  const router = useRouter()
  const { resetSession } = useGame()
  const [busy, setBusy] = useState(false)
  const [showJoin, setShowJoin] = useState(false)
  const [joinCode, setJoinCode] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  const active = courses.find((c) => c.id === activeCourseId) ?? courses[0] ?? null

  const switchTo = async (courseId: string) => {
    if (busy || courseId === active?.id) {
      setOpen(false)
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/courses/active', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ courseId }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setError(data.error || 'Could not switch course.')
        setBusy(false)
        return
      }
      // See the header: the arm changes with the course, so the round in
      // progress must not survive the switch.
      resetSession()
      setOpen(false)
      router.refresh()
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const join = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/courses/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ joinCode }),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setError(data.error || 'Could not join that course.')
        setBusy(false)
        return
      }
      // The route already switched the active course to the one just joined.
      resetSession()
      setJoinCode('')
      setShowJoin(false)
      router.refresh()
    } catch {
      setError('Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-2 flex-wrap">
        {active ? (
          <button
            type="button"
            onClick={() => courses.length > 1 && setOpen((v) => !v)}
            disabled={busy}
            aria-expanded={courses.length > 1 ? open : undefined}
            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 text-sm font-semibold transition-colors ${
              courses.length > 1 ? 'hover:bg-emerald-500/20 cursor-pointer' : 'cursor-default'
            } disabled:opacity-50`}
          >
            <BookOpen className="w-4 h-4" />
            {active.name} <span className="opacity-60">({active.joinCode})</span>
            {courses.length > 1 && <span className="opacity-60 ml-1">▾</span>}
          </button>
        ) : (
          <div />
        )}

        <button
          type="button"
          onClick={() => {
            setShowJoin((v) => !v)
            setError('')
          }}
          disabled={busy}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-300 text-sm font-semibold hover:bg-slate-800 hover:text-white transition-colors disabled:opacity-50"
        >
          {showJoin ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          {showJoin ? 'Cancel' : 'Add a course'}
        </button>
      </div>

      {open && courses.length > 1 && (
        <div className="absolute z-20 mt-2 w-72 rounded-xl bg-slate-900 border border-slate-700/70 shadow-xl p-1">
          {courses.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => switchTo(c.id)}
              disabled={busy}
              className="w-full text-left px-3 py-2 rounded-lg hover:bg-slate-800 transition-colors flex items-center justify-between gap-2 disabled:opacity-50"
            >
              <span className="text-sm text-slate-200">
                {c.name} <span className="text-slate-500">({c.joinCode})</span>
              </span>
              {c.id === active?.id && <Check className="w-4 h-4 text-emerald-400 shrink-0" />}
            </button>
          ))}
        </div>
      )}

      {showJoin && (
        <form onSubmit={join} className="mt-3 flex items-center gap-2 flex-wrap">
          <input
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
            placeholder="Join code, e.g. DT-2026"
            aria-label="Course join code"
            className="bg-slate-800/60 border border-slate-700/50 rounded-lg px-3 py-1.5 text-sm text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-2 focus:ring-emerald-500/20 outline-none"
          />
          <button
            type="submit"
            disabled={busy || joinCode.trim() === ''}
            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {busy ? 'Joining…' : 'Join'}
          </button>
          <p className="w-full text-xs text-slate-500">
            You&apos;ll need to already be on that course&apos;s class list under your own roll number.
          </p>
        </form>
      )}

      {error && (
        <p className="mt-2 text-sm text-red-300 max-w-md" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
