// Pure game logic for the prof's mechanic (27 Jul spec):
// - FIXED points per correct answer + NEGATIVE marking on wrong.
// - Two point views: "net" (with penalties) and "potential" (no-penalty, correct-only).
// - Student chooses ONE challenge lever: adaptive difficulty OR time pressure.
//   * adaptive: difficulty ramps (correct -> harder, wrong -> easier); time is not the pressure.
//   * time:     difficulty fixed; time-per-question ramps down as the streak grows.
//   * none:     added 7 Aug 2026 for games with no lever at all (Connections,
//               registry LeverSupport 'none') -- neither difficulty nor time
//               ever varies. Exists so a lever-less game can still use the
//               shared GameConfig/RoundSummary/session machinery below
//               instead of keeping its own parallel round-tracking state; see
//               resolveLever/advanceLeverState for how it stays inert.
// Kept pure + framework-free so it's testable and reusable.

export type Mode = 'rapid' | 'normal' | 'none'
export type Lever = 'adaptive' | 'time' | 'none'

/** The four values that may legally be written to `events.lever`
 *  (DECISIONS.md "`events.lever` is a three-value vocabulary, not two",
 *  1 Sep 2026) -- NOT the same set as `Lever` above, and deliberately not
 *  merged into it. `Lever` is the GAMEPLAY concept resolveLever()/
 *  advanceLeverState() operate on; AGENTS.md requires every game consume
 *  resolveLever() and never branch on config.lever itself, and widening
 *  Lever to include 'unresolved' would make that a value game code could
 *  legally receive and act on. It isn't one: 'unresolved' never describes a
 *  student's condition, only the event-log write boundary's own uncertainty
 *  about it at the moment one row is written.
 *
 *  - `'none'` means the student genuinely has no arm -- no enrollment, or
 *    the legacy `'none'` value. Cleanly excludable from analysis.
 *  - `'unresolved'` means the arm lookup itself failed and the write path
 *    could not find out. Also excluded at analysis, but for a different
 *    reason, and must never be collapsed into `'none'` -- doing so would
 *    make a transient DB error indistinguishable from a genuinely-unassigned
 *    student and silently count a lookup failure as the control group.
 *
 *  Declared as a runtime `as const` array (not a hand-written union type with
 *  a separately-maintained runtime allowlist elsewhere) so `EventLever` below
 *  is DERIVED from it -- same pattern as `CLIENT_EMITTABLE_EVENT_TYPES` /
 *  `EventType` in lib/log/logEvent.ts. app/api/events/route.ts imports this
 *  same array as the runtime validator for `events.lever` on client-emitted
 *  rows, so the compile-time type and the runtime backstop cannot drift
 *  apart the way two independently-maintained lists could.
 *
 *  The DB CHECK `events_lever_check` (db/041_add_lever_check.sql) is a THIRD
 *  copy of this same four-value list that cannot be derived from this array
 *  (it lives in SQL, not TypeScript) -- if this list ever changes, that
 *  migration's constraint must be updated by hand to match.
 *
 *  Use this array/type ONLY to annotate/validate the value handed to the
 *  `events` insert at the four server write sites (`app/api/answer/route.ts`,
 *  `app/api/match/submit/route.ts`, `app/api/word/answer/route.ts`,
 *  `app/api/crossword/submit/route.ts`) and at the client-emitted ingest
 *  route (`app/api/events/route.ts`). Never use it for gameplay branching --
 *  that stays on `Lever`. */
export const EVENT_LEVERS = ['adaptive', 'time', 'none', 'unresolved'] as const

export type EventLever = (typeof EVENT_LEVERS)[number]

