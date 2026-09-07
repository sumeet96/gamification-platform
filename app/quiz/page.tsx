'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, Check, X, Clock, Brain, AlertTriangle } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { type Question } from '@/lib/game/questions'
import {
  roundLength, quizGameId, QUIZ_OWNER_ID,
  initialLeverState, resolveLever, advanceLeverState, type LeverState,
  START_DIFFICULTY, TIME_BASE, type GameConfig,
} from '@/lib/game/engine'

interface QuizQuestion extends Question {
  token: string
}

type Feedback = 'none' | 'correct' | 'wrong'
type Phase = 'loading' | 'playing' | 'timedOut' | 'duplicateAnswer'

interface RoundTally {
  net: number
  potential: number
  correct: number
  wrong: number
  answered: number
  peakDifficulty: number
  bestTimeMs: number | null
}

interface AnswerResult {
  correct: boolean
  correctIndex: number
  pointsDelta: number
  netAfter: number
}

export default function Quiz() {
  const router = useRouter()
  const { getConfig, session, sessionId, studentId, recordRound, emit, abandonRound } = useGame()
  const config = getConfig(QUIZ_OWNER_ID)

  const [phase, setPhase] = useState<Phase>('loading')
  const [shortage, setShortage] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [q, setQ] = useState<QuizQuestion | null>(null)
  const [leverState, setLeverState] = useState<LeverState>({ difficulty: START_DIFFICULTY, streak: 0 })
  const [picked, setPicked] = useState<number | null>(null)
  const [feedback, setFeedback] = useState<Feedback>('none')
  const [timeLeft, setTimeLeft] = useState(TIME_BASE)
  const [correctIndex, setCorrectIndex] = useState<number | null>(null)
  const [lastDelta, setLastDelta] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [round, setRound] = useState<RoundTally>({
    net: 0, potential: 0, correct: 0, wrong: 0, answered: 0, peakDifficulty: START_DIFFICULTY, bestTimeMs: null,
  })
  const [difficultyHonored, setDifficultyHonored] = useState(false)
  const [timerResetKey, setTimerResetKey] = useState(0)

  const qStartRef = useRef(0)
  const limitRef = useRef<number | null>(null)
  const configRef = useRef(config)
  configRef.current = config
  const commitGuardRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const roundNetRef = useRef(0)
  const appliedItemIdsRef = useRef<Set<string>>(new Set())
  const serveSeqRef = useRef(0)
  const lastFetchArgsRef = useRef<{ cfg: GameConfig; state: LeverState; round: number; answeredThisRound: number } | null>(null)

  const total = config ? roundLength(config.mode) : 0
  const isTime = config?.lever === 'time'
  const roundNo = session.roundsPlayed + 1

  async function fetchQuestion(cfg: GameConfig, state: LeverState, currentRoundNo: number, answeredThisRound: number) {
    lastFetchArgsRef.current = { cfg, state, round: currentRoundNo, answeredThisRound }
    const seq = ++serveSeqRef.current
    setPhase('loading')
    const { difficulty, timeLimit } = resolveLever(cfg, state, 'item')
    try {
      const params = new URLSearchParams({
        session_id: sessionId,
        round: String(currentRoundNo),
        difficulty: String(difficulty),
        mode: cfg.mode,
      })
      const res = await fetch(`/api/questions?${params.toString()}`)
      if (seq !== serveSeqRef.current) return
      if (res.status >= 500) {
        // Infrastructure hiccup (our 503, or a platform-level 502/504 gateway failure whose
        // body isn't even JSON) -- checked BEFORE res.json() so a non-JSON gateway error body
        // can't throw its way into the generic catch below and get mislabelled as a content
        // shortage. Not the end of the pool: the round stays live so retrying can pick up right
        // where it left off, unlike the genuine-exhaustion and unexpected-error arms below,
        // which end the round.
        setUnavailable(true)
        return
      }
      const data = await res.json()
      if (seq !== serveSeqRef.current) return
      if (!res.ok || !data?.ok) {
        if (data?.error === 'round exhausted') {
          if (answeredThisRound === 0) {
            setShortage(true)
            abandonRound(currentRoundNo, { game_type: quizGameId(cfg.mode), mode: cfg.mode, lever: cfg.lever })
            return
          }
          finish()
          return
        }
        setShortage(true)
        abandonRound(currentRoundNo, { game_type: quizGameId(cfg.mode), mode: cfg.mode, lever: cfg.lever })
        return
      }
      setQ({
        id: data.itemId,
        difficulty: data.difficulty,
        stem: data.stem,
        options: data.options,
        topic: data.topic,
        token: data.token,
      })
      setDifficultyHonored(typeof data.difficultyHonored === 'boolean' ? data.difficultyHonored : false)
      setPicked(null)
      setFeedback('none')
      setCorrectIndex(null)
      setLastDelta(0)
      limitRef.current = cfg.lever === 'time' ? timeLimit : null
      setTimeLeft(timeLimit)
      qStartRef.current = Date.now()
      setPhase('playing')
    } catch (err) {
      if (seq !== serveSeqRef.current) return
      console.error('quiz: question fetch failed', err)
      // A network-level throw (offline, DNS, a non-JSON gateway body that made res.json()
      // itself throw) is the same infrastructure class as a 503, not a content shortage --
      // retryable, so the round stays live rather than being abandoned.
      setUnavailable(true)
    }
  }

  // Initialise the round when config becomes available.
  useEffect(() => {
    if (!config) return
    const startState = initialLeverState(config)
    const { difficulty: startDiff } = resolveLever(config, startState, 'item')
    setLeverState(startState)
    setRound({ net: 0, potential: 0, correct: 0, wrong: 0, answered: 0, peakDifficulty: startDiff, bestTimeMs: null })
    roundNetRef.current = 0
    appliedItemIdsRef.current = new Set()
    emit({
      event_type: 'round_start',
      game_type: quizGameId(config.mode),
      mode: config.mode,
      lever: config.lever,
      round: roundNo,
      difficulty_level: startDiff,
    })
    void fetchQuestion(config, startState, roundNo, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config])

  // No config (cold load / refreshed away) -> back to dashboard.
  useEffect(() => {
    if (config) return
    const t = setTimeout(() => { if (!configRef.current) router.replace('/') }, 700)
    return () => clearTimeout(t)
  }, [config, router])

  async function commit(selected: number | null, trigger: 'manual' | 'timeout' = 'manual') {
    if (feedback !== 'none' || commitGuardRef.current || !config || !q) return
    commitGuardRef.current = true
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    setSubmitting(true)
    const elapsed = Date.now() - qStartRef.current
    try {
      const res = await fetch('/api/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          client_student_id: studentId ?? undefined,
          item_id: q.id,
          token: q.token,
          selected,
          game_type: quizGameId(config.mode),
          mode: config.mode,
          lever: config.lever,
          round: roundNo,
          difficulty_level: leverState.difficulty,
          time_limit: limitRef.current,
          time_taken_ms: elapsed,
          round_net_before: roundNetRef.current,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data?.ok) {
        console.error('quiz: /api/answer failed', data)
        if (data?.retry === 'refetch') {
          console.warn('quiz: token rejected, fetching fresh question', data)
          void fetchQuestion(config, leverState, roundNo, round.answered)
          return
        }
        if (data?.duplicate) {
          const recorded = data as Partial<AnswerResult>
          const dupCorrect = !!recorded.correct
          const dupDelta = typeof recorded.pointsDelta === 'number' ? recorded.pointsDelta : 0
          if (!appliedItemIdsRef.current.has(q.id)) {
            appliedItemIdsRef.current.add(q.id)
            roundNetRef.current = typeof recorded.netAfter === 'number' ? recorded.netAfter : roundNetRef.current + dupDelta
            setRound((r) => ({
              net: r.net + dupDelta,
              potential: r.potential + (dupCorrect ? dupDelta : 0),
              correct: r.correct + (dupCorrect ? 1 : 0),
              wrong: r.wrong + (dupCorrect ? 0 : 1),
              answered: r.answered + 1,
              peakDifficulty: Math.max(r.peakDifficulty, leverState.difficulty),
              bestTimeMs: r.bestTimeMs,
            }))
          }
          setPhase('duplicateAnswer')
        } else if (trigger === 'timeout') {
          setPhase('timedOut')
        } else {
          setTimerResetKey((k) => k + 1)
        }
        return
      }

      const result = data as AnswerResult
      if (!appliedItemIdsRef.current.has(q.id)) {
        appliedItemIdsRef.current.add(q.id)
        roundNetRef.current += result.pointsDelta
        setRound((r) => ({
          net: r.net + result.pointsDelta,
          potential: r.potential + (result.correct ? result.pointsDelta : 0),
          correct: r.correct + (result.correct ? 1 : 0),
          wrong: r.wrong + (result.correct ? 0 : 1),
          answered: r.answered + 1,
          peakDifficulty: Math.max(r.peakDifficulty, leverState.difficulty),
          bestTimeMs: result.correct && config.lever === 'time'
            ? (r.bestTimeMs == null ? elapsed : Math.min(r.bestTimeMs, elapsed))
            : r.bestTimeMs,
        }))
        setLeverState((prev) => advanceLeverState(config, prev, result.correct))
      }
      setCorrectIndex(typeof result.correctIndex === 'number' ? result.correctIndex : null)
      setLastDelta(result.pointsDelta)
      setFeedback(result.correct ? 'correct' : 'wrong')
      setPhase('playing')
    } catch (err) {
      console.error('quiz: /api/answer request failed', err)
      if (trigger === 'timeout') setPhase('timedOut')
      else setTimerResetKey((k) => k + 1)
    } finally {
      commitGuardRef.current = false
      setSubmitting(false)
    }
  }

  // Timer (time-pressure mode). Timeout = wrong answer.
  useEffect(() => {
    if (phase !== 'playing' || !config || config.lever !== 'time' || feedback !== 'none' || !q) return
    const iv = setInterval(() => {
      if (commitGuardRef.current) return
      setTimeLeft((prev) => {
        if (prev <= 1) { setPicked(-1); void commit(null, 'timeout'); return 0 }
        return prev - 1
      })
    }, 1000)
    timerRef.current = iv
    return () => {
      clearInterval(iv)
      if (timerRef.current === iv) timerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, config, feedback, q, timerResetKey])

  function handleAnswer(i: number) {
    if (phase !== 'playing' || feedback !== 'none' || commitGuardRef.current || !q || submitting) return
    setPicked(i)
    void commit(i, 'manual')
  }

  function retryTimedOutSubmit() {
    if (!config) return
    void commit(picked, 'manual')
  }

  function retryFetchQuestion() {
    const last = lastFetchArgsRef.current
    if (!last) return
    setUnavailable(false)
    void fetchQuestion(last.cfg, last.state, last.round, last.answeredThisRound)
  }

  function continueAfterDuplicate() {
    setFeedback('none')
    next()
  }

  function next() {
    if (!config) return
    if (round.answered >= total) {
      finish()
    } else {
      void fetchQuestion(config, leverState, roundNo, round.answered)
    }
  }

  function finish() {
    if (!config) return
    recordRound({
      net: round.net, potential: round.potential, correct: round.correct, wrong: round.wrong,
      answered: round.answered, peakDifficulty: round.peakDifficulty, bestTimeMs: round.bestTimeMs,
      lever: config.lever, mode: config.mode, round: roundNo,
    })
    router.push('/results')
  }

  function exit() {
    abandonRound(roundNo, { game_type: config ? quizGameId(config.mode) : null, mode: config?.mode ?? null, lever: config?.lever ?? null })
    router.push('/')
  }

  if (shortage) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <button onClick={() => router.push('/')} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors mb-8">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Back</span>
          </button>
          <div className="rounded-xl bg-red-600/20 border border-red-500/40 p-4 text-center text-red-200 text-sm font-semibold">
            Not enough questions are ready for this course yet -- try again soon.
          </div>
        </div>
      </main>
    )
  }

  if (unavailable) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          {/* Unlike the shortage screen's Back button, this one must abandon the round first --
              the round is still live here (no abandonRound has run yet), so a bare push('/')
              would leave a round_start with no round_stop and corrupt the next round's numbering
              (see game-context.tsx's roundsPlayed/round-reuse comments). */}
          <button onClick={exit} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors mb-8">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Back</span>
          </button>
          <div className="rounded-xl bg-amber-600/20 border border-amber-500/40 p-4 text-center text-amber-200 text-sm font-semibold mb-4">
            Couldn&apos;t reach the question service -- this is temporary, not the end of your round.
          </div>
          <button
            onClick={retryFetchQuestion}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-blue-600 to-cyan-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300"
          >
            <div className="relative bg-gradient-to-r from-blue-600 to-cyan-600 rounded-xl px-6 py-4">
              <p className="font-black text-white text-center text-lg">Retry</p>
            </div>
          </button>
        </div>
      </main>
    )
  }

  if (phase === 'timedOut') {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <div className="flex justify-center mb-8">
            <div className="relative">
              <div className="absolute inset-0 bg-red-500/30 blur-2xl rounded-full w-32 h-32 mx-auto animate-pulse" />
              <AlertTriangle className="w-20 h-20 text-red-400 relative z-10" />
            </div>
          </div>
          <div className="text-center mb-8">
            <h1 className="text-3xl font-black text-white mb-2">Time ran out, and it didn&apos;t save</h1>
            <p className="text-slate-400">
              The clock hit zero, but the answer couldn&apos;t be recorded.
              Retry the submission, or exit to end this round.
            </p>
          </div>
          <button
            onClick={retryTimedOutSubmit}
            disabled={submitting}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-orange-500 to-red-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 disabled:opacity-60 mb-4"
          >
            <div className="relative bg-gradient-to-r from-orange-500/95 to-red-600/95 rounded-xl px-6 py-4">
              <p className="font-black text-white text-center text-lg">{submitting ? 'Retrying…' : 'Retry Submit'}</p>
            </div>
          </button>
          <button
            onClick={exit}
            className="w-full px-6 py-3 rounded-xl bg-slate-800/50 border border-slate-700/50 text-slate-300 font-semibold hover:bg-slate-700/50 transition-colors"
          >
            Exit to Dashboard
          </button>
        </div>
      </main>
    )
  }

  if (phase === 'duplicateAnswer') {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <div className="flex justify-center mb-8">
            <div className="relative">
              <div className="absolute inset-0 bg-amber-500/30 blur-2xl rounded-full w-32 h-32 mx-auto animate-pulse" />
              <AlertTriangle className="w-20 h-20 text-amber-400 relative z-10" />
            </div>
          </div>
          <div className="text-center mb-8">
            <h1 className="text-3xl font-black text-white mb-2">That one already went through</h1>
            <p className="text-slate-400">
              The submission landed after the original answer was already recorded. Moving on picks up where the round left off.
            </p>
          </div>
          <button
            onClick={continueAfterDuplicate}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 mb-4"
          >
            <div className="relative bg-gradient-to-r from-emerald-500 to-teal-600 rounded-xl px-6 py-4">
              <p className="font-black text-white text-center text-lg">Continue</p>
            </div>
          </button>
          <button
            onClick={exit}
            className="w-full px-6 py-3 rounded-xl bg-slate-800/50 border border-slate-700/50 text-slate-300 font-semibold hover:bg-slate-700/50 transition-colors"
          >
            Exit to Dashboard
          </button>
        </div>
      </main>
    )
  }

  if (!config || !q || phase === 'loading') {
    return <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 grid place-items-center"><p className="text-slate-500">Preparing question…</p></main>
  }

  const questionNo = Math.min(round.answered + 1, total)
  const progress = (questionNo / total) * 100

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-2xl">
        {/* Header: exit, score, lever indicator */}
        <div className="flex items-center justify-between mb-6">
          <button onClick={exit} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Exit</span>
          </button>
          <div className="flex items-center gap-4">
            <div className="text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold">Score</p>
              <p className={`text-2xl font-black ${round.net < 0 ? 'text-red-300' : 'text-emerald-300'}`}>{round.net}</p>
            </div>
            {isTime ? (
              <div className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-all ${timeLeft <= 3 ? 'bg-red-500/20 border border-red-500/40' : 'bg-slate-800/50 border border-slate-700/50'}`}>
                <Clock className={`w-4 h-4 ${timeLeft <= 3 ? 'text-red-400 animate-pulse' : 'text-slate-400'}`} />
                <p className={`font-black text-sm ${timeLeft <= 3 ? 'text-red-300' : 'text-slate-200'}`}>{timeLeft}s</p>
              </div>
            ) : difficultyHonored ? (
              <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30">
                <Brain className="w-4 h-4 text-emerald-400" />
                <p className="font-black text-sm text-emerald-300">Level {leverState.difficulty}</p>
              </div>
            ) : null}
          </div>
        </div>

        {/* Progress */}
        <div className="mb-8">
          <div className="flex justify-between items-center mb-2">
            <p className="text-slate-400 text-xs uppercase font-semibold">Question {questionNo} of {total}</p>
            <p className="text-slate-400 text-xs">{Math.round(progress)}%</p>
          </div>
          <div className="h-2 bg-slate-800 rounded-full overflow-hidden border border-slate-700/50">
            <div className="h-full bg-gradient-to-r from-emerald-500 to-emerald-400 transition-all duration-500" style={{ width: `${progress}%` }} />
          </div>
        </div>

        {/* Question */}
        <div className="mb-8 rounded-2xl bg-slate-800/50 border border-slate-700/50 p-8">
          <p className="text-slate-400 text-sm uppercase font-semibold tracking-wider mb-4">Question</p>
          <h2 className="text-2xl sm:text-3xl font-black text-white leading-tight">{q.stem}</h2>
        </div>

        {/* Options */}
        <div className="space-y-3 mb-8">
          {q.options.map((option, i) => {
            const isSelected = picked === i
            const isCorrect = i === correctIndex
            let cls = 'bg-slate-800/50 border-slate-700/50 hover:border-slate-600/50 text-slate-200'
            if (feedback !== 'none') {
              if (isCorrect) cls = 'bg-emerald-600/20 border-emerald-500/40 text-emerald-200'
              else if (isSelected) cls = 'bg-red-600/20 border-red-500/40 text-red-200'
              else cls = 'bg-slate-800/30 border-slate-700/30 opacity-50 text-slate-400'
            }
            return (
              <button
                key={i}
                onClick={() => handleAnswer(i)}
                disabled={feedback !== 'none' || submitting || phase !== 'playing'}
                className={`w-full rounded-xl border p-4 transition-all duration-300 ${cls} ${feedback === 'none' ? 'cursor-pointer hover:shadow-lg' : 'cursor-default'}`}
              >
                <div className="flex items-center gap-4">
                  <div className="flex-shrink-0 w-10 h-10 rounded-lg bg-slate-700/30 flex items-center justify-center font-black">{String.fromCharCode(65 + i)}</div>
                  <span className="flex-1 text-left text-lg font-semibold">{option}</span>
                  {feedback !== 'none' && isCorrect && <Check className="w-6 h-6 text-emerald-400 flex-shrink-0" />}
                  {feedback !== 'none' && isSelected && !isCorrect && <X className="w-6 h-6 text-red-400 flex-shrink-0" />}
                </div>
              </button>
            )
          })}
        </div>

        {/* Feedback + Next */}
        {feedback !== 'none' && (
          <div className="space-y-4">
            <div className={`rounded-xl p-4 border text-center ${feedback === 'correct' ? 'bg-emerald-600/20 border-emerald-500/40' : 'bg-red-600/20 border-red-500/40'}`}>
              <p className={`font-black text-lg ${feedback === 'correct' ? 'text-emerald-300' : 'text-red-300'}`}>
                {feedback === 'correct'
                  ? `🎉 Correct! +${lastDelta}`
                  : (picked === -1 ? `⏱ Time up! ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}` : `❌ Wrong ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}`)}
              </p>
            </div>
            <button onClick={next} className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 p-1 shadow-lg hover:shadow-2xl transition-all duration-300">
              <div className="absolute inset-0 bg-gradient-to-r from-blue-500 to-cyan-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              <div className="relative bg-gradient-to-r from-blue-600 to-cyan-600 rounded-lg px-6 py-3">
                <p className="font-black text-white text-center">{round.answered >= total ? 'See Results' : 'Next Question'}</p>
              </div>
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
