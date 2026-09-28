'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ChevronLeft, Check, X, Clock, Brain, Trophy, Zap, ArrowRight, Sparkles, Link2, Flame, AlertTriangle,
} from 'lucide-react'
import { useGame } from '@/lib/game/game-context'
import { useExperimentalArm } from '@/lib/game/use-experimental-arm'
import { useAbandonOnPagehide } from '@/lib/game/use-abandon-on-pagehide'
import {
  initialLeverState, resolveLever, advanceLeverState, type LeverState,
  FIXED_DIFFICULTY, type GameConfig, type Mode, type RoundSummary,
} from '@/lib/game/engine'
import { boardSucceeded } from '@/lib/games/match'
import { getGame, type BoardPoints } from '@/lib/games/registry'
import { parseDifficultyHonored } from '@/lib/games/item-select'
import { classifyServeResponse } from '@/lib/games/serve-response'
import { isMatchServePayload } from '@/lib/games/serve-payload'
import { visibleSecondsAfterServe } from '@/lib/game/serve-timer'

const MATCH_GAME_ID = 'match'
const MATCH_POINTS = getGame(MATCH_GAME_ID).points as BoardPoints

// UNCONFIRMED, flagged rather than asserted: how many boards make one "round"
// for match is not specified anywhere in the spec. The quiz's roundLength()
// (10/20 questions, lib/game/engine.ts) is calibrated for single MCQs, not
// six-pair boards, so it is deliberately not reused here -- 20 boards would be
// a very long sitting. Three keeps a round short enough to reasonably ask
// "keep going?" without inventing a rapid/normal split the registry doesn't
// have (match has exactly one GAME_REGISTRY entry, not -rapid/-normal like quiz).
const BOARDS_PER_ROUND = 3

interface ClueItem { itemId: string; clue: string }
// FIX 1: `boardToken` is the server-signed claim over this exact board (issued
// by GET /api/match/board) -- it rides along with the board data and is sent
// back verbatim on submit. Never generated or altered client-side.
interface BoardData {
  clues: ClueItem[]; terms: string[]; boardToken: string; progressVersion: number; timeLimited: boolean
  attemptSessionId: string; clientRound: number; boardOrdinal: number
  isPracticeMode?: boolean
}
interface PairResult { itemId: string; correct: boolean; submitted: string | null; term: string; previouslyMatched?: boolean }
// FIX 10: a bank tile's identity is this synthetic `id`, assigned once at
// fetch time -- NOT the term string. Two content_items rows can legitimately
// share a term string (now that boards can be re-served with overlapping
// decks), and keying/filtering by the string itself either collides React
// keys or (worse) removes every copy of a duplicate term when only one tile
// was placed. The id carries no information about which clue it answers --
// it's assigned in whatever (already server-shuffled) order `terms` arrived in.
interface BankTile { id: string; term: string }
interface ScoredBoard {
  total: number; correctCount: number; accrual: number; bonus: number; floor: number
  net: number; potential: number; perfect: boolean; pairs: PairResult[]; timedOut?: boolean; roundStopped?: boolean
}

// 'timedOut' (FIX 1): terminal state for a submit that failed BECAUSE the
// clock hit zero -- distinct from 'playing' so the countdown effect's re-arm
// (FIX 9) never fires again for this board. See submitBoard's `trigger` param.
type Phase = 'setup' | 'loading' | 'playing' | 'revealing' | 'boardResult' | 'roundResult' | 'timedOut'

// What's currently "in hand" -- either a bank tile or a tile picked back up
// out of a slot. Clicking a slot with something selected places it there
// (see placeSelected below); clicking a slot with nothing selected picks its
// tile back up. This is what keeps every submission a legal bijection: a
// term only ever exists in the bank or in exactly one slot, never both.
// FIX 10: the bank case carries the tile's `id`, not just its term string, so
// placing/removing a specific tile never touches another tile that happens to
// have the same text.
type Selected = { source: 'bank'; id: string; term: string } | { source: 'slot'; itemId: string; term: string } | null

interface RoundTotals {
  net: number; potential: number; accrual: number; bonus: number; floor: number
  correctPairs: number; totalPairs: number; boardsPlayed: number; boardsSucceeded: number
  peakDifficulty: number; bestTimeMs: number | null
}

const EMPTY_TOTALS: RoundTotals = {
  net: 0, potential: 0, accrual: 0, bonus: 0, floor: 0,
  correctPairs: 0, totalPairs: 0, boardsPlayed: 0, boardsSucceeded: 0,
  peakDifficulty: FIXED_DIFFICULTY, bestTimeMs: null,
}