export interface GameConfig {
  mode: Mode
  lever: Lever
  fixedDifficulty: number // used when lever === 'time'
  // FIX 5 (A5 adversarial review): which game set this config -- 'quiz',
  // 'choose-word', 'match', or 'connections' (each game's own GAME_ID
  // constant). game-context.tsx persists config to sessionStorage across the
  // WHOLE app, not per-game, so without this a browser-back from Connections
  // (lever: 'none') straight into the quiz would hand the quiz a
  // lever-less config it never chose and never validated -- new, since
  // 'none' became a legal Mode/Lever value. configBelongsTo() below is the
  // one chokepoint that checks this before a config is handed back to any
  // caller; a game must never read the raw persisted config directly.
  ownerGameId: string
  // Time-lever dose multiplier (Wave 2): 'time-tight' students carry TIGHT_TIME_DOSE
  // (or omit this field), 'time-generous' students carry GENEROUS_TIME_DOSE -- see
  // that constant's comment. Optional and defaults to TIGHT_TIME_DOSE wherever
  // absent, so every config literal written before dosing existed (every test
  // fixture, every non-quiz game's own lever picker, CROSSWORD_LEVER_CONFIG)
  // keeps its exact prior behaviour without being updated. Read only inside
  // resolveLever's 'time' branch -- a game never reads this field itself, same
  // rule as `lever` (see resolveLever's own comment).
  timeDose?: number
}

/** The quiz's own ownerGameId. NOT the same as quizGameId(mode) (which
 *  returns 'quiz-rapid'/'quiz-normal' for event logging) -- the config-
 *  ownership check only needs to know "this config was set by the quiz's own
 *  setup screen", not which mode was chosen, so one constant covers both
 *  modes. Shared between app/game-setup/page.tsx (writer) and
 *  app/quiz/page.tsx (reader) so the tag can never drift by typo between
 *  the two files. */
export const QUIZ_OWNER_ID = 'quiz'

/** FIX 5's one chokepoint: a persisted config is only ever handed back to the
 *  game that actually set it. Pulled out as a pure function (mirrors
 *  isTokenCurrent's extraction in lib/auth/board-token.ts) so it is unit-
 *  testable without rendering GameProvider. game-context.tsx's `getConfig`
 *  is a thin wrapper around this -- see that file for why raw `config` is
 *  not exposed on the context at all. */
export function configBelongsTo(config: GameConfig | null, ownerGameId: string): GameConfig | null {
  return config && config.ownerGameId === ownerGameId ? config : null
}

export const POINTS_CORRECT = 20
export const PENALTY_WRONG = 10

export const DIFFICULTY_MIN = 1
export const DIFFICULTY_MAX = 5
export const START_DIFFICULTY = 2 // adaptive mode starts here
export const FIXED_DIFFICULTY = 3 // default difficulty for time mode

export const TIME_BASE = 20 // seconds, constant per question in time mode (20s constant timer)
export const TIME_MIN = 20
export const TIME_STEP = 0 // constant timer per question for MCQ (no streak decay)

// Board-grained timing (FIX 4, A1 rework): six clue/term placements cannot be
// timed like one MCQ -- TIME_BASE (10s) made every match board time out, so
// boardSucceeded was never true, streak never advanced, and the time lever
// was permanently pinned. PLACEHOLDERS pending Prof. Singh's sign-off, per
// docs/PROJECT_MAP.md §1 (90 -> 60 -> 45s), exactly like lib/games/registry.ts
// flags its points as placeholders.
export const BOARD_TIME_BASE = 90 // seconds, first board in time mode
export const BOARD_TIME_MIN = 45
export const BOARD_TIME_STEP = 15 // seconds shaved per consecutive correct board

// Grid-grained timing (crossword's time lever, 8 Aug 2026 -- package A6's
// server + pure-logic slice). A crossword grid is one long, non-linear task,
// not a sequence of short repeatable boards like match's -- BOARD_TIME_BASE
// (90s, sized for a 6-pair board) would time out the live 22-entry board
// almost immediately. GRID_TIME_BASE scales BOARD_TIME_BASE's own implied
// rate (90s / 6 pairs = 15s/unit) up to crossword's live board size
// (22 entries x ~15-16s -> ~5.5min), rounded to a clean 6 minutes.
// GRID_TIME_MIN/GRID_TIME_STEP mirror BOARD_TIME_MIN/STEP's PROPORTIONS
// (floor at half of base; step at ~1/12 of base per consecutive success)
// rather than reusing their absolute seconds, which were sized for a board
// an order of magnitude smaller. PLACEHOLDERS pending Prof. Singh's sign-off,
// same status as every other constant in this file -- and, unlike the other
// TIME_*/BOARD_TIME_* constants, this one is sized against exactly ONE live
// board (22 entries); a second board of very different size would need this
// revisited, not silently reused.
export const GRID_TIME_BASE = 360 // seconds, first grid in time mode (~6 min for a 22-entry board)
export const GRID_TIME_MIN = 180 // seconds, floor after repeated fast, successful grids
export const GRID_TIME_STEP = 30 // seconds shaved per consecutive successful grid

