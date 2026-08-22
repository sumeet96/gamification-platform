'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronLeft, Check, X, Clock, Brain } from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { QUESTIONS, pickQuestion, type Question } from '@/lib/game/questions'
import {
  roundLength, quizGameId, QUIZ_OWNER_ID,
  initialLeverState, resolveLever, advanceLeverState, type LeverState,
  START_DIFFICULTY, TIME_BASE,
} from '@/lib/game/engine'

type Feedback = 'none' | 'correct' | 'wrong'
interface RoundTally {
  net: number; potential: number; correct: number; wrong: number
  answered: number; peakDifficulty: number; bestTimeMs: number | null
}

export default function Quiz() {
  const router = useRouter()
  const { getConfig, session, sessionId, studentId, recordRound, emit, abandonRound, getRoundToken, setRoundToken } = useGame()
  const roundToken = getRoundToken('quiz')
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
  const [shortage, setShortage] = useState(false)
  const [q, setQ] = useState<Question | null>(null)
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
  // True between firing the /api/answer request and getting its response, so a
  // second click (or the timeout timer) can't double-submit.
  const [submitting, setSubmitting] = useState(false)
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
  // HIGH 3 fix (22 Aug 2026 round-token rework): item ids whose duplicate-409
  // result has already been applied to `round`/leverState THIS round -- same
  // guard, same reasoning as app/games/word/page.tsx's appliedItemIdsRef.
  // Reset per round alongside usedRef in the pool-fetch effect below.
  const appliedItemIdsRef = useRef<Set<string>>(new Set())
  // MED 4 fix (22 Aug 2026 round-token rework): the server-authoritative
  // round number for the round currently in progress -- set from
  // /api/questions' `round` field (the SAME decision app/api/answer/route.ts
  // uses for `question_answered` rows), never `session.roundsPlayed + 1` (a
  // global, cross-game counter that could disagree with it the moment a
  // student played choose-word first). A ref, not state: read from callbacks
  // (commit/finish/exit) defined before the pool-fetch effect's async
  // closure would have committed a state update, same reasoning as
  // limitRef/qStartRef below.
  const roundNumberRef = useRef(1)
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

  const total = config ? roundLength(config.mode) : 0
  const isTime = config?.lever === 'time'

  // Fetch the question pool (AI-generated from Neon, else seed) and initialise the round.
  useEffect(() => {
    if (!config) return
    let cancelled = false
    ;(async () => {
      let p: Question[]
      // MED 4 fix (22 Aug 2026 round-token rework): the round number this
      // round's lifecycle events get labelled with -- filled in from
      // /api/questions' `round` field below when the DB-backed path is
      // taken; stays null on the seed/no-DB path, which has no server round
      // concept at all (see the `roundNo` fallback further down).
      let serverRound: number | null = null
      try {
        // ROUND TOKEN (dedupe-hole closure, 22 Aug 2026): session_id seeds a
        // brand-new sitting only when there's no round token yet to present;
        // round_token (if this tab already holds one from a previous round of
        // THIS sitting) tells the server to advance to the next round, same
        // sitting -- see app/api/questions/route.ts's header. app/api/answer/
        // route.ts is where this token actually gets verified and used;
        // nothing below reads `round` off anything client-side for scoring.
        const params = new URLSearchParams({ session_id: sessionId })
        if (roundToken) params.set('round_token', roundToken)
        const res = await fetch(`/api/questions?${params.toString()}`)
        const data = await res.json()
        if (data?.source === 'seed' && Array.isArray(data?.questions)) {
          // The ONLY legitimate fallback to the client seed bank: /api/questions
          // returns this exact shape unconditionally when getSql() is unconfigured
          // (local dev, no course to be wrong about) -- a real signal read off the
          // response, not a guess made because something else failed.
          p = data.questions
        } else if (res.ok && Array.isArray(data?.questions) && data.questions.length) {
          p = data.questions
          // Persist the freshly minted/advanced round token for this round's
          // /api/answer calls -- see the header comment above.
          if (typeof data.roundToken === 'string') setRoundToken('quiz', data.roundToken)
          if (typeof data.round === 'number') serverRound = data.round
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
          if (!cancelled) setShortage(true)
          return
        }
      } catch {
        // A thrown fetch/parse failure can't be told apart from a real
        // shortage from here, and the genuine no-DB dev case never throws (it
        // resolves 200 with source:'seed') -- fail closed rather than risk
        // serving the seed bank against a real, scoped deployment.
        if (!cancelled) setShortage(true)
        return
      }
      if (cancelled) return
      // No server round means the seed/no-DB dev path above -- the only case
      // with no round-token concept at all, so the old global cross-game
      // counter is the correct (and only) fallback here, not a lingering bug.
      const roundNo = serverRound ?? session.roundsPlayed + 1
      roundNumberRef.current = roundNo
      // Change 1: starting difficulty/time limit come from the resolver, not a
      // re-implemented `config.lever === 'adaptive' ? ... : ...` here.
      const startState = initialLeverState(config)
      const { difficulty: startDiff, timeLimit: startLimit } = resolveLever(config, startState)
      usedRef.current = new Set()
      appliedItemIdsRef.current = new Set()
      const first = pickQuestion(p, startDiff, usedRef.current)
      if (first) usedRef.current.add(first.question.id)
      // time_limit is only meaningful (and only logged) for the time lever --
      // resolveLever always returns a number, so the null-out here is a logging
      // convention (db/schema.sql), not a re-decision of which lever is active.
      limitRef.current = config.lever === 'time' ? startLimit : null
      setPool(p)
      setLeverState(startState)
      setIndex(0)
      setRound({ net: 0, potential: 0, correct: 0, wrong: 0, answered: 0, peakDifficulty: startDiff, bestTimeMs: null })
      setQ(first?.question ?? null)
      setDifficultyHonored(first?.difficultyHonored ?? false)
      setPicked(null)
      setFeedback('none')
      setCorrectIndex(null)
      setLastDelta(0)
      setTimeLeft(startLimit)
      qStartRef.current = Date.now()
      emit({ event_type: 'round_start', game_type: quizGameId(config.mode), mode: config.mode, lever: config.lever, round: roundNo, difficulty_level: startDiff })
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config])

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
    if (feedback !== 'none' || commitGuardRef.current || !config || !q) return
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
          selected,
          game_type: quizGameId(config.mode),
          mode: config.mode,
          lever: config.lever,
          round: roundNumberRef.current,
          // The server derives session_id/round from this, never from the
          // two fields above -- see app/api/answer/route.ts's header. Still
          // sending session_id/round is harmless informational noise, kept
          // for the same reason lever/time_limit are still sent even though
          // that route already ignores those too.
          round_token: roundToken,
          difficulty_level: leverState.difficulty,
          time_limit: limitRef.current,
          time_taken_ms: elapsed,
          round_net_before: round.net,
        }),
      })
      const data = await res.json()
      // Refresh the round token regardless of ok/duplicate/failure -- both a
      // success and an idempotent "already answered" replay carry a freshly
      // reissued one (same sitting, same round, extended expiry); a hard
      // failure (missing/invalid/expired token) carries none, so this is a
      // no-op there.
      if (typeof data?.roundToken === 'string') setRoundToken('quiz', data.roundToken)
      if (!res.ok || !data?.ok) {
        console.error('quiz: /api/answer failed', data)
        if (data?.expired) {
          // The round token outlived ROUND_TOKEN_TTL_SECONDS -- an expected
          // lifecycle event for a genuinely slow round, never an attack.
          // Never a dead end: end the round gracefully with whatever was
          // answered so far, exactly like a normal finish, rather than leave
          // the student stuck retrying a token that can never become valid
          // again (see app/api/answer/route.ts's header for the contract).
          finish()
          return
        }
        if (data?.duplicate) {
          // HIGH 3 fix (22 Aug 2026 round-token rework): the original submit
          // for this question already scored server-side, and the 409
          // payload now carries what it recorded (correct/correctIndex/
          // pointsDelta/netAfter) instead of nothing -- mirrors
          // app/games/word/page.tsx's identical `duplicate` branch. Before
          // this, feedback stayed 'none' forever: the Next button never
          // renders (gated on `feedback !== 'none'`) and the options stay
          // clickable (`disabled={feedback !== 'none' || submitting}`), so
          // every re-click just 409'd again -- the only escape was Exit,
          // which never logs the answer. Gated on appliedItemIdsRef so a
          // genuine double-duplicate response (e.g. two requests racing for
          // the same question) cannot double-count the same delta into
          // `round`.
          if (!appliedItemIdsRef.current.has(q.id)) {
            appliedItemIdsRef.current.add(q.id)
            const dupCorrect = typeof data.correct === 'boolean' ? data.correct : false
            const dupDelta = typeof data.pointsDelta === 'number' ? data.pointsDelta : 0
            setRound((r) => ({
              net: r.net + dupDelta,
              potential: r.potential + (dupCorrect ? dupDelta : 0),
              correct: r.correct + (dupCorrect ? 1 : 0),
              wrong: r.wrong + (dupCorrect ? 0 : 1),
              answered: r.answered + 1, // count it, so the round length is right
              peakDifficulty: Math.max(r.peakDifficulty, leverState.difficulty),
              bestTimeMs: r.bestTimeMs, // no authoritative timing for the original attempt
            }))
            setLeverState((prev) => advanceLeverState(config, prev, dupCorrect))
            setCorrectIndex(typeof data.correctIndex === 'number' ? data.correctIndex : null)
            setLastDelta(dupDelta)
            setFeedback(dupCorrect ? 'correct' : 'wrong')
          }
        }
        return
      }
      const correct: boolean = data.correct
      const delta: number = data.pointsDelta
      // FIX 3 (mirrors app/games/word/page.tsx): belt-and-suspenders against
      // a genuine success response for a question whose result was already
      // applied via the duplicate branch above.
      if (!appliedItemIdsRef.current.has(q.id)) {
        appliedItemIdsRef.current.add(q.id)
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
      }
      setCorrectIndex(typeof data.correctIndex === 'number' ? data.correctIndex : null)
      setLastDelta(delta)
      setFeedback(correct ? 'correct' : 'wrong')
    } catch (err) {
      console.error('quiz: /api/answer request failed', err)
    } finally {
      commitGuardRef.current = false
      setSubmitting(false)
    }
  }

  // Timer (time-pressure mode). Timeout = wrong answer.
  useEffect(() => {
    if (!config || config.lever !== 'time' || feedback !== 'none' || !q) return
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
  }, [config, feedback, q])

  function handleAnswer(i: number) {
    if (feedback !== 'none' || commitGuardRef.current || !q) return
    setPicked(i)
    void commit(i)
  }

  function next() {
    if (!config) return
    const nextIndex = index + 1
    if (nextIndex >= total) return finish()
    // Change 1: next question's difficulty + time limit both come from the
    // resolver, not a re-implemented `config.lever === 'adaptive' ? ... : ...`.
    const { difficulty: targetDiff, timeLimit } = resolveLever(config, leverState)
    const nq = pickQuestion(pool, targetDiff, usedRef.current)
    if (!nq) return finish()
    usedRef.current.add(nq.question.id)
    // time_limit null-out is the same logging convention as the round-start site above.
    limitRef.current = isTime ? timeLimit : null
    setQ(nq.question)
    setDifficultyHonored(nq.difficultyHonored)
    setIndex(nextIndex)
    setPicked(null)
    setFeedback('none')
    setCorrectIndex(null)
    setLastDelta(0)
    setTimeLeft(timeLimit)
    qStartRef.current = Date.now()
  }

  function finish() {
    if (!config) return
    recordRound({
      net: round.net, potential: round.potential, correct: round.correct, wrong: round.wrong,
      answered: round.answered, peakDifficulty: round.peakDifficulty, bestTimeMs: round.bestTimeMs,
      lever: config.lever, mode: config.mode, round: roundNumberRef.current,
    })
    router.push('/results')
  }

  function exit() {
    // This round hasn't been committed via recordRound yet (that only happens
    // in finish()), so roundNumberRef.current -- the server-authoritative
    // round the pool-fetch effect recorded at round start (MED 4 fix) -- is
    // the only correct number here. See app/results/page.tsx for the
    // already-committed counterpart, which reads it off lastRound instead.
    // Mid-round exit -> abandonRound (lib/game/game-context.tsx), not a bare emit --
    // this is the abandonment case, not a decline-after-offer.
    abandonRound(roundNumberRef.current, { game_type: config ? quizGameId(config.mode) : null, mode: config?.mode ?? null, lever: config?.lever ?? null })
    router.push('/')
  }

  // HIGH 1: refuse to play rather than fall back to the seed bank -- see the
  // pool-fetch effect. Same error-banner structure and copy convention as
  // app/games/word/page.tsx's 'setup' phase and app/games/connections/page.tsx's
  // boardError, adapted to quiz's simpler single-screen layout (no in-page
  // setup/Start step to fall back to -- game-setup/page.tsx already ran).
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
            }
            return (
              <button
                key={i}
                onClick={() => handleAnswer(i)}
                disabled={feedback !== 'none' || submitting}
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
                {/* lastDelta is what /api/answer actually recorded -- rendered verbatim
                    rather than re-derived from an imported constant (package Q1). */}
                {feedback === 'correct'
                  ? `🎉 Correct! +${lastDelta}`
                  : (picked === -1 ? `⏱ Time up! ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}` : `❌ Wrong ${lastDelta < 0 ? `−${Math.abs(lastDelta)}` : lastDelta}`)}
              </p>
            </div>
            <button onClick={next} className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 p-1 shadow-lg hover:shadow-2xl transition-all duration-300">
              <div className="absolute inset-0 bg-gradient-to-r from-blue-500 to-cyan-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
              <div className="relative bg-gradient-to-r from-blue-600 to-cyan-600 rounded-lg px-6 py-3">
                <p className="font-black text-white text-center">{index === total - 1 ? 'See Results' : 'Next Question'}</p>
              </div>
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
