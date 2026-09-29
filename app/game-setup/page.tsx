'use client'

import { Suspense, useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { ChevronLeft, Zap, Timer, Sparkles } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { useExperimentalArm } from '@/lib/game/use-experimental-arm'
import { FIXED_DIFFICULTY, POINTS_CORRECT, PENALTY_WRONG, roundLength, QUIZ_OWNER_ID, type Mode } from '@/lib/game/engine'

function SetupInner() {
  const router = useRouter()
  const params = useSearchParams()
  const { setConfig } = useGame()

  const initialMode: Mode = params.get('mode') === 'rapid' ? 'rapid' : 'normal'
  const [modeChoice, setModeChoice] = useState<Mode>(initialMode)
  // The lever is no longer a student choice -- it comes from the arm the
  // server assigned at signup (lib/game/experimental-arm.server.ts), read via
  // the shared client hook (lib/game/use-experimental-arm.ts), which itself
  // calls the server-authoritative /api/auth/me (never a cookie or
  // request-body claim). `resolved` gates Start below: an unassigned or
  // not-yet-resolved student sees the inert 'none' lever, never a live one
  // seated by racing the fetch.
  const { lever, timeDose, resolved, failed } = useExperimentalArm()

  // `roundLength(mode)` is the NOMINAL round size. The round itself runs
  // `Math.min(roundLength(mode), pool.length)` (app/quiz/page.tsx -- see its comment
  // there), so with a pool smaller than the nominal size this screen used to promise
  // 20 questions while the round delivered 14. The round length was never wrong; the
  // PROMISE was. GET /api/questions/count reports how many the student's course can
  // actually serve, under exactly the serving route's filters, without serving any
  // content -- this page is a Client Component and cannot query the database itself.
  //
  // `null` means "not known yet, or the count failed": fall back to the nominal
  // number rather than rendering 0 or a spinner. A wrong-but-plausible promise for a
  // moment is better than a broken-looking screen, and Start is NEVER gated on this
  // -- an unreachable count must not stop a student playing.
  const [servable, setServable] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    fetch('/api/questions/count')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || data.ok !== true || typeof data.count !== 'number') return
        setServable(data.count)
      })
      .catch(() => {
        /* leave it null -- the nominal number below is the fallback */
      })
    return () => {
      cancelled = true
    }
  }, [])

  const start = () => {
    if (!resolved) return
    setConfig({ mode: modeChoice, lever, fixedDifficulty: FIXED_DIFFICULTY, ownerGameId: QUIZ_OWNER_ID, timeDose })
    router.push('/quiz')
  }

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-2xl">
        <button
          onClick={() => router.push('/')}
          className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors mb-8"
        >
          <ChevronLeft className="w-5 h-5" />
          <span className="text-sm font-semibold">Back</span>
        </button>

        <div className="mb-10 text-center">
          <h1 className="text-4xl font-black text-white mb-2">Configure Your Challenge</h1>
          <p className="text-slate-400">Choose your round length and review your challenge lever, then start</p>
        </div>

        {/* Round Length */}
        <div className="mb-8">
          <h2 className="text-white font-black text-xl mb-4">Round Length</h2>
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setModeChoice('normal')}
              className={`relative rounded-2xl p-1 transition-all duration-300 ${modeChoice === 'normal' ? 'ring-2 ring-sky-400 shadow-lg shadow-sky-500/20' : 'border border-slate-700/50'}`}
            >
              <div className={`rounded-xl px-6 py-5 transition-all duration-300 ${modeChoice === 'normal' ? 'bg-gradient-to-br from-sky-600/20 to-sky-700/10' : 'bg-slate-800/50 hover:bg-slate-800/70'}`}>
                <Sparkles className={`w-8 h-8 mb-3 ${modeChoice === 'normal' ? 'text-sky-400' : 'text-slate-500'}`} />
                <h3 className={`font-black text-sm ${modeChoice === 'normal' ? 'text-sky-300' : 'text-slate-300'}`}>Full Practice</h3>
                <p className={`text-xs mt-2 ${modeChoice === 'normal' ? 'text-sky-200/70' : 'text-slate-500'}`}>
                  {servable === null ? '20 questions' : `${Math.min(20, servable)} questions`} • Comprehensive session
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => setModeChoice('rapid')}
              className={`relative rounded-2xl p-1 transition-all duration-300 ${modeChoice === 'rapid' ? 'ring-2 ring-fuchsia-400 shadow-lg shadow-fuchsia-500/20' : 'border border-slate-700/50'}`}
            >
              <div className={`rounded-xl px-6 py-5 transition-all duration-300 ${modeChoice === 'rapid' ? 'bg-gradient-to-br from-fuchsia-600/20 to-fuchsia-700/10' : 'bg-slate-800/50 hover:bg-slate-800/70'}`}>
                <Zap className={`w-8 h-8 mb-3 ${modeChoice === 'rapid' ? 'text-fuchsia-400' : 'text-slate-500'}`} />
                <h3 className={`font-black text-sm ${modeChoice === 'rapid' ? 'text-fuchsia-300' : 'text-slate-300'}`}>Quick Practice</h3>
                <p className={`text-xs mt-2 ${modeChoice === 'rapid' ? 'text-fuchsia-200/70' : 'text-slate-500'}`}>
                  {servable === null ? '10 questions' : `${Math.min(10, servable)} questions`} • Fast review
                </p>
              </div>
            </button>
          </div>
        </div>

        {/* Challenge Lever — assigned server-side at signup, no longer a student choice */}
        <div className="mb-8 rounded-2xl bg-slate-800/50 border border-slate-700/50 p-6">
          <p className="text-slate-400 text-sm uppercase font-semibold tracking-wider mb-3">Your Challenge Lever</p>
          <div className="flex items-center gap-3">
            {lever === 'time' ? (
              <>
                <div className="rounded-lg bg-orange-500/20 p-3">
                  <Timer className="w-6 h-6 text-orange-400" />
                </div>
                <div>
                  <p className="text-white font-black text-xl">Time Pressure</p>
                  <p className="text-slate-400 text-sm">Fixed countdown timer per question (20 seconds)</p>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-lg bg-sky-500/20 p-3">
                  <Sparkles className="w-6 h-6 text-sky-400" />
                </div>
                <div>
                  <p className="text-white font-black text-xl">Untimed Challenge</p>
                  <p className="text-slate-400 text-sm">No countdown timer — take your time to answer accurately</p>
                </div>
              </>
            )}
          </div>
        </div>

        {/* How Points Work (real spec: fixed points + negative marking) */}
        <div className="mb-10 rounded-2xl bg-slate-800/50 border border-slate-700/50 p-6">
          <h2 className="text-white font-black text-lg mb-4">How Points Work</h2>
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <div className="rounded-full bg-emerald-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-emerald-400 rounded-full" /></div>
              <p className="text-slate-300 text-sm font-semibold">Correct answer: <span className="text-emerald-300">+{POINTS_CORRECT}</span></p>
            </div>
            <div className="flex items-center gap-3">
              <div className="rounded-full bg-red-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-red-400 rounded-full" /></div>
              <p className="text-slate-300 text-sm font-semibold">Wrong answer: <span className="text-red-300">−{PENALTY_WRONG}</span> <span className="text-slate-500 font-normal">(negative marking)</span></p>
            </div>
            <div className="flex items-center gap-3">
              {lever === 'time' ? (
                <>
                  <div className="rounded-full bg-orange-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-orange-400 rounded-full" /></div>
                  <p className="text-slate-300 text-sm font-semibold">Answer before the timer expires — each question has a fixed time limit</p>
                </>
              ) : (
                <>
                  <div className="rounded-full bg-sky-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-sky-400 rounded-full" /></div>
                  <p className="text-slate-300 text-sm font-semibold">No time limit — focus on accuracy</p>
                </>
              )}
            </div>
          </div>
        </div>

        {/* P3 fix (1 Sep 2026): a hard arm-resolution failure used to render
            "Loading…" forever, which is a lie -- the fetch already gave up.
            Same red-box + Retry affordance as app/games/connections/page.tsx's
            completeError block. */}
        {failed && (
          <div className="mb-4 rounded-xl bg-red-600/20 border border-red-500/40 p-4 text-center">
            <p className="text-red-200 text-sm font-semibold mb-3">Could not confirm your challenge settings. Try again.</p>
            <button
              onClick={() => window.location.reload()}
              className="rounded-lg bg-red-600/40 border border-red-500/50 px-4 py-2 text-white text-sm font-black hover:bg-red-600/60 transition-colors"
            >
              Retry
            </button>
          </div>
        )}

        <button
          onClick={start}
          disabled={!resolved}
          className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-emerald-500 to-emerald-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 mb-4 disabled:opacity-60"
        >
          <div className="absolute inset-0 bg-gradient-to-r from-emerald-400 to-emerald-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
          <div className="relative bg-gradient-to-r from-emerald-500 to-emerald-600 rounded-xl px-8 py-4">
            <p className="font-black text-white text-center text-lg">{failed ? 'Unavailable' : resolved ? 'Start Round' : 'Loading…'}</p>
          </div>
        </button>
      </div>
    </main>
  )
}

export default function GameSetup() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
      <SetupInner />
    </Suspense>
  )
}