// Time-lever DOSE (Wave 2, experimental-arm follow-on, 14 Aug 2026): the
// between-arm contrast for students on the time lever. 'time-tight'
// (lib/game/experimental-arm.ts) is today's unscaled curve; 'time-generous'
// is a clean 2x DILATION of it -- the same curve stretched, not a different
// one. 2x is a deliberately chosen research parameter, not a magic number:
// large enough that the two arms are visibly, self-report-ably different in
// how much time pressure a student experiences, without being so large the
// generous arm reads as effectively untimed. Applied as a multiplier inside
// timeForStreak (the one chokepoint every 'time'-lever timeLimit passes
// through) rather than as a second table of BASE/MIN/STEP constants, so
// there is exactly one curve and no risk of the two arms drifting apart by
// editing one table and forgetting the other.
export const TIGHT_TIME_DOSE = 1 // 'time-tight' arm; also the default for every caller that predates dosing
export const GENEROUS_TIME_DOSE = 2 // 'time-generous' arm -- see comment above

export function roundLength(mode: Mode): number {
  return mode === 'rapid' ? 10 : 20
}

/** The GAME_REGISTRY id (lib/games/registry.ts) that matches a quiz mode. Every
 *  quiz event must log this as `game_type`, not a bare 'quiz' literal — the
 *  per-game stats query (app/api/stats/route.ts) groups by game_type and the
 *  dashboard looks tiles up by registry id, so a mismatched literal means the
 *  tile can never find its own rows. */
export function quizGameId(mode: Mode): string {
  return mode === 'rapid' ? 'quiz-rapid' : 'quiz-normal'
}

/** Points deltas for one answered question. Wrong answers cost `net` but never `potential`. */
export function scoreDelta(correct: boolean): { net: number; potential: number } {
  return correct
    ? { net: POINTS_CORRECT, potential: POINTS_CORRECT }
    : { net: -PENALTY_WRONG, potential: 0 }
}

/** Signed run-length: positive while a correct streak continues, negative while
 *  a wrong streak continues; flips sign (never straddles zero) the instant
 *  correctness changes. Feeds the two-consecutive rule in `nextDifficulty` below
 *  (Change 3) -- reuses the same `streak` field on `LeverState` rather than
 *  adding a parallel counter, so the adaptive branch of `advanceLeverState`
 *  gives it this signed meaning while the time branch keeps its old
 *  reset-on-wrong meaning (see that branch for why). */
function nextStreak(streak: number, correct: boolean): number {
  if (correct) return streak > 0 ? streak + 1 : 1
  return streak < 0 ? streak - 1 : -1
}

/** Adaptive mode: the level moves only once a run of TWO CONSECUTIVE
 *  same-direction answers completes (Change 3) -- `consecutive` is the
 *  unsigned run length after this answer (2, 4, 6... for two-, four-,
 *  six-in-a-row). A single correct answer right after a wrong one (or vice
 *  versa) leaves the level untouched, which is what stops adaptive difficulty
 *  saturating a handful of questions into a round. Capped/floored as before. */
export function nextDifficulty(current: number, correct: boolean, consecutive: number): number {
  if (consecutive % 2 !== 0) return current
  const d = correct ? current + 1 : current - 1
  return Math.max(DIFFICULTY_MIN, Math.min(DIFFICULTY_MAX, d))
}

