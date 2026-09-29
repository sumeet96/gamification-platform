'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, Check, X, Clock, Brain, Loader2 } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { QUESTIONS, pickQuestion, type Question } from '@/lib/game/questions'
import {
  roundLength, quizGameId, QUIZ_OWNER_ID,
  initialLeverState, resolveLever, advanceLeverState, type LeverState,
  START_DIFFICULTY, TIME_BASE,
} from '@/lib/game/engine'
import { classifyServeResponse } from '@/lib/games/serve-response'
import { isQuizServePayload } from '@/lib/games/serve-payload'
import { visibleSecondsAfterServe } from '@/lib/game/serve-timer'

type Feedback = 'none' | 'correct' | 'wrong'
interface RoundTally {
  net: number; potential: number; correct: number; wrong: number
  answered: number; peakDifficulty: number; bestTimeMs: number | null
}

type QuizServe = { kind: 'ready'; nonce: string | null; timeLimit: number | null; visibleSeconds: number | null; question: Question | null }
  | { kind: 'recent' } | { kind: 'temporary' }

async function requestQuizServe(itemId: string, gameType: string, sessionId: string, round: number): Promise<QuizServe> {
  try {
    const requestedAt = Date.now()
    const response = await fetch('/api/questions/serve', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ itemId, gameType, sessionId, round }),
    })
    const data = await response.json() as { ok?: boolean; serveNonce?: unknown; timeLimit?: unknown; remainingTimeSeconds?: unknown; question?: unknown; error?: unknown }
    if (response.status === 409 && data.error === 'recently-served') return { kind: 'recent' }
    if (!response.ok || !data.ok || (data.serveNonce !== null && typeof data.serveNonce !== 'string')
      || (data.timeLimit !== null && (typeof data.timeLimit !== 'number' || !Number.isFinite(data.timeLimit)))) {
      return { kind: 'temporary' }
    }
    const recovered = data.question
    if (recovered !== undefined && (typeof recovered !== 'object' || recovered === null
      || typeof (recovered as Question).id !== 'string'
      || typeof (recovered as Question).stem !== 'string'
      || !Array.isArray((recovered as Question).options)
      || !(recovered as Question).options.every((option) => typeof option === 'string'))) {
      return { kind: 'temporary' }
    }
    const remaining = data.remainingTimeSeconds === undefined ? data.timeLimit : data.remainingTimeSeconds
    if (remaining !== null && (typeof remaining !== 'number' || !Number.isFinite(remaining) || remaining < 0)) {
      return { kind: 'temporary' }
    }
    return { kind: 'ready', nonce: data.serveNonce, timeLimit: data.timeLimit,
      question: recovered === undefined ? null : recovered as Question,
      visibleSeconds: remaining === null ? null
        : visibleSecondsAfterServe(remaining as number, Date.now() - requestedAt) }
  } catch {
    return { kind: 'temporary' }
  }
}