export default function MatchGame() {
  const router = useRouter()
  const {
    getConfig, session, sessionId, setConfig,
    recordRound, noteServerOwnedRoundTerminal, registerContinue, announceRoundOffer, emit, abandonRound,
  } = useGame()
  // FIX 5 (A5 review): only a config this game's own setup screen set,
  // tagged MATCH_GAME_ID, is ever handed back -- see lib/game/engine.ts's
  // configBelongsTo.
  const config = getConfig(MATCH_GAME_ID)

  const [phase, setPhase] = useState<Phase>('setup')
  // The lever is no longer a student choice -- it comes from the server-
  // assigned experimental arm (lib/game/use-experimental-arm.ts), exactly
  // like the quiz's app/game-setup/page.tsx. `armResolved` gates Start below
  // so a student can never begin a round on the unassigned/inert fallback
  // just because the arm fetch hadn't returned yet.
  const { lever: armLever, timeDose: armTimeDose, resolved: armResolved, failed: armFailed } = useExperimentalArm()
  // FIX 6: was hardcoded to 'normal' in the submit body below -- the student
  // now picks, same as the quiz (which picks via which dashboard tile is
  // clicked; match has one tile, so it picks here instead).
  const [modeChoice, setModeChoice] = useState<Mode>('normal')
  const [leverState, setLeverState] = useState<LeverState>({ difficulty: FIXED_DIFFICULTY, streak: 0 })
  const [board, setBoard] = useState<BoardData | null>(null)
  // Whether the SERVER actually honoured a difficulty preference for the
  // current board (lib/games/match-board-select.ts's RankedSelection.
  // difficultyHonored, surfaced by GET /api/match/board). All term rows are
  // NULL difficulty today, so this is false in practice -- the "Level N"
  // badge below is gated on it, mirroring app/games/word/page.tsx, so the
  // student is never shown an adaptivity signal that didn't actually change
  // what they were served.
  const [difficultyHonored, setDifficultyHonored] = useState(false)
  const [placements, setPlacements] = useState<Record<string, string | null>>({})
  const [bank, setBank] = useState<BankTile[]>([])
  const [selected, setSelected] = useState<Selected>(null)
  const [submitting, setSubmitting] = useState(false)
  const [scored, setScored] = useState<ScoredBoard | null>(null)
  const [revealIndex, setRevealIndex] = useState(0)
  const [combo, setCombo] = useState(0)
  const [roundTotals, setRoundTotals] = useState<RoundTotals>(EMPTY_TOTALS)
  const [roundNo, setRoundNo] = useState(0)
  const [timeLeft, setTimeLeft] = useState(0)
  const [boardError, setBoardError] = useState<string | null>(null)
  // Match progress is durable server state, not a client-side terminal
  // payload. Every placement queues a complete, validated snapshot against
  // this version; a terminal action only names the signed board attempt.
  const [placementSyncError, setPlacementSyncError] = useState<string | null>(null)
  // FIX 9: bumped whenever a board submit fails so the countdown-timer effect
  // (deps below) is forced to re-run and re-arm a fresh interval. Without
  // this, a failed submit leaves `phase` unchanged, no other dep changes, and
  // the clock freezes for the rest of the board.
  const [timerResetKey, setTimerResetKey] = useState(0)
  const [roundSummaryIncomplete, setRoundSummaryIncomplete] = useState(false)

  const boardStartRef = useRef(0)
  const commitGuardRef = useRef(false) // guards against a double board-submit, same pattern as app/quiz/page.tsx
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // round_net_before for the NEXT board's submit call -- a per-round running
  // total, mirroring app/quiz/page.tsx's `round.net`. A ref because it must be
  // read synchronously inside submitBoard, not one render behind a setState.
  const roundNetRef = useRef(0)
  const progressVersionRef = useRef(0)
  const placementQueueRef = useRef<Promise<void>>(Promise.resolve())
  const placementSyncErrorRef = useRef(false)
  const completedBoardCountRef = useRef(0)

  function abandonFailedServe(cfg: GameConfig, state: LeverState, round: number, boardOrdinal: number) {
    if (boardOrdinal === 1) {
      emit({
        event_type: 'round_start', game_type: MATCH_GAME_ID, mode: cfg.mode, lever: cfg.lever,
        round, difficulty_level: resolveLever(cfg, state, 'board').difficulty,
      })
    }
    abandonRound(round, { game_type: MATCH_GAME_ID, mode: cfg.mode, lever: cfg.lever })
  }

  const isTime = config?.lever === 'time'

  // ---- Board fetch -------------------------------------------------------
  // Takes `cfg` explicitly rather than reading the `config` from context: the
  // very first call happens in the same tick as setConfig(cfg) below, before
  // that state update has propagated to a re-render, so closing over the
  // context value here would read a stale (often null) config.
  // `round` is likewise passed explicitly rather than read from the `roundNo`
  // state -- beginRound computes the round number locally before that state
  // update has committed either, so reading state here could serve the wrong
  // round's exclusion set (FIX 1c).
  async function fetchBoard(cfg: GameConfig, state: LeverState, round: number, boardOrdinal: number) {
    setPhase('loading')
    setBoardError(null)
    // FIX 4: match is board-grained, not item-grained -- pass the 'board'
    // timing profile through the single lever chokepoint so the clock is
    // sized for six placements, not one MCQ.
    const { difficulty } = resolveLever(cfg, state, 'board')
    try {
      const params = new URLSearchParams({ difficulty: String(difficulty), mode: cfg.mode, session_id: sessionId, round: String(round), board_ordinal: String(boardOrdinal) })
      const serveStartedAt = performance.now()
      const res = await fetch(`/api/match/board?${params.toString()}`)
      const data = await res.json() as {
        ok?: unknown; error?: unknown; retryable?: unknown
        clues?: unknown; terms?: unknown; boardToken?: unknown; difficultyHonored?: unknown; progressVersion?: unknown; placements?: unknown; remainingTimeSeconds?: unknown; lever?: unknown; mode?: unknown
        attemptSessionId?: unknown; clientRound?: unknown; boardOrdinal?: unknown; createdByRequest?: unknown
        isPracticeMode?: unknown
      }
      const responseKind = classifyServeResponse(
        res.status,
        data,
        isMatchServePayload(data),
        'not enough term items',
      )
      if (responseKind !== 'success') {
        setBoardError(
          responseKind === 'shortage'
            ? 'Not enough term items are ready for a board yet -- try again soon.'
            : responseKind === 'temporary'
              ? 'Boards are temporarily unavailable. Please try again.'
              : 'Could not load a board. Please try again.'
        )
        // FIX 2: this round (`round`) started with a round_start already logged
        // (beginRound) but can never reach a board now -- it must still consume
        // its round number, or Start Round reuses it (session.roundsPlayed never
        // advanced). abandonRound (lib/game/game-context.tsx) is the shared call
        // for exactly this: a board fetch failure ends a started round without
        // completing it, same category as the quiz's abandoned-round fix (1 Aug
        // 2026) and match's own reintroduction of it (package A1).
        abandonFailedServe(cfg, state, round, boardOrdinal)
        setPhase('setup')
        return
      }
      const clues: ClueItem[] = data.clues as ClueItem[]
      const terms: string[] = data.terms as string[]
      const boardToken: string = data.boardToken as string
      if (!Number.isInteger(data.progressVersion) || (data.progressVersion as number) < 0) {
        console.error('match: board response missing progress version')
        setBoardError('Boards are temporarily unavailable. Please try again.')
        abandonRound(round, { game_type: MATCH_GAME_ID, mode: cfg.mode, lever: cfg.lever })
        setPhase('setup')
        return
      }
      const progressVersion = data.progressVersion as number
      const restoredPlacements = data.placements as Record<string, string | null>
      if (!restoredPlacements || typeof restoredPlacements !== 'object') throw new Error('match board response missing placements')
      if (data.lever !== 'time' && data.lever !== 'none') throw new Error('match board response missing effective lever')
      if (data.lever === 'time' && (typeof data.remainingTimeSeconds !== 'number' || !Number.isFinite(data.remainingTimeSeconds) || data.remainingTimeSeconds < 0)) {
        throw new Error('match board response missing server countdown')
      }
      if (data.lever === 'none' && data.remainingTimeSeconds !== null) throw new Error('match timer-off board carried a countdown')
      const servedMode: Mode = data.mode === 'rapid' ? 'rapid' : 'normal'
      const servedLever = data.lever as 'time' | 'none'
      const adoptedConfig: GameConfig = {
        mode: servedMode,
        lever: servedLever,
        fixedDifficulty: FIXED_DIFFICULTY,
        ownerGameId: MATCH_GAME_ID,
        timeDose: armTimeDose,
      }
      setConfig(adoptedConfig)
      setModeChoice(servedMode)
      const servedRound = data.clientRound as number
      const servedBoardOrdinal = data.boardOrdinal as number
      const recoveredWithoutAggregates = data.attemptSessionId !== sessionId
        || servedBoardOrdinal !== completedBoardCountRef.current + 1
      setRoundSummaryIncomplete(recoveredWithoutAggregates)
      setRoundNo(servedRound)
      setBoard({ clues, terms, boardToken, progressVersion, timeLimited: data.lever === 'time',
        attemptSessionId: data.attemptSessionId as string, clientRound: servedRound, boardOrdinal: servedBoardOrdinal,
        isPracticeMode: Boolean(data.isPracticeMode) })
      progressVersionRef.current = progressVersion
      placementQueueRef.current = Promise.resolve()
      placementSyncErrorRef.current = false
      setPlacementSyncError(null)
      // Only ever true once the route actually exposes selectBoard's
      // difficultyHonored decision -- absent or non-boolean defaults to
      // false and the Level badge stays hidden, never a client-side guess.
      setDifficultyHonored(parseDifficultyHonored(data.difficultyHonored))
      // FIX 10: assign each tile a stable id at fetch time, independent of
      // its term text, so duplicate term strings never collide on removal or
      // on the React `key` below.
      const placed = new Map<string, number>()
      for (const value of Object.values(restoredPlacements)) if (value !== null) placed.set(value, (placed.get(value) ?? 0) + 1)
      const remainingTerms = terms.filter((term) => {
        const count = placed.get(term) ?? 0
        if (count === 0) return true
        placed.set(term, count - 1)
        return false
      })
      setBank(remainingTerms.map((term, i) => ({ id: `tile-${i}`, term })))
      setPlacements(restoredPlacements)
      setSelected(null)
      setTimeLeft(data.lever === 'time'
        ? visibleSecondsAfterServe(data.remainingTimeSeconds as number, performance.now() - serveStartedAt)
        : 0)
      boardStartRef.current = Date.now()
      if (data.createdByRequest === true && servedBoardOrdinal === 1 && data.attemptSessionId === sessionId) {
        emit({
          event_type: 'round_start', game_type: MATCH_GAME_ID, mode: adoptedConfig.mode, lever: adoptedConfig.lever,
          round: servedRound, difficulty_level: resolveLever(adoptedConfig, state, 'board').difficulty,
        })
      }
      setPhase('playing')
    } catch (err) {
      console.error('match: board fetch failed', err)
      setBoardError('Boards are temporarily unavailable. Please try again.')
      // FIX 2: same round-number consumption as the non-ok branch above.
      abandonFailedServe(cfg, state, round, boardOrdinal)
      setPhase('setup')
    }
  }

  // ---- Round lifecycle -----------------------------------------------------

  function beginRound(cfg: GameConfig) {
    const startState = initialLeverState(cfg)
    const nextRoundNo = session.roundsPlayed + 1
    setRoundNo(nextRoundNo)
    setRoundTotals(EMPTY_TOTALS)
    completedBoardCountRef.current = 0
    setRoundSummaryIncomplete(false)
    roundNetRef.current = 0
    setScored(null)
    setLeverState(startState)
    void fetchBoard(cfg, startState, nextRoundNo, 1)
  }

  function startRound() {
    if (!armResolved) return
    const cfg: GameConfig = {
      mode: modeChoice, lever: armLever, fixedDifficulty: FIXED_DIFFICULTY, ownerGameId: MATCH_GAME_ID, timeDose: armTimeDose,
    }
    setConfig(cfg)
    beginRound(cfg)
  }

  function keepGoing() {
    if (!config) return
    if (board && board.attemptSessionId === sessionId) {
      noteServerOwnedRoundTerminal(roundNo)
    }
    registerContinue()
    beginRound(config)
  }

  function stopRound() {
    if (!config) return
    emit({
      event_type: 'round_stop',
      game_type: MATCH_GAME_ID,
      mode: config.mode,
      lever: config.lever,
      round: roundNo,
      session_id: board?.attemptSessionId,
    })
    if (board && board.attemptSessionId === sessionId) {
      noteServerOwnedRoundTerminal(roundNo)
    }
    router.push('/')
  }

  // Header "Exit" -- only abandons a round/board if one was actually under
  // way. A board that's still holding an unsubmitted set of placements also
  // gets a best-effort terminal_reason 'abandoned' submit so they aren't lost
  // from the event log entirely -- fire-and-forget (keepalive) since we're
  // navigating away regardless, same reasoning connections' and crossword's
  // exitMidRound use. Reuses submitBoard itself (not a second, divergent
  // payload) so the board_token/submission shape can never drift from the
  // real Submit path.
  //
  // Review fix: the guard used to be `phase === 'playing'` only, which missed
  // 'timedOut' -- the terminal state entered when a timeout auto-submit
  // itself FAILS (transient 500, dropped connection, a superseded-token 409;
  // see submitBoard's trigger:'timeout' branch). That is exactly the board
  // this abandon-submit exists to preserve, and it was the one phase the
  // original guard didn't cover. The predicate is deliberately phase-based
  // rather than "board != null": 'revealing' / 'boardResult' / 'roundResult'
  // also hold a non-null `board`, but only because a submit for it already
  // SUCCEEDED (submitBoard's success branch is the only place that sets
  // `scored` and advances past 'playing'/'timedOut') -- resubmitting there
  // would be a double-submit attempt, not a rescue. 'loading' is excluded
  // too: fetchBoard only overwrites `board` state on a successful response,
  // so mid-fetch for the NEXT board, `board` still holds the PREVIOUS
  // (already-submitted) board's data. 'playing' and 'timedOut' are therefore
  // the only two phases where the placements currently in state were never
  // recorded by a successful submit -- "we still hold an unsubmitted board",
  // not a hand-picked phase list.
  //
  // Cannot double-submit: by the time 'timedOut' is showing, submitBoard's
  // own `finally` has already reset commitGuardRef.current to false (that
  // reset is what lets Retry on the timedOut screen work at all), so this
  // call isn't blocked by the ref -- but the server-side dedupe is what
  // actually prevents a double-scored board. insertBoardCompleteAtomic
  // (app/api/match/submit/route.ts) keys on the board_token's nonce via a
  // partial unique index with `on conflict ... do nothing`: whichever request
  // (this abandon-submit, a stray in-flight timeout retry, a double-clicked
  // Retry) lands first wins, and every other one gets back a 409 'duplicate'
  // rather than writing a second row.
  //
  // Shared by every exit path (Exit button, tab close/refresh, browser Back,
  // any client-side navigation) via useAbandonOnPagehide below -- this is the
  // one implementation, not a copy kept in sync by hand. A confirmed board
  // is terminalized server-side, so only the local cursor moves here; a
  // pre-board failure still uses the client-owned abandonRound path below.
  function abandonInFlightBoard() {
    if ((phase === 'playing' || phase === 'timedOut') && board && config) {
      if (board.attemptSessionId === sessionId) noteServerOwnedRoundTerminal(board.clientRound)
      void submitBoard(config, leverState, 'manual', { terminalReason: 'abandoned', keepalive: true })
      return
    }
    if (config && roundNo > 0) {
      abandonRound(roundNo, { game_type: MATCH_GAME_ID, mode: config.mode, lever: config.lever })
    }
  }

  // Tab close / refresh / navigate-away-by-URL fire no click handler; browser
  // Back and any client-side (App Router) navigation fire no 'pagehide'
  // either. Both are covered by the hook below, which also backs the Exit
  // button's fire via the function it returns -- one `hasFiredRef` inside the
  // hook covers all three so none of them can double-fire or drift apart.
  const fireAbandon = useAbandonOnPagehide(
    () => (phase === 'playing' || phase === 'timedOut') && !!board && !!config,
    abandonInFlightBoard,
  )

  function exitMidRound() {
    fireAbandon()
    router.push('/')
  }

  function finishRound() {
    if (!config) return
    if (!roundSummaryIncomplete) {
      const summary: RoundSummary = {
        net: roundTotals.net,
        potential: roundTotals.potential,
        correct: roundTotals.correctPairs,
        wrong: roundTotals.totalPairs - roundTotals.correctPairs,
        answered: roundTotals.totalPairs,
        peakDifficulty: roundTotals.peakDifficulty,
        bestTimeMs: roundTotals.bestTimeMs,
        lever: config.lever,
        mode: config.mode,
        round: roundNo,
      }
      recordRound(summary)
    }
    setPhase('roundResult')
  }

  // Announce the Keep Going affordance the instant it actually renders --
  // mirrors app/results/page.tsx's effect. announceRoundOffer's own ref guard
  // (lib/game/game-context.tsx) makes this fire once per round even though
  // this effect is allowed to re-run.
  useEffect(() => {
    if (phase !== 'roundResult' || !config) return
    announceRoundOffer(roundNo, { game_type: MATCH_GAME_ID, mode: config.mode, lever: config.lever })
  }, [phase, roundNo, config, announceRoundOffer])

  // ---- Board submit --------------------------------------------------------

  /**
   * Serialise snapshots locally as well as versioning them on the server. A
   * click can move two slots at once; sending the complete next placement map
   * means the server can validate the board as a legal partial bijection and
   * expiry can honestly grade the last acknowledgement. The queue also keeps
   * a fast sequence of clicks from turning network reordering into a stale
   * write.
   */
  function acknowledgePlacements(nextPlacements: Record<string, string | null>) {
    const boardToken = board?.boardToken
    if (!boardToken) return
    const snapshot = { ...nextPlacements }
    const send = async () => {
      const res = await fetch('/api/match/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          action: 'progress',
          board_token: boardToken,
          progress_version: progressVersionRef.current + 1,
          placements: snapshot,
        }),
      })
      const data = await res.json() as { ok?: unknown; progressVersion?: unknown; error?: unknown }
      if (!res.ok || data.ok !== true || !Number.isInteger(data.progressVersion) || (data.progressVersion as number) < 0) {
        throw new Error(typeof data.error === 'string' ? data.error : 'placement acknowledgement failed')
      }
      progressVersionRef.current = data.progressVersion as number
      setBoard((current) => current && current.boardToken === boardToken
        ? { ...current, progressVersion: progressVersionRef.current }
        : current)
      placementSyncErrorRef.current = false
      setPlacementSyncError(null)
    }
    placementQueueRef.current = placementQueueRef.current.then(send, send).catch((error: unknown) => {
      console.error('match: placement acknowledgement failed', error)
      placementSyncErrorRef.current = true
      setPlacementSyncError('Your latest placement has not saved yet. Make another move or try submitting again.')
    })
  }

  async function awaitPlacementAcknowledgements(): Promise<boolean> {
    // A transient failure leaves the server with an older snapshot. Requeueing
    // the complete current map gives an explicit Submit a safe retry without
    // ever treating unsaved browser state as scoreable.
    if (placementSyncErrorRef.current) acknowledgePlacements(placements)
    await placementQueueRef.current
    return !placementSyncErrorRef.current
  }

  // `trigger` (FIX 1) distinguishes WHY this submit fired, not just whether it
  // failed: 'timeout' means the countdown reached zero and force-submitted;
  // 'manual' means the student clicked Submit (or hit Retry on the FIX 1
  // terminal screen) while the clock was still running or timing isn't in
  // play at all. This is read off the CALL SITE, never off `timeLeft` state --
  // by the time a failed fetch's `await` resolves, timeLeft may already have
  // been re-rendered to something else, so the trigger has to travel with the
  // call, not be re-derived afterwards.
  // `opts.terminalReason` is the abandon path (exitMidRound above): sending
  // 'abandoned' is what tells the route this board never reached a real
  // submit, per the note that a missing value there defaults to 'submitted'.
  // `opts.keepalive` mirrors connections'/crossword's abandoned completeBoard
  // call -- lets the request survive the navigation firing right after it.
  async function submitBoard(
    cfg: GameConfig, state: LeverState, trigger: 'manual' | 'timeout' = 'manual',
    opts?: { terminalReason?: 'abandoned'; keepalive?: boolean },
  ) {
    if (!board || commitGuardRef.current) return
    commitGuardRef.current = true
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
    setSubmitting(true)
    try {
      // An explicit exit finalises the last server-acknowledged snapshot. It
      // cannot manufacture a terminal placement payload while the document is
      // unloading. An ordinary submit waits for the queue, so its result and
      // the expiry worker grade the same version.
      if (opts?.terminalReason !== 'abandoned' && !await awaitPlacementAcknowledgements()) {
        setTimerResetKey((k) => k + 1)
        return
      }
      const res = await fetch('/api/match/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // FIX (review): keepalive on EVERY submit, not only the abandon path.
        // Without it, a normal Submit sets commitGuardRef synchronously and
        // then awaits a non-keepalive fetch; a tab close in that window can
        // abort the in-flight request AND makes the pagehide fallback re-enter
        // this function and no-op on the guard, so neither request lands. With
        // the primary request durable, that fallback correctly no-opping is
        // harmless because the real submit gets there. Small JSON body, well
        // under the 64KB keepalive cap.
        keepalive: true,
        // FIX 1: board_token is the server-signed claim from THIS board's
        // fetch -- submit rejects anything that doesn't match it.
        body: JSON.stringify({
          action: opts?.terminalReason === 'abandoned' ? 'abandon' : 'submit',
          board_token: board.boardToken,
          progress_version: progressVersionRef.current + 1,
        }),
      })
      // Fire-and-forget: exitMidRound is navigating away regardless of what
      // this responds with, so there's nothing to read the result into.
      if (opts?.terminalReason === 'abandoned') return
      const data = await res.json()
      if (!res.ok || !data?.ok) {
        console.error('match: /api/match/submit failed', data)
        if (trigger === 'timeout') {
          // FIX 1: the clock was already at zero when this submit fired --
          // re-arming (FIX 9, below) would let the countdown effect's
          // `prev <= 1` branch call this exact same failing submit again on
          // the very next tick, forever (1 Hz POST loop, board frozen at 0s,
          // nothing shown to the student). Terminal state instead: stop,
          // explain, offer retry/exit.
          setPhase('timedOut')
        } else {
          // FIX 9: clock is still running (or isn't in play) -- re-arm so the
          // countdown effect gets a fresh interval instead of freezing.
          setTimerResetKey((k) => k + 1)
        }
        return
      }
      const result = data as ScoredBoard
      if (result.roundStopped === true && board.attemptSessionId === sessionId) {
        noteServerOwnedRoundTerminal(board.clientRound)
      }
      // A timed-out board can contain correct placements for the research
      // record, but cannot advance adaptivity or count as a board success.
      const succeeded = !result.timedOut && boardSucceeded(result.correctCount, result.total)
      roundNetRef.current += result.net
      completedBoardCountRef.current += 1
      setScored(result)
      setRoundTotals((t) => ({
        net: t.net + result.net,
        potential: t.potential + result.potential,
        accrual: t.accrual + result.accrual,
        bonus: t.bonus + result.bonus,
        floor: t.floor + result.floor,
        correctPairs: t.correctPairs + result.correctCount,
        totalPairs: t.totalPairs + result.total,
        boardsPlayed: t.boardsPlayed + 1,
        boardsSucceeded: t.boardsSucceeded + (succeeded ? 1 : 0),
        peakDifficulty: Math.max(t.peakDifficulty, state.difficulty),
        bestTimeMs: succeeded && cfg.lever === 'time'
          ? (t.bestTimeMs == null ? Date.now() - boardStartRef.current : Math.min(t.bestTimeMs, Date.now() - boardStartRef.current))
          : t.bestTimeMs,
      }))
      // The lever fires BETWEEN boards, not between pairs -- one call here,
      // never inside the per-pair reveal below.
      setLeverState((prev) => advanceLeverState(cfg, prev, succeeded))
      setRevealIndex(0)
      setCombo(0)
      setPhase('revealing')
    } catch (err) {
      // Same fire-and-forget short-circuit as the non-throwing path above --
      // no student-facing error for a request made while already leaving.
      if (opts?.terminalReason === 'abandoned') return
      console.error('match: /api/match/submit request failed', err)
      // FIX 1 / FIX 9: same trigger-based split as the non-ok branch above.
      if (trigger === 'timeout') setPhase('timedOut')
      else setTimerResetKey((k) => k + 1)
    } finally {
      commitGuardRef.current = false
      setSubmitting(false)
    }
  }

  function handleSubmit() {
    if (!config || phase !== 'playing' || submitting) return
    void submitBoard(config, leverState)
  }

  // FIX 1: explicit retry from the terminal timed-out-submit screen. Reuses
  // the same board/placements/board_token still held in state -- no new board
  // fetch, per the note that another agent is making board_token single-live
  // (issuing a new board invalidates the old one), so this must not try to
  // hold or request a second one. `submitting` (bound to the button's
  // `disabled`) already stops a double-click; a retry that fails again is
  // trigger:'manual', so it re-sets `timerResetKey` (a no-op while phase is
  // 'timedOut', not 'playing') and simply leaves this screen showing.
  function retryTimedOutSubmit() {
    if (!config) return
    void submitBoard(config, leverState)
  }

  // FIX 3: "latest ref" pattern -- kept pointed at the newest `submitBoard`
  // closure after EVERY render (no dependency array), so the countdown
  // interval below (which cannot re-run on every render the way a normal
  // effect can) always calls into the current `placements`. Before this fix
  // the interval below closed over whatever `submitBoard` existed when the
  // effect LAST ran (deps [phase, config, leverState]), which for a
  // time-lever board is the render right after fetchBoard -- i.e. `placements`
  // still all-null. A student who filled all six slots and then ran out of
  // clock had an empty board force-submitted: scored 0/6, charged the floor
  // penalty, and six question_answered rows written wrong.
  const submitBoardRef = useRef(submitBoard)
  useEffect(() => {
    submitBoardRef.current = submitBoard
  })

  // Timer (time-pressure lever only) -- a whole-board countdown, not
  // per-pair. Timeout force-submits whatever is currently placed (read via
  // submitBoardRef, always current -- see FIX 3 above).
  // `timerResetKey` (FIX 9) forces this effect to re-run and re-arm a fresh
  // interval after a failed submit -- without it, `phase` stays 'playing',
  // no other dep changes, and the clock is frozen for the rest of the board.
  useEffect(() => {
    if (phase !== 'playing' || !config || !board?.timeLimited) return
    const iv = setInterval(() => {
      if (commitGuardRef.current) return
      setTimeLeft((prev) => {
        // FIX 1: explicitly tagged 'timeout' -- this is the ONLY call site that
        // means "the clock hit zero", so it's the only one submitBoard is
        // allowed to treat a failure from as terminal (see the trigger comment
        // on submitBoard above).
        if (prev <= 1) { void submitBoardRef.current(config, leverState, 'timeout'); return 0 }
        return prev - 1
      })
    }, 1000)
    timerRef.current = iv
    return () => { clearInterval(iv); if (timerRef.current === iv) timerRef.current = null }
  }, [phase, config, leverState, timerResetKey, board?.timeLimited])

  // Reveal pairs one at a time with a running combo counter before showing
  // the board total -- the thrill is deliberately in the reveal.
  useEffect(() => {
    if (phase !== 'revealing' || !scored) return
    if (revealIndex >= scored.pairs.length) {
      const t = setTimeout(() => setPhase('boardResult'), 400)
      return () => clearTimeout(t)
    }
    const t = setTimeout(() => {
      const pair = scored.pairs[revealIndex]
      setCombo((c) => (pair.correct ? c + 1 : 0))
      setRevealIndex((i) => i + 1)
    }, 650)
    return () => clearTimeout(t)
  }, [phase, scored, revealIndex])

  function nextBoard() {
    if (!config) return
    const isFinalBoard = roundTotals.boardsPlayed >= BOARDS_PER_ROUND || (board?.boardOrdinal ?? 0) >= BOARDS_PER_ROUND
    if (isFinalBoard) {
      finishRound()
      return
    }
    if (roundSummaryIncomplete) {
      emit({
        event_type: 'round_stop',
        game_type: MATCH_GAME_ID,
        mode: config.mode,
        lever: config.lever,
        round: roundNo,
        session_id: board?.attemptSessionId,
      })
      if (board && board.attemptSessionId === sessionId) {
        noteServerOwnedRoundTerminal(roundNo)
      }
      router.push('/')
      return
    }
    void fetchBoard(config, leverState, roundNo, (board?.boardOrdinal ?? roundTotals.boardsPlayed) + 1)
  }

  // ---- Placement (click-to-select, click-to-place; swaps, never duplicates) --

  function clickBankTile(tile: BankTile) {
    if (phase !== 'playing') return
    if (selected?.source === 'bank' && selected.id === tile.id) { setSelected(null); return }
    setSelected({ source: 'bank', id: tile.id, term: tile.term })
  }

  function clickSlot(itemId: string) {
    if (phase !== 'playing') return
    if (!selected) {
      const current = placements[itemId]
      if (current) setSelected({ source: 'slot', itemId, term: current })
      return
    }
    if (selected.source === 'slot' && selected.itemId === itemId) { setSelected(null); return }
    const incoming = selected.term
    const displaced = placements[itemId] ?? null
    const nextPlacements = { ...placements, [itemId]: incoming }
    if (selected.source === 'slot') nextPlacements[selected.itemId] = displaced
    setPlacements(nextPlacements)
    acknowledgePlacements(nextPlacements)
    if (selected.source === 'bank') {
      // FIX 10: remove the exact tile that was placed, by id -- filtering by
      // `.term !== incoming` would remove EVERY tile sharing that text, which
      // is a real (not just cosmetic) bug once two content_items rows share a
      // term string. The freed id is reused for the displaced tile coming
      // back, if any, so bank ids stay unique without minting a new one.
      const bankId = selected.id
      setBank((b) => {
        const next = b.filter((t) => t.id !== bankId)
        return displaced != null ? [...next, { id: bankId, term: displaced }] : next
      })
    }
    setSelected(null)
  }

  if (phase === 'setup') {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <button onClick={() => router.push('/')} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors mb-8">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Back</span>
          </button>

          <div className="mb-10 text-center">
            <div className="flex justify-center mb-4">
              <div className="rounded-2xl bg-gradient-to-br from-violet-600 to-fuchsia-600 p-4 shadow-lg shadow-violet-500/20">
                <Link2 className="w-8 h-8 text-white" />
              </div>
            </div>
            <h1 className="text-4xl font-black text-white mb-2">Match the Following</h1>
            <p className="text-slate-400">Pair each clue with its term. Pick your pace, then start.</p>
          </div>

          {boardError && (
            <div className="mb-8 rounded-xl bg-red-600/20 border border-red-500/40 p-4 text-center text-red-200 text-sm font-semibold">
              {boardError}
            </div>
          )}

          {/* FIX 6: mode was hardcoded to 'normal' -- the quiz lets a student
              pick rapid vs normal via which dashboard tile they click; match
              has one tile, so it picks here instead. */}
          <div className="mb-10">
            <h2 className="text-white font-black text-xl mb-4">Pace</h2>
            <div className="grid grid-cols-2 gap-4">
              <button
                onClick={() => setModeChoice('normal')}
                className={`relative rounded-2xl p-1 transition-all duration-300 ${modeChoice === 'normal' ? 'ring-2 ring-sky-400 shadow-lg shadow-sky-500/20' : 'border border-slate-700/50'}`}
              >
                <div className={`rounded-xl px-6 py-5 transition-all duration-300 ${modeChoice === 'normal' ? 'bg-gradient-to-br from-sky-600/20 to-sky-700/10' : 'bg-slate-800/50 hover:bg-slate-800/70'}`}>
                  <Sparkles className={`w-8 h-8 mb-3 ${modeChoice === 'normal' ? 'text-sky-400' : 'text-slate-500'}`} />
                  <h3 className={`font-black text-sm ${modeChoice === 'normal' ? 'text-sky-300' : 'text-slate-300'}`}>Normal</h3>
                  <p className={`text-xs mt-2 ${modeChoice === 'normal' ? 'text-sky-200/70' : 'text-slate-500'}`}>The standard pace</p>
                </div>
              </button>
              <button
                onClick={() => setModeChoice('rapid')}
                className={`relative rounded-2xl p-1 transition-all duration-300 ${modeChoice === 'rapid' ? 'ring-2 ring-fuchsia-400 shadow-lg shadow-fuchsia-500/20' : 'border border-slate-700/50'}`}
              >
                <div className={`rounded-xl px-6 py-5 transition-all duration-300 ${modeChoice === 'rapid' ? 'bg-gradient-to-br from-fuchsia-600/20 to-fuchsia-700/10' : 'bg-slate-800/50 hover:bg-slate-800/70'}`}>
                  <Zap className={`w-8 h-8 mb-3 ${modeChoice === 'rapid' ? 'text-fuchsia-400' : 'text-slate-500'}`} />
                  <h3 className={`font-black text-sm ${modeChoice === 'rapid' ? 'text-fuchsia-300' : 'text-slate-300'}`}>Rapid</h3>
                  <p className={`text-xs mt-2 ${modeChoice === 'rapid' ? 'text-fuchsia-200/70' : 'text-slate-500'}`}>Logged as the rapid arm</p>
                </div>
              </button>
            </div>
          </div>

          <div className="mb-10 rounded-2xl bg-slate-800/50 border border-slate-700/50 p-6">
            <h2 className="text-white font-black text-lg mb-4">How Points Work</h2>
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-emerald-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-emerald-400 rounded-full" /></div>
                <p className="text-slate-300 text-sm font-semibold">Each correct pair: <span className="text-emerald-300">+{MATCH_POINTS.perPair}</span></p>
              </div>
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-sky-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-sky-400 rounded-full" /></div>
                <p className="text-slate-300 text-sm font-semibold">Clean board bonus: <span className="text-sky-300">+{MATCH_POINTS.perfectBonus}</span></p>
              </div>
              <div className="flex items-center gap-3">
                <div className="rounded-full bg-red-500/20 p-2 flex-shrink-0"><div className="w-2 h-2 bg-red-400 rounded-full" /></div>
                <p className="text-slate-300 text-sm font-semibold">{MATCH_POINTS.floorAtOrBelow} correct or fewer: <span className="text-red-300">{MATCH_POINTS.floorPenalty}</span></p>
              </div>
            </div>
          </div>

          {/* P3 fix (1 Sep 2026): a hard arm-resolution failure used to render
              "Loading…" forever, which is a lie -- the fetch already gave up.
              Same red-box + Retry affordance as this file's boardResult
              completeError block below. */}
          {armFailed && (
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
            onClick={startRound}
            disabled={!armResolved}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-violet-500 to-fuchsia-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 disabled:opacity-60"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-violet-400 to-fuchsia-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
            <div className="relative bg-gradient-to-r from-violet-500 to-fuchsia-600 rounded-xl px-8 py-4">
              <p className="font-black text-white text-center text-lg">{armFailed ? 'Unavailable' : armResolved ? 'Start Round' : 'Loading…'}</p>
            </div>
          </button>
        </div>
      </main>
    )
  }

  if (phase === 'loading' || !config || !board) {
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 grid place-items-center">
        <p className="text-slate-500">Preparing board…</p>
      </main>
    )
  }

  if (phase === 'roundResult') {
    const netDisplay = roundTotals.net
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
        <div className="mx-auto max-w-2xl">
          <div className="flex justify-center mb-8">
            <div className="relative">
              <div className="absolute inset-0 bg-fuchsia-500/30 blur-2xl rounded-full w-32 h-32 mx-auto animate-pulse" />
              <Trophy className="w-20 h-20 text-fuchsia-400 relative z-10" />
            </div>
          </div>
          <div className="text-center mb-8">
            <h1 className="text-4xl font-black text-white mb-2">Round Complete!</h1>
            <p className="text-slate-400 text-lg">{roundTotals.boardsSucceeded}/{roundTotals.boardsPlayed} boards won</p>
          </div>

          <div className="relative rounded-2xl bg-gradient-to-br from-fuchsia-500/20 via-violet-600/10 to-violet-700/5 border border-fuchsia-500/40 p-8 shadow-xl mb-8">
            <div className="relative text-center">
              <p className="text-fuchsia-300/80 text-sm font-semibold uppercase tracking-wider mb-3">Net Points This Round</p>
              <p className={`text-7xl font-black mb-2 ${netDisplay < 0 ? 'text-red-300' : 'text-fuchsia-300'}`}>{netDisplay}</p>
              <p className="text-fuchsia-400/60 text-sm">{roundTotals.correctPairs}/{roundTotals.totalPairs} pairs correct</p>
            </div>
          </div>

          <div className="mb-8">
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400 mb-3">Score Breakdown</h2>
            <div className="space-y-2">
              <div className="rounded-lg bg-slate-800/50 border border-slate-700/50 p-4 flex items-center justify-between">
                <span className="text-slate-300 font-medium">Accrual <span className="text-slate-500 text-xs">({roundTotals.correctPairs} pairs × +{MATCH_POINTS.perPair})</span></span>
                <span className="text-emerald-300 font-black text-xl">+{roundTotals.accrual}</span>
              </div>
              <div className="rounded-lg bg-slate-800/50 border border-slate-700/50 p-4 flex items-center justify-between">
                <span className="text-slate-300 font-medium">Clean-board bonus</span>
                <span className="text-sky-300 font-black text-xl">+{roundTotals.bonus}</span>
              </div>
              <div className="rounded-lg bg-slate-800/50 border border-slate-700/50 p-4 flex items-center justify-between">
                <span className="text-slate-300 font-medium">Floor penalty</span>
                <span className="text-red-300 font-black text-xl">{roundTotals.floor}</span>
              </div>
              <div className="rounded-lg bg-slate-800/70 border border-fuchsia-500/30 p-4 flex items-center justify-between">
                <span className="text-white font-black">Net this round</span>
                <span className={`font-black text-xl ${netDisplay < 0 ? 'text-red-300' : 'text-fuchsia-300'}`}>{netDisplay}</span>
              </div>
            </div>
          </div>

          <button
            onClick={keepGoing}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 mb-4"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-emerald-400 to-teal-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
            <div className="relative bg-gradient-to-r from-emerald-500/95 to-teal-600/95 rounded-xl px-6 py-4">
              <div className="flex items-center justify-center gap-2">
                <Zap className="w-5 h-5 text-white" />
                <span className="font-black text-white text-lg">Keep Going → Next Round</span>
                <ArrowRight className="w-5 h-5 text-white group-hover:translate-x-1 transition-transform" />
              </div>
            </div>
          </button>
          <button
            onClick={stopRound}
            className="w-full px-6 py-3 rounded-xl bg-slate-800/50 border border-slate-700/50 text-slate-300 font-semibold hover:bg-slate-700/50 transition-colors"
          >
            Back to Dashboard
          </button>
        </div>
      </main>
    )
  }

  // FIX 1: terminal state for a submit that failed because the clock hit
  // zero -- see the trigger comment on submitBoard. Aurora-glass amber/red
  // treatment (not a bare error box) so it matches the rest of the page;
  // offers the two explicit ways out the spec called for: retry the same
  // submission, or exit (which counts this round as stopped, same as Exit
  // mid-round elsewhere on this page).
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
              The clock hit zero, but the board couldn&apos;t be recorded (a connection hiccup, most likely).
              Your placements are still here -- retry the submission, or exit and this round ends here.
            </p>
          </div>
          <div className="mb-8 rounded-2xl bg-red-600/10 border border-red-500/30 p-6">
            <p className="text-red-200/80 text-sm text-center">Nothing else on the board has changed. Retrying sends the exact same submission again.</p>
          </div>
          <button
            onClick={retryTimedOutSubmit}
            disabled={submitting}
            className="w-full group relative overflow-hidden rounded-2xl bg-gradient-to-r from-orange-500 to-red-600 p-1 shadow-xl hover:shadow-2xl transition-all duration-300 disabled:opacity-60 mb-4"
          >
            <div className="absolute inset-0 bg-gradient-to-r from-orange-400 to-red-500 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
            <div className="relative bg-gradient-to-r from-orange-500/95 to-red-600/95 rounded-xl px-6 py-4">
              <p className="font-black text-white text-center text-lg">{submitting ? 'Retrying…' : 'Retry Submit'}</p>
            </div>
          </button>
          <button
            onClick={exitMidRound}
            className="w-full px-6 py-3 rounded-xl bg-slate-800/50 border border-slate-700/50 text-slate-300 font-semibold hover:bg-slate-700/50 transition-colors"
          >
            Exit to Dashboard
          </button>
        </div>
      </main>
    )
  }

  const boardsLabel = `Board ${Math.min(roundTotals.boardsPlayed + 1, BOARDS_PER_ROUND)} of ${BOARDS_PER_ROUND}`

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-2xl">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <button onClick={exitMidRound} className="flex items-center gap-2 text-slate-400 hover:text-slate-200 transition-colors">
            <ChevronLeft className="w-5 h-5" />
            <span className="text-sm font-semibold">Exit</span>
          </button>
          <div className="flex items-center gap-4">
            <div className="text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold">Round Net</p>
              <p className={`text-2xl font-black ${roundTotals.net < 0 ? 'text-red-300' : 'text-fuchsia-300'}`}>{roundTotals.net}</p>
            </div>
            {isTime ? (
              <div className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-all ${timeLeft <= 10 && phase === 'playing' ? 'bg-red-500/20 border border-red-500/40' : 'bg-slate-800/50 border border-slate-700/50'}`}>
                <Clock className={`w-4 h-4 ${timeLeft <= 10 && phase === 'playing' ? 'text-red-400 animate-pulse' : 'text-slate-400'}`} />
                <p className={`font-black text-sm ${timeLeft <= 10 && phase === 'playing' ? 'text-red-300' : 'text-slate-200'}`}>{timeLeft}s</p>
              </div>
            ) : difficultyHonored ? (
              <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30">
                <Brain className="w-4 h-4 text-emerald-400" />
                <p className="font-black text-sm text-emerald-300">Level {leverState.difficulty}</p>
              </div>
            ) : null}
          </div>
        </div>

        <p className="text-slate-400 text-xs uppercase font-semibold mb-6">{boardsLabel}</p>

        {board?.isPracticeMode && (
          <div className="mb-6 rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-center">
            <p className="text-amber-200 text-xs font-semibold">
              Practice Mode: You have already mastered all pairs on this board (+0 leaderboard pts)
            </p>
          </div>
        )}

        {(phase === 'playing' || phase === 'revealing' || phase === 'boardResult') && (
          <div className="mb-8 space-y-3">
            {board.clues.map((c, i) => {
              const placedTerm = placements[c.itemId]
              const isSelectedSlot = selected?.source === 'slot' && selected.itemId === c.itemId
              const revealed = phase !== 'playing' && (phase === 'boardResult' || i < revealIndex)
              const pairResult = scored?.pairs.find((p) => p.itemId === c.itemId) ?? null

              let slotCls = 'bg-slate-800/50 border-slate-700/50'
              if (isSelectedSlot) slotCls = 'bg-violet-600/20 border-violet-400/60 ring-2 ring-violet-400/40'
              else if (revealed && pairResult) {
                slotCls = pairResult.correct ? 'bg-emerald-600/20 border-emerald-500/40' : 'bg-red-600/20 border-red-500/40'
              }

              return (
                <div key={c.itemId} className={`rounded-xl border p-4 transition-all duration-300 ${slotCls}`}>
                  <p className="text-slate-300 text-sm mb-3">{c.clue}</p>
                  <button
                    onClick={() => clickSlot(c.itemId)}
                    disabled={phase !== 'playing'}
                    className={`w-full rounded-lg border border-dashed p-3 text-left font-semibold transition-colors ${
                      placedTerm ? 'border-transparent bg-slate-900/50 text-white' : 'border-slate-600/60 text-slate-500'
                    } ${phase === 'playing' ? 'cursor-pointer hover:border-violet-400/60' : 'cursor-default'}`}
                  >
                    {placedTerm ?? 'Tap a term below…'}
                  </button>
                  {revealed && pairResult && (
                    <div className="flex items-center justify-between mt-2">
                      <span className="text-xs text-slate-400">
                        Correct: {pairResult.term}
                        {pairResult.previouslyMatched && (
                          <span className="ml-2 text-amber-300 font-semibold">(Mastered: +0)</span>
                        )}
                      </span>
                      {pairResult.correct
                        ? <Check className="w-5 h-5 text-emerald-400" />
                        : <X className="w-5 h-5 text-red-400" />}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {phase === 'playing' && (
          <>
            <div className="mb-8">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-3">Terms</p>
              <div className="flex flex-wrap gap-3">
                {bank.map((tile) => {
                  const isSelected = selected?.source === 'bank' && selected.id === tile.id
                  return (
                    <button
                      key={tile.id}
                      onClick={() => clickBankTile(tile)}
                      className={`rounded-xl border px-4 py-3 font-semibold text-sm transition-all duration-200 ${
                        isSelected
                          ? 'bg-violet-600/30 border-violet-400/70 text-violet-100 ring-2 ring-violet-400/40 scale-105'
                          : 'bg-slate-800/50 border-slate-700/50 text-slate-200 hover:border-violet-400/40'
                      }`}
                    >
                      {tile.term}
                    </button>
                  )
                })}
              </div>
            </div>

            <button
              onClick={handleSubmit}
              disabled={submitting}
              className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-violet-600 to-fuchsia-600 p-1 shadow-lg hover:shadow-2xl transition-all duration-300 disabled:opacity-60"
            >
              <div className="relative bg-gradient-to-r from-violet-600 to-fuchsia-600 rounded-lg px-6 py-3">
                <p className="font-black text-white text-center">{submitting ? 'Scoring…' : 'Submit Board'}</p>
              </div>
            </button>
            {placementSyncError && (
              <p className="mt-3 text-center text-sm font-semibold text-amber-300" role="status">
                {placementSyncError}
              </p>
            )}
          </>
        )}

        {phase === 'revealing' && combo > 1 && (
          <div className="flex items-center justify-center gap-2 mb-4">
            <Flame className="w-5 h-5 text-orange-400 animate-pulse" />
            <p className="font-black text-orange-300">Combo ×{combo}</p>
          </div>
        )}

        {phase === 'boardResult' && scored && (
          <div className="space-y-4">
            <div className="rounded-xl bg-slate-800/50 border border-slate-700/50 p-6">
              <div className="flex items-center gap-2 mb-4">
                <Sparkles className="w-5 h-5 text-fuchsia-400" />
                <p className="font-black text-white">Board Total</p>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-400">Accrual ({scored.correctCount}/{scored.total} × +{MATCH_POINTS.perPair})</span>
                  <span className="text-emerald-300 font-bold">
                    +{scored.accrual}
                    {scored.pairs.some((p) => p.previouslyMatched) && (
                      <span className="ml-1 text-xs text-amber-300">(Replay: +0)</span>
                    )}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-400">Clean-board bonus</span>
                  <span className="text-sky-300 font-bold">
                    +{scored.bonus}
                    {scored.perfect && scored.bonus === 0 && (
                      <span className="ml-1 text-xs text-amber-300">(Replay: +0)</span>
                    )}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-400">Floor penalty</span>
                  <span className="text-red-300 font-bold">{scored.floor}</span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-700/50 pt-2 mt-2">
                  <span className="text-white font-black">Net</span>
                  <span className={`font-black text-xl ${scored.net < 0 ? 'text-red-300' : 'text-fuchsia-300'}`}>{scored.net}</span>
                </div>
              </div>
            </div>
            <button
              onClick={nextBoard}
              className="w-full group relative overflow-hidden rounded-xl bg-gradient-to-r from-blue-600 to-cyan-600 p-1 shadow-lg hover:shadow-2xl transition-all duration-300"
            >
              <div className="relative bg-gradient-to-r from-blue-600 to-cyan-600 rounded-lg px-6 py-3">
                <p className="font-black text-white text-center">
                  {roundTotals.boardsPlayed >= BOARDS_PER_ROUND || (board?.boardOrdinal ?? 0) >= BOARDS_PER_ROUND ? 'See Round Results' : 'Next Board'}
                </p>
              </div>
            </button>
          </div>
        )}
      </div>
    </main>
  )
}