// Which per-round clock a game is on. Not a second lever -- both branches of
// resolveLever below still decide difficulty vs time; this only picks WHICH
// pair of constants ('item' MCQ timing, 'board' whole-board timing, or 'grid'
// whole-grid timing) the time branch reads. Lives here, not as a parallel
// resolver, so the single-lever chokepoint (see resolveLever) still holds for
// every granularity. 'grid' added 8 Aug 2026 for crossword's time lever --
// see GRID_TIME_BASE's comment for why it needed its own constants rather
// than reusing 'board's.
export type TimingProfile = 'item' | 'board' | 'grid'

/** Time allowed for the NEXT question (profile 'item'), NEXT board (profile
 *  'board'), or NEXT grid (profile 'grid'), given the current correct streak.
 *  Defaults to 'item' so every existing call site (the quiz) is unaffected.
 *
 *  `dose` (Wave 2) scales BASE, MIN, and STEP together -- never just BASE --
 *  so the generous curve is a clean dilation of the tight one: both arms
 *  still hit their floor after the same number of consecutive correct
 *  answers, and only the absolute seconds differ. Scaling BASE alone (or
 *  BASE+MIN without STEP) would confound the dose with how fast the clock
 *  tightens, which is exactly the construct-validity problem the 2x design
 *  was chosen to avoid. Defaults to TIGHT_TIME_DOSE so every call site that
 *  predates dosing is unaffected. */
export function timeForStreak(
  consecutiveCorrect: number,
  profile: TimingProfile = 'item',
  dose: number = TIGHT_TIME_DOSE
): number {
  if (profile === 'board') {
    return Math.max(
      BOARD_TIME_MIN * dose,
      BOARD_TIME_BASE * dose - BOARD_TIME_STEP * dose * consecutiveCorrect
    )
  }
  if (profile === 'grid') {
    return Math.max(
      GRID_TIME_MIN * dose,
      GRID_TIME_BASE * dose - GRID_TIME_STEP * dose * consecutiveCorrect
    )
  }
  return Math.max(TIME_MIN * dose, TIME_BASE * dose - TIME_STEP * dose * consecutiveCorrect)
}

/** The pinned time base for a profile -- what 'adaptive' and 'none' lever
 *  branches of resolveLever hand back for `timeLimit` (their difficulty is
 *  the field that moves; timeLimit just needs SOME stable base per profile).
 *  Pulled out so adding 'grid' didn't mean tripling a ternary in two places. */
function pinnedTimeBase(profile: TimingProfile): number {
  if (profile === 'board') return BOARD_TIME_BASE
  if (profile === 'grid') return GRID_TIME_BASE
  return TIME_BASE
}

// --- Lever resolver ---------------------------------------------------
// The one place that is allowed to know both levers exist. A game calls
// resolveLever() and gets back a (difficulty, timeLimit) pair where exactly
// one field tracks performance and the other is pinned to a constant — so
// consuming code cannot accidentally honour both levers at once, even if
// its author forgets the "one lever per student" rule.

export interface LeverState {
  difficulty: number
  streak: number
}

/** Starting state for a student's chosen lever.
 *  Written as an exhaustive switch (Change 2), not `config.lever === 'adaptive' ? A : B`
 *  -- the `default` branch assigns `config.lever` to a `never`-typed variable, so
 *  adding a third `Lever` member is a COMPILE ERROR here, not a silent fall-through
 *  into the time-mode branch. */
export function initialLeverState(config: GameConfig): LeverState {
  switch (config.lever) {
    case 'adaptive':
      return { difficulty: START_DIFFICULTY, streak: 0 }
    case 'time':
      return { difficulty: config.fixedDifficulty, streak: 0 }
    case 'none':
      // Pinned to fixedDifficulty like 'time', but nothing ever reads this as
      // a ranking input for a lever-less game -- it exists only so LeverState
      // has a value to hold.
      return { difficulty: config.fixedDifficulty, streak: 0 }
    default: {
      const exhaustive: never = config.lever
      throw new Error(`initialLeverState: unhandled lever ${exhaustive}`)
    }
  }
}

/** Difficulty + time limit for the next question (or board, see `profile`),
 *  given the lever and current state. Exhaustive switch, see `initialLeverState`
 *  above for why.
 *
 *  `profile` (Change, FIX 4) extends this same chokepoint to board-grained
 *  games rather than adding a parallel resolver: it only selects which pinned
 *  base / which timeForStreak curve the 'time' logic reads. A game still never
 *  branches on `config.lever` itself -- match passes `profile: 'board'`, the
 *  quiz omits it and gets the unchanged 'item' behaviour. */