export default function Quiz() {
  const router = useRouter()
  const { getConfig, session, sessionId, studentId, recordRound, emit, abandonRound } = useGame()
  // FIX 5 (A5 review): getConfig(QUIZ_OWNER_ID) returns null unless the
  // persisted config was actually set by this game's own setup screen
  // (app/game-setup/page.tsx) -- a browser-back from a lever-less game like
  // Connections must not hand the quiz that game's config. Every `config`
  // read below is unchanged; only how it's obtained changed.
  const config = getConfig(QUIZ_OWNER_ID)

  const [pool, setPool] = useState<Question[]>(QUESTIONS)
  // Set when /api/questions refuses to serve (409 -- subject unresolved or no
  // approved mcq items for this student's course), or when its response is
  // unreadable. Distinct from the seed-bank case below: this must NEVER fall
  // back to the client QUESTIONS bank, or /api/answer ends up scoring against
  // seed ids that don't exist in content_items (HIGH 1, adversarial review 20
  // Aug 2026 -- see the pool-fetch effect for the full reasoning).
  const [poolError, setPoolError] = useState<'shortage' | 'temporary' | null>(null)
  const [poolRetryKey, setPoolRetryKey] = useState(0)
  const [q, setQ] = useState<Question | null>(null)
  const [serveNonce, setServeNonce] = useState<string | null>(null)
  const [serveReady, setServeReady] = useState(false)
  const [index, setIndex] = useState(0)
  // Both difficulty and streak are now a single `LeverState` (lib/game/engine.ts),
  // read and advanced only through resolveLever/advanceLeverState -- see the
  // per-site comments below for exactly which decisions moved through the
  // resolver and which stayed inline (Change 1). Placeholder before `config`
  // arrives; the pool-fetch effect replaces it with initialLeverState(config).
  const [leverState, setLeverState] = useState<LeverState>({ difficulty: START_DIFFICULTY, streak: 0 })
  const [picked, setPicked] = useState<number | null>(null)
  const [feedback, setFeedback] = useState<Feedback>('none')
  const [timeLeft, setTimeLeft] = useState(TIME_BASE)
  // Which option was actually correct -- only known once /api/answer replies, since
  // the client is never handed the answer key up front (package Q1). Null until an
  // answer has been scored.
  const [correctIndex, setCorrectIndex] = useState<number | null>(null)
  // The points delta /api/answer actually recorded for the last answer -- rendered
  // verbatim in the feedback banner rather than re-derived client-side, since the
  // registry (lib/games/registry.ts) is the only source of truth for scoring now.
  const [lastDelta, setLastDelta] = useState(0)
  const [previouslyAnswered, setPreviouslyAnswered] = useState(false)
  // True between firing the /api/answer request and getting its response, so a
  // second click (or the timeout timer) can't double-submit.
  const [submitting, setSubmitting] = useState(false)
  const [nextLoading, setNextLoading] = useState(false)
  const [nextError, setNextError] = useState(false)
  const [round, setRound] = useState<RoundTally>({
    net: 0, potential: 0, correct: 0, wrong: 0, answered: 0, peakDifficulty: START_DIFFICULTY, bestTimeMs: null,
  })
  // Whether pickQuestion (lib/game/questions.ts) actually honoured a
  // difficulty preference for the current question -- mirrors
  // app/games/word/page.tsx's difficultyHonored. The quiz has no per-question
  // server route (selection is client-side pickQuestion against the whole
  // pool from /api/questions), so this comes straight off PickedQuestion
  // rather than a parsed JSON field, but the gating it drives is identical:
  // the "Level N" badge is hidden unless the pick was genuinely
  // difficulty-ranked, never shown on a guess.
  const [difficultyHonored, setDifficultyHonored] = useState(false)

  const usedRef = useRef<Set<string>>(new Set())
  const qStartRef = useRef(0)
  const limitRef = useRef<number | null>(null) // current question's time limit (time mode)
  const configRef = useRef(config)
  configRef.current = config
  // FIX 3: a ref-based commit guard, not the `submitting` state. The timer
  // interval below is created inside an effect keyed on [config, feedback, q]
  // -- if a manual commit(1) fires while that interval is still ticking (the
  // effect hasn't re-run yet because `feedback` hasn't updated across the
  // await), the interval's *stale closure* over `commit` still sees the
  // `submitting` state from the render it was created in, which was `false`.
  // A ref is shared mutable state every closure reads fresh, so setting it
  // synchronously at the top of commit() is visible to the stale interval
  // tick immediately, not just after the next render. React StrictMode
  // double-invoking the setTimeLeft updater in dev made this worse, not the
  // root cause.
  const commitGuardRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const prefetchedNextRef = useRef<{
    nq: { question: Question; difficultyHonored: boolean }
    served: QuizServe
    timeLimit: number
  } | null>(null)
  const prefetchPromiseRef = useRef<Promise<{
    nq: { question: Question; difficultyHonored: boolean }
    served: QuizServe
    timeLimit: number
  } | null> | null>(null)

  // `roundLength(mode)` is the NOMINAL round size (20 normal / 10 rapid), but the round actually
  // ends when the pool runs out: pickQuestion (lib/game/questions.ts) returns null once usedRef
  // holds every item, and next() maps that straight to finish(). Course 8 has 14 approved live mcq
  // items against a nominal 20, so the progress bar read "Question 14 of 20" and then jumped to
  // results -- the count was a promise the pool could not keep. Bound it by what can actually be
  // served. This is display only: scoring is per-answer and server-side, so `total` is not a
  // security value and nothing here can widen the pool or alter a score.
  const total = config ? Math.min(roundLength(config.mode), pool.length) : 0
  const isTime = config?.lever === 'time'
  const roundNo = session.roundsPlayed + 1

  // Fetch the question pool (AI-generated from Neon, else seed) and initialise the round.
  useEffect(() => {
    if (!config) return
    setServeReady(false)
    setServeNonce(null)
    setQ(null)
    let cancelled = false
    ;(async () => {
      let p: Question[]
      try {
        const res = await fetch('/api/questions')
        const data = await res.json() as { ok?: unknown; error?: unknown; retryable?: unknown; source?: unknown; questions?: unknown }
        const questionsValid = isQuizServePayload(data)
        const kind = classifyServeResponse(res.status, data, questionsValid, 'not enough mcq items')
        if (kind === 'success' && res.ok && data?.source === 'seed') {
          // The ONLY legitimate fallback to the client seed bank: /api/questions
          // returns this exact shape unconditionally when getSql() is unconfigured
          // (local dev, no course to be wrong about) -- a real signal read off the
          // response, not a guess made because something else failed.
          p = data.questions as Question[]
        } else if (kind === 'success' && res.ok) {
          p = data.questions as Question[]
        } else {
          // HIGH 1 (adversarial review, 20 Aug 2026): a non-2xx / `ok:false` /
          // empty body here is /api/questions' fail-closed 409 -- the student's
          // subject couldn't be resolved, or every mcq for their course is
          // unapproved or retired. Falling back to QUESTIONS here is exactly the
          // corruption that route exists to prevent: /api/answer would score
          // against seed ids that don't exist in content_items, and
          // question_answered events would carry them into the research
          // dataset. Surface the shortage instead of playing the round -- same
          // posture as app/games/word/page.tsx's 'not enough term items' branch.
          if (!cancelled) setPoolError(kind === 'shortage' ? 'shortage' : 'temporary')
          return
        }
      } catch {
        // A thrown fetch/parse failure can't be told apart from a real
        // shortage from here, and the genuine no-DB dev case never throws (it
        // resolves 200 with source:'seed') -- fail closed rather than risk
        // serving the seed bank against a real, scoped deployment.
        if (!cancelled) setPoolError('temporary')
        return
      }
      if (cancelled) return
      setPoolError(null)
      // Change 1: starting difficulty/time limit come from the resolver, not a
      // re-implemented `config.lever === 'adaptive' ? ... : ...` here.
      const startState = initialLeverState(config)
      const { difficulty: startDiff, timeLimit: startLimit } = resolveLever(config, startState)
      usedRef.current = new Set()
      let first = pickQuestion(p, startDiff, usedRef.current)
      let firstServe: QuizServe | null = null
      while (first) {
        usedRef.current.add(first.question.id)
        firstServe = await requestQuizServe(first.question.id, quizGameId(config.mode), sessionId, roundNo)
        if (cancelled) return
        if (firstServe.kind === 'ready' && firstServe.question) {
          usedRef.current.delete(first.question.id)
          first = { question: firstServe.question, difficultyHonored: false }
          usedRef.current.add(first.question.id)
        }
        if (firstServe.kind === 'ready' && firstServe.nonce !== null
          && (firstServe.timeLimit !== null) !== (config.lever === 'time')) {
          setPoolError('temporary')
          return
        }
        if (firstServe.kind === 'ready' && firstServe.timeLimit !== null
          && firstServe.visibleSeconds === 0) {
          setPoolError('temporary')
          return
        }
        if (firstServe.kind === 'ready') break
        if (firstServe.kind === 'temporary') { setPoolError('temporary'); return }
        first = pickQuestion(p, startDiff, usedRef.current)
      }
      if (!first || firstServe?.kind !== 'ready') { setPoolError('shortage'); return }
      // time_limit is only meaningful (and only logged) for the time lever --
      // resolveLever always returns a number, so the null-out here is a logging
      // convention (db/schema.sql), not a re-decision of which lever is active.
      const servedStartLimit = firstServe.nonce !== null && firstServe.timeLimit !== null
        ? firstServe.timeLimit : startLimit
      limitRef.current = config.lever === 'time' ? servedStartLimit : null
      setPool(firstServe.question && !p.some((item) => item.id === firstServe.question?.id)
        ? [firstServe.question, ...p] : p)
      setLeverState(startState)
      setIndex(0)
      setRound({ net: 0, potential: 0, correct: 0, wrong: 0, answered: 0, peakDifficulty: startDiff, bestTimeMs: null })
      setQ(first?.question ?? null)
      setServeNonce(firstServe.nonce)
      setServeReady(true)
      setDifficultyHonored(first?.difficultyHonored ?? false)
      setPicked(null)
      setFeedback('none')
      setCorrectIndex(null)
      setLastDelta(0)
      setPreviouslyAnswered(false)
      setTimeLeft(firstServe.visibleSeconds ?? servedStartLimit)
      qStartRef.current = Date.now()
      emit({ event_type: 'round_start', game_type: quizGameId(config.mode), mode: config.mode, lever: config.lever, round: roundNo, difficulty_level: startDiff })
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, poolRetryKey])

  // No config (cold load / refreshed away) -> back to dashboard.
  useEffect(() => {
    if (config) return
    const t = setTimeout(() => { if (!configRef.current) router.replace('/') }, 700)
    return () => clearTimeout(t)
  }, [config, router])

  // Scores the answer server-side (package Q1) instead of comparing `i === q.answer`
  // locally -- the client never holds an answer key to compare against in the first
  // place. `selected` is null for a time-pressure timeout (no option chosen), which
  // /api/answer scores as wrong without treating it as a validation error.
  async function commit(selected: number | null) {
    if (feedback !== 'none' || commitGuardRef.current || !config || !q || !serveReady) return
    commitGuardRef.current = true
    // Stop the countdown the instant a commit starts, not just when the effect
    // cleanup eventually runs on the next render -- see the guard comment
    // above (FIX 3).
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    setSubmitting(true)
    const elapsed = Date.now() - qStartRef.current
    try {
      const res = await fetch('/api/answer', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionId,
          // The tab's own belief about who it's playing as -- never trusted as
          // the identity to write, only a mismatch signal the server can use
          // to null out attribution (package Q1 FIX 6, mirrors /api/events).
          client_student_id: studentId ?? undefined,
          item_id: q.id,
          serve_nonce: serveNonce,
          selected,
          game_type: quizGameId(config.mode),
          mode: config.mode,
          lever: config.lever,
          round: roundNo,
          difficulty_level: leverState.difficulty,
          time_limit: limitRef.current,
          time_taken_ms: elapsed,
          round_net_before: round.net,
        }),
      })
      const data = await res.json()
      if (!res.ok || !data?.ok) {
        console.error('quiz: /api/answer failed', data)
        return
      }
      const correct: boolean = data.correct
      const delta: number = data.pointsDelta
      setRound((r) => ({
        net: r.net + delta,
        potential: r.potential + (correct ? delta : 0),
        correct: r.correct + (correct ? 1 : 0),
        wrong: r.wrong + (correct ? 0 : 1),
        answered: r.answered + 1,
        peakDifficulty: Math.max(r.peakDifficulty, leverState.difficulty),
        // isTime here is bookkeeping for the round summary (which lever's "best
        // time" stat to fill in), not a difficulty/time DECISION -- it doesn't
        // feed back into what the student is given, so it's exempt from the
        // resolver like the header badge below.
        bestTimeMs: correct && isTime ? (r.bestTimeMs == null ? elapsed : Math.min(r.bestTimeMs, elapsed)) : r.bestTimeMs,
      }))
      // Change 1: difficulty AND streak advance together through the resolver's
      // partner function, instead of a separate setStreak + conditional setDifficulty.
      setLeverState((prev) => advanceLeverState(config, prev, correct))
      setCorrectIndex(typeof data.correctIndex === 'number' ? data.correctIndex : null)
      setLastDelta(delta)
      setPreviouslyAnswered(Boolean(data.previouslyAnswered))
      setFeedback(correct ? 'correct' : 'wrong')

      // Background prefetch for next question while student reviews feedback banner (untimed mode only, to preserve timer window)
      const nextIndex = index + 1
      if (nextIndex < total && config.lever !== 'time') {
        const nextLeverState = advanceLeverState(config, leverState, correct)
        const { difficulty: targetDiff, timeLimit: nextTimeLimit } = resolveLever(config, nextLeverState)
        prefetchedNextRef.current = null
        const promise = (async () => {
          let candidate = pickQuestion(pool, targetDiff, usedRef.current)
          let servedItem: QuizServe | null = null
          while (candidate) {
            usedRef.current.add(candidate.question.id)
            servedItem = await requestQuizServe(candidate.question.id, quizGameId(config.mode), sessionId, roundNo)
            if (servedItem.kind === 'ready' && servedItem.question) {
              usedRef.current.delete(candidate.question.id)
              candidate = { question: servedItem.question, difficultyHonored: false }
              usedRef.current.add(candidate.question.id)
            }
            if (servedItem.kind === 'ready' && servedItem.nonce !== null
              && (servedItem.timeLimit !== null) !== (config.lever === 'time')) {
              return null
            }
            if (servedItem.kind === 'ready' && servedItem.timeLimit !== null && servedItem.visibleSeconds === 0) {
              return null
            }
            if (servedItem.kind === 'ready') break
            if (servedItem.kind === 'temporary') {
              usedRef.current.delete(candidate.question.id)
              return null
            }
            candidate = pickQuestion(pool, targetDiff, usedRef.current)
          }
          if (!candidate || servedItem?.kind !== 'ready') return null
          return { nq: candidate, served: servedItem, timeLimit: nextTimeLimit }
        })()
        prefetchPromiseRef.current = promise
        promise.then((res) => {
          prefetchedNextRef.current = res
        }).catch(() => {
          prefetchedNextRef.current = null
        })
      }
    } catch (err) {
      console.error('quiz: /api/answer request failed', err)
    } finally {
      commitGuardRef.current = false
      setSubmitting(false)
    }
  }

  // Timer (time-pressure mode). Timeout = wrong answer.
  useEffect(() => {
    if (!config || config.lever !== 'time' || feedback !== 'none' || !q || !serveReady) return
    const iv = setInterval(() => {
      // Belt-and-suspenders on top of the ref guard inside commit(): if a
      // manual answer is already in flight, never queue a fabricated timeout
      // on top of it (FIX 3).
      if (commitGuardRef.current) return
      setTimeLeft((prev) => {
        if (prev <= 1) { setPicked(-1); void commit(null); return 0 }
        return prev - 1
      })
    }, 1000)
    timerRef.current = iv
    return () => {
      clearInterval(iv)
      if (timerRef.current === iv) timerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, feedback, q, serveReady])

  function handleAnswer(i: number) {
    if (feedback !== 'none' || commitGuardRef.current || !q || !serveReady) return
    setPicked(i)
    void commit(i)
  }

  async function next() {
    if (!config || nextLoading) return
    const nextIndex = index + 1
    if (nextIndex >= total) return finish()
    setNextLoading(true)
    setNextError(false)

    // Consume prefetch if ready or in-flight
    let prefetched = prefetchedNextRef.current
    if (!prefetched && prefetchPromiseRef.current) {
      prefetched = await prefetchPromiseRef.current
    }
    prefetchedNextRef.current = null
    prefetchPromiseRef.current = null

    if (prefetched && prefetched.served.kind === 'ready') {
      const { nq, served, timeLimit } = prefetched
      const servedTimeLimit = served.nonce !== null && served.timeLimit !== null
        ? served.timeLimit : timeLimit
      limitRef.current = isTime ? servedTimeLimit : null
      setQ(nq.question)
      setServeNonce(served.nonce)
      setServeReady(true)
      setDifficultyHonored(nq.difficultyHonored)
      setIndex(nextIndex)
      setPicked(null)
      setFeedback('none')
      setCorrectIndex(null)
      setLastDelta(0)
      setPreviouslyAnswered(false)
      setTimeLeft(served.visibleSeconds ?? servedTimeLimit)
      qStartRef.current = Date.now()
      setNextLoading(false)
      return
    }

    // Change 1: next question's difficulty + time limit both come from the
    // resolver, not a re-implemented `config.lever === 'adaptive' ? ... : ...`.
    const { difficulty: targetDiff, timeLimit } = resolveLever(config, leverState)
    let nq = pickQuestion(pool, targetDiff, usedRef.current)
    let served: QuizServe | null = null
    while (nq) {
      usedRef.current.add(nq.question.id)
      served = await requestQuizServe(nq.question.id, quizGameId(config.mode), sessionId, roundNo)
      if (served.kind === 'ready' && served.question) {
        usedRef.current.delete(nq.question.id)
        nq = { question: served.question, difficultyHonored: false }
        usedRef.current.add(nq.question.id)
      }
      if (served.kind === 'ready' && served.nonce !== null
        && (served.timeLimit !== null) !== (config.lever === 'time')) {
        setNextError(true)
        setNextLoading(false)
        return
      }
      if (served.kind === 'ready' && served.timeLimit !== null && served.visibleSeconds === 0) {
        setNextError(true)
        setNextLoading(false)
        return
      }
      if (served.kind === 'ready') break
      if (served.kind === 'temporary') {
        usedRef.current.delete(nq.question.id)
        setNextError(true)
        setNextLoading(false)
        return
      }
      nq = pickQuestion(pool, targetDiff, usedRef.current)
    }
    if (!nq || served?.kind !== 'ready') { setNextLoading(false); return finish() }
    // time_limit null-out is the same logging convention as the round-start site above.
    const servedTimeLimit = served.nonce !== null && served.timeLimit !== null
      ? served.timeLimit : timeLimit
    limitRef.current = isTime ? servedTimeLimit : null
    setQ(nq.question)
    setServeNonce(served.nonce)
    setServeReady(true)
    setDifficultyHonored(nq.difficultyHonored)
    setIndex(nextIndex)
    setPicked(null)
    setFeedback('none')
    setCorrectIndex(null)
    setLastDelta(0)
    setPreviouslyAnswered(false)
    setTimeLeft(served.visibleSeconds ?? servedTimeLimit)
    qStartRef.current = Date.now()
    setNextLoading(false)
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
    // This round hasn't been committed via recordRound yet (that only happens in
    // finish()), so roundNo — computed from session.roundsPlayed the same way
    // round_start above was — is the only correct number here. See app/results/page.tsx
    // for the already-committed counterpart, which reads it off lastRound instead.
    // Mid-round exit -> abandonRound (lib/game/game-context.tsx), not a bare emit --
    // this is the abandonment case, not a decline-after-offer.
    abandonRound(roundNo, { game_type: config ? quizGameId(config.mode) : null, mode: config?.mode ?? null, lever: config?.lever ?? null })
    router.push('/')
  }

  // HIGH 1: refuse to play rather than fall back to the seed bank -- see the
  // pool-fetch effect. Same error-banner structure and copy convention as
  // app/games/word/page.tsx's 'setup' phase and app/games/connections/page.tsx's
  // boardError, adapted to quiz's simpler single-screen layout (no in-page
  // setup/Start step to fall back to -- game-setup/page.tsx already ran).
  if (poolError) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <button onClick={() => router.push('/')} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors mb-8">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Back</span>
          </button>
          <div className="rounded-xl bg-red-600/20 border border-red-500/40 p-4 text-center text-red-200 text-sm font-semibold">
            {poolError === 'shortage'
              ? 'Not enough questions are ready for this course yet -- try again soon.'
              : 'Questions are temporarily unavailable. Please try again.'}
          </div>
          {poolError === 'temporary' && (
            <button
              onClick={() => { setPoolError(null); setPoolRetryKey((key) => key + 1) }}
              className="mt-4 w-full rounded-xl bg-blue-600 px-6 py-3 font-black text-white hover:bg-blue-500 transition-colors"
            >
              Retry
            </button>
          )}
        </div>
      </main>
    )
  }

  if (!config || !q) {
    return <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 grid place-items-center"><p className="text-slate-500">Preparing round…</p></main>
  }

  const progress = ((index + 1) / total) * 100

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
            {/* This branch is presentation, not a difficulty/time DECISION -- it only
                chooses which stat to display (clock vs. level); the values shown
                (timeLeft, leverState.difficulty) already came from the resolver
                above. Exempt from the Change 1 routing requirement for that reason.
                The Level badge is further gated on difficultyHonored -- leverState.
                difficulty ramps regardless, but pickQuestion (lib/game/questions.ts)
                only actually rank-picks by it once enough calibrated MCQs exist, so
                showing "Level N" otherwise would tell the student an adaptivity
                signal changed what they were served when it did not. Hidden rather
                than shown-but-wrong when not honoured, mirroring app/games/word/page.tsx. */}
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
            <p className="text-slate-400 text-xs uppercase font-semibold">Question {index + 1} of {total}</p>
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
            // Only known once /api/answer replies -- safe to reveal AFTER the
            // answer is committed, never before (package Q1).
            const isCorrect = i === correctIndex
            let cls = 'bg-slate-800/50 border-slate-700/50 hover:border-slate-600/50 text-slate-200'
            if (feedback !== 'none') {
              if (isCorrect) cls = 'bg-emerald-600/20 border-emerald-500/40 text-emerald-200'
              else if (isSelected) cls = 'bg-red-600/20 border-red-500/40 text-red-200'
              else cls = 'bg-slate-800/30 border-slate-700/30 opacity-50 text-slate-400'
            } else if (submitting) {
              if (isSelected) cls = 'bg-blue-600/20 border-blue-500/60 ring-2 ring-blue-500/40 text-blue-100 shadow-md'
              else cls = 'bg-slate-800/30 border-slate-700/30 opacity-60 text-slate-400'
            }
            return (
              <button
                key={i}
                onClick={() => handleAnswer(i)}
                disabled={feedback !== 'none' || submitting}
                className={`w-full rounded-xl border p-4 transition-all duration-200 ${cls} ${feedback === 'none' && !submitting ? 'cursor-pointer hover:shadow-lg' : 'cursor-default'}`}
              >
                <div className="flex items-center gap-4">
                  <div className={`flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center font-black ${submitting && isSelected && feedback === 'none' ? 'bg-blue-500/30 text-blue-200' : 'bg-slate-700/30'}`}>{String.fromCharCode(65 + i)}</div>
                  <span className="flex-1 text-left text-lg font-semibold">{option}</span>
                  {feedback === 'none' && submitting && isSelected && <Loader2 className="w-5 h-5 text-blue-400 animate-spin flex-shrink-0" />}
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
                {/* lastDelta is what /api/answer actually recorded -- rendered verbatim
                    rather than re-derived from an imported constant (package Q1). */}
                {feedback === 'correct'
                  ? (previouslyAnswered ? '🎉 Correct! (+0 pts — Already Answered)' : `🎉 Correct! +${lastDelta}`)
                  : (picked === -1 ? `⏱ Time up! ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}` : `❌ Wrong ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}`)}
              </p>
            </div>
            {nextError && <p role="alert" className="text-center text-sm text-red-200">The next question is temporarily unavailable. Try again.</p>}
            <button onClick={() => { void next() }} disabled={nextLoading} className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 p-1 shadow-lg hover:shadow-2xl transition-all duration-300 disabled:opacity-50">
              <div className="absolute inset-0 bg-gradient-to-r from-blue-500 to-cyan-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              <div className="relative bg-gradient-to-r from-blue-600 to-cyan-600 rounded-lg px-6 py-3">
                <p className="font-black text-white text-center">{nextLoading ? 'Preparing question…' : index === total - 1 ? 'See Results' : 'Next Question'}</p>
              </div>
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