export function resolveLever(
  config: GameConfig,
  state: LeverState,
  profile: TimingProfile = 'item'
): { difficulty: number; timeLimit: number } {
  switch (config.lever) {
    case 'adaptive':
      return { difficulty: state.difficulty, timeLimit: pinnedTimeBase(profile) }
    case 'time':
      return {
        difficulty: config.fixedDifficulty,
        timeLimit: timeForStreak(state.streak, profile, config.timeDose ?? TIGHT_TIME_DOSE),
      }
    case 'none':
      // Inert by construction: difficulty pins to fixedDifficulty (never
      // ranked or ramped) and timeLimit pins to the same base every other
      // lever starts from -- neither field moves regardless of `state` or
      // `profile`. tests/lever.test.ts asserts both stay constant across a
      // full mixed sequence of answers.
      return { difficulty: config.fixedDifficulty, timeLimit: pinnedTimeBase(profile) }
    default: {
      const exhaustive: never = config.lever
      throw new Error(`resolveLever: unhandled lever ${exhaustive}`)
    }
  }
}

/** Advance the lever state after one answered question. Exhaustive switch, see
 *  `initialLeverState` above for why.
 *  Adaptive branch: `streak` carries the SIGNED run length from `nextStreak`
 *  (Change 3), consumed by `nextDifficulty`'s two-consecutive rule.
 *  Time branch: `streak` keeps its original meaning -- an unsigned consecutive-
 *  correct count that resets to 0 on any wrong answer -- because `timeForStreak`
 *  needs exactly that, not a signed run length. Same field, different meaning
 *  per lever; the two branches never see each other's state. */
export function advanceLeverState(config: GameConfig, state: LeverState, correct: boolean): LeverState {
  switch (config.lever) {
    case 'adaptive': {
      const streak = nextStreak(state.streak, correct)
      return { difficulty: nextDifficulty(state.difficulty, correct, Math.abs(streak)), streak }
    }
    case 'time':
      return { difficulty: state.difficulty, streak: correct ? state.streak + 1 : 0 }
    case 'none':
      // Nothing to advance -- returns `state` unchanged (not a copy with the
      // same values, literally the same object) so a lever-less game's state
      // is provably untouched by any answer, correct or wrong.
      return state
    default: {
      const exhaustive: never = config.lever
      throw new Error(`advanceLeverState: unhandled lever ${exhaustive}`)
    }
  }
}

/**
 * Replay a bounded history of past board/grid outcomes through
 * initialLeverState/advanceLeverState to reconstruct a SERVER-SIDE
 * LeverState with no persisted client state at all. Added 8 Aug 2026 for
 * crossword's time lever: unlike the quiz/match/word pages, which hold a
 * LeverState in React state for the lifetime of one round (never persisted
 * between rounds or sessions), crossword's submit route has no client-held
 * state to trust at all -- see lib/games/crossword-lever.ts, which folds a
 * student's own recent `board_complete` history through this function.
 *
 * `history` must be given OLDEST-FIRST (the order actually played):
 * advanceLeverState is order-sensitive (adaptive's two-consecutive rule,
 * time's streak-resets-on-wrong rule), so reversing this would silently
 * reconstruct the wrong state.
 */
export function reconstructLeverState(config: GameConfig, history: readonly boolean[]): LeverState {
  let state = initialLeverState(config)
  for (const correct of history) {
    state = advanceLeverState(config, state, correct)
  }
  return state
}

export interface RoundSummary {
  net: number
  potential: number
  correct: number
  wrong: number
  answered: number
  peakDifficulty: number
  bestTimeMs: number | null // fastest correct answer (time mode)
  lever: Lever
  mode: Mode
  round: number // the round number this summary belongs to (1-indexed) — the single
  // source of truth for round_stop logging on the results screen, so it doesn't have
  // to re-derive it from session.roundsPlayed after the fact.
}
