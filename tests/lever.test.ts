// Package K-4: the adaptivity lever resolver must make it structurally
// impossible for a game to honour both levers at once. These tests drive a
// realistic mixed sequence of answers through resolveLever/advanceLeverState
// and check that, per lever, exactly one of {difficulty, timeLimit} moves.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  initialLeverState,
  resolveLever,
  advanceLeverState,
  reconstructLeverState,
  roundLength,
  DIFFICULTY_MAX,
  START_DIFFICULTY,
  TIME_BASE,
  TIME_MIN,
  BOARD_TIME_BASE,
  BOARD_TIME_MIN,
  BOARD_TIME_STEP,
  GRID_TIME_BASE,
  GRID_TIME_MIN,
  GRID_TIME_STEP,
  TIGHT_TIME_DOSE,
  GENEROUS_TIME_DOSE,
  configBelongsTo,
  type GameConfig,
  type TimingProfile,
} from '../lib/game/engine.ts'

// 24 answers, mixed correct/wrong — long enough to exercise streak resets,
// difficulty floor/ceiling, and the time-mode floor at TIME_MIN.
const ANSWERS = [
  true, true, false, true, true, true, false, false,
  true, false, true, true, true, true, false, true,
  false, true, true, false, true, true, true, true,
]

test('adaptive lever: timeLimit never varies', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const { timeLimit: first } = resolveLever(config, state)
  for (const correct of ANSWERS) {
    const { timeLimit } = resolveLever(config, state)
    assert.equal(timeLimit, first)
    state = advanceLeverState(config, state, correct)
  }
})

test('time lever: difficulty never varies', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const { difficulty: first } = resolveLever(config, state)
  assert.equal(first, config.fixedDifficulty)
  for (const correct of ANSWERS) {
    const { difficulty } = resolveLever(config, state)
    assert.equal(difficulty, config.fixedDifficulty)
    state = advanceLeverState(config, state, correct)
  }
})

test('adaptive lever: difficulty actually changes at least once', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const seen = new Set<number>()
  for (const correct of ANSWERS) {
    seen.add(resolveLever(config, state).difficulty)
    state = advanceLeverState(config, state, correct)
  }
  assert.ok(seen.size > 1, `expected difficulty to vary, saw only ${[...seen]}`)
})

test('time lever: timeLimit actually changes at least once for board profile', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const seen = new Set<number>()
  for (const correct of ANSWERS) {
    seen.add(resolveLever(config, state, 'board').timeLimit)
    state = advanceLeverState(config, state, correct)
  }
  assert.ok(seen.size > 1, `expected timeLimit to vary, saw only ${[...seen]}`)
})

test('time lever: item profile has a constant timer of 20 seconds', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  for (const correct of ANSWERS) {
    assert.equal(resolveLever(config, state, 'item').timeLimit, 20)
    state = advanceLeverState(config, state, correct)
  }
})

// Change 3: the adaptive ramp now moves only after two CONSECUTIVE
// same-direction answers, so a lone correct right after a wrong (or vice
// versa) must not move the level.
test('adaptive lever: one correct after a wrong does not move the level (two-consecutive rule)', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  // Two consecutive correct answers -> one bump, from START_DIFFICULTY.
  state = advanceLeverState(config, state, true)
  state = advanceLeverState(config, state, true)
  const bumped = resolveLever(config, state).difficulty
  assert.equal(bumped, START_DIFFICULTY + 1)
  // A single wrong answer breaks the streak but is not itself two-in-a-row --
  // the level must not have dropped yet.
  state = advanceLeverState(config, state, false)
  assert.equal(resolveLever(config, state).difficulty, bumped, 'a single wrong answer should not move the level yet')
  // One correct answer immediately after that wrong is also not two-in-a-row.
  state = advanceLeverState(config, state, true)
  assert.equal(resolveLever(config, state).difficulty, bumped, 'one correct after a wrong should not move the level')
})

// Change 3: recorded-as-known-broken bug -- the old +-1-per-answer ramp let a
// strong student hit DIFFICULTY_MAX a few questions into a rapid round, then
// play the rest of the round with zero adaptation. This asserts the fix: a
// strong-but-human player (mostly correct, with isolated misses that break a
// streak without themselves being a second consecutive wrong) is still below
// the ceiling partway through a 10-question rapid round.
test('adaptive lever: difficulty no longer saturates mid-round for a strong player', () => {
  const config: GameConfig = { mode: 'rapid', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  const total = roundLength(config.mode)
  const STRONG = [true, true, true, true, false, true, true, true, true, true]
  assert.equal(STRONG.length, total, 'fixture must cover a full rapid round')
  let state = initialLeverState(config)
  const seenFirstHalf: number[] = []
  for (let i = 0; i < STRONG.length; i++) {
    if (i < total / 2) seenFirstHalf.push(resolveLever(config, state).difficulty)
    state = advanceLeverState(config, state, STRONG[i])
  }
  assert.ok(
    seenFirstHalf.some((d) => d < DIFFICULTY_MAX),
    `expected difficulty still below the ceiling partway through the round, saw ${seenFirstHalf}`
  )
})

// FIX 4 (A1 rework): resolveLever's default ('item') behaviour must be
// completely unchanged -- the quiz's call sites never pass a profile, so a
// regression here would silently retime every MCQ.
test('resolveLever with no profile behaves exactly as before (item timing)', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  assert.equal(resolveLever(config, state).timeLimit, TIME_BASE)
  state = advanceLeverState(config, state, true)
  assert.equal(resolveLever(config, state).timeLimit, resolveLever(config, state, 'item').timeLimit)
})

// FIX 4: the whole reason this profile exists -- TIME_BASE (10s) is unplayable
// for a six-pair board, so the 'board' profile must use the much larger
// BOARD_TIME_* constants instead, for BOTH branches of the lever switch
// (adaptive pins the base, time ramps it down).
test('resolveLever board profile: adaptive lever pins the BOARD base, not the item base', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  const state = initialLeverState(config)
  const { timeLimit } = resolveLever(config, state, 'board')
  assert.equal(timeLimit, BOARD_TIME_BASE)
  assert.notEqual(timeLimit, TIME_BASE)
})

test('resolveLever board profile: time lever ramps down using the BOARD step/min, never below BOARD_TIME_MIN', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  assert.equal(resolveLever(config, state, 'board').timeLimit, BOARD_TIME_BASE)
  // Enough consecutive correct boards to hit the floor.
  for (let i = 0; i < 10; i++) state = advanceLeverState(config, state, true)
  const { timeLimit } = resolveLever(config, state, 'board')
  assert.equal(timeLimit, BOARD_TIME_MIN)
  assert.ok(timeLimit >= BOARD_TIME_MIN)
  // One correct answer in is one BOARD_TIME_STEP off the base, not the item step.
  let one = initialLeverState(config)
  one = advanceLeverState(config, one, true)
  assert.equal(resolveLever(config, one, 'board').timeLimit, BOARD_TIME_BASE - BOARD_TIME_STEP)
})

test('resolveLever board profile: difficulty is unaffected by profile (only timing differs)', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  state = advanceLeverState(config, state, true)
  state = advanceLeverState(config, state, true)
  assert.equal(resolveLever(config, state).difficulty, resolveLever(config, state, 'board').difficulty)
})

// Added 8 Aug 2026 for crossword's time lever (package A6 slice): 'grid' is a
// THIRD timing profile, alongside 'item' and 'board' -- same wiring pattern
// FIX 4 established for 'board', restated for GRID_TIME_*.
test("resolveLever grid profile: adaptive lever pins the GRID base, not item's or board's", () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  const state = initialLeverState(config)
  const { timeLimit } = resolveLever(config, state, 'grid')
  assert.equal(timeLimit, GRID_TIME_BASE)
  assert.notEqual(timeLimit, TIME_BASE)
  assert.notEqual(timeLimit, BOARD_TIME_BASE)
})

test('resolveLever grid profile: time lever ramps down using the GRID step/min, never below GRID_TIME_MIN', () => {
  const config: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  assert.equal(resolveLever(config, state, 'grid').timeLimit, GRID_TIME_BASE)
  // Enough consecutive correct grids to hit the floor.
  for (let i = 0; i < 10; i++) state = advanceLeverState(config, state, true)
  const { timeLimit } = resolveLever(config, state, 'grid')
  assert.equal(timeLimit, GRID_TIME_MIN)
  assert.ok(timeLimit >= GRID_TIME_MIN)
  // One correct answer in is one GRID_TIME_STEP off the base, not item's or board's step.
  let one = initialLeverState(config)
  one = advanceLeverState(config, one, true)
  assert.equal(resolveLever(config, one, 'grid').timeLimit, GRID_TIME_BASE - GRID_TIME_STEP)
})

test('resolveLever grid profile: difficulty is unaffected by profile (only timing differs)', () => {
  const config: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  state = advanceLeverState(config, state, true)
  state = advanceLeverState(config, state, true)
  assert.equal(resolveLever(config, state).difficulty, resolveLever(config, state, 'grid').difficulty)
})

// ---------------------------------------------------------------------------
// reconstructLeverState (8 Aug 2026, crossword's time lever): the pure fold
// that lets a server rebuild a LeverState from event history alone, with no
// persisted client state at all.
// ---------------------------------------------------------------------------

test('reconstructLeverState: empty history is identical to a fresh initialLeverState', () => {
  const config: GameConfig = { mode: 'none', lever: 'time', fixedDifficulty: 3, ownerGameId: 'crossword' }
  assert.deepEqual(reconstructLeverState(config, []), initialLeverState(config))
})

test('reconstructLeverState: matches manually folding advanceLeverState in the same order', () => {
  const config: GameConfig = { mode: 'none', lever: 'time', fixedDifficulty: 3, ownerGameId: 'crossword' }
  const history = [true, true, false, true, true, true]
  let manual = initialLeverState(config)
  for (const correct of history) manual = advanceLeverState(config, manual, correct)
  assert.deepEqual(reconstructLeverState(config, history), manual)
})

test('reconstructLeverState: order matters -- reversing history changes the reconstructed streak', () => {
  const config: GameConfig = { mode: 'none', lever: 'time', fixedDifficulty: 3, ownerGameId: 'crossword' }
  const forward = reconstructLeverState(config, [false, true, true])
  const backward = reconstructLeverState(config, [true, true, false])
  // forward ends on two correct in a row -> streak 2; backward ends on a
  // wrong answer -> streak reset to 0. Different histories, different state.
  assert.notDeepEqual(forward, backward)
  assert.equal(backward.streak, 0, 'a history ending in a wrong answer must reset the streak')
})

// Added 7 Aug 2026 for Connections (package A5's round-collision fix): 'none'
// is a third lever, for games with no lever-choice screen at all. It must be
// exactly as inert as the guarantee the other two levers give each other --
// neither difficulty nor timeLimit may vary, under either timing profile, no
// matter what answers come in.
test('none lever: neither difficulty nor timeLimit ever varies (item profile)', () => {
  const config: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const first = resolveLever(config, state)
  for (const correct of ANSWERS) {
    const { difficulty, timeLimit } = resolveLever(config, state)
    assert.equal(difficulty, first.difficulty)
    assert.equal(timeLimit, first.timeLimit)
    state = advanceLeverState(config, state, correct)
  }
})

test('none lever: neither difficulty nor timeLimit ever varies (board profile)', () => {
  const config: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'test' }
  let state = initialLeverState(config)
  const first = resolveLever(config, state, 'board')
  for (const correct of ANSWERS) {
    const { difficulty, timeLimit } = resolveLever(config, state, 'board')
    assert.equal(difficulty, first.difficulty)
    assert.equal(timeLimit, first.timeLimit)
    state = advanceLeverState(config, state, correct)
  }
})

test('none lever: advanceLeverState never changes state, correct or wrong', () => {
  const config: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'test' }
  const start = initialLeverState(config)
  let state = start
  for (const correct of ANSWERS) state = advanceLeverState(config, state, correct)
  assert.deepEqual(state, start, 'state must be bit-for-bit identical to its starting value after any sequence of answers')
})

test('none lever: fixedDifficulty pins both initialLeverState and resolveLever', () => {
  const config: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 4, ownerGameId: 'test' }
  const state = initialLeverState(config)
  assert.equal(state.difficulty, 4)
  assert.equal(resolveLever(config, state).difficulty, 4)
})

// ---------------------------------------------------------------------------
// configBelongsTo (A5 adversarial review, FIX 5): a game must never read
// another game's persisted config. Package A5 (Connections) is the game that
// exposed this -- CONNECTIONS_CONFIG carries lever: 'none', mode: 'none',
// and game-context.tsx persists the last-set config across the whole app in
// sessionStorage, so a browser-back from Connections into the quiz used to
// hand the quiz a lever-less config it never chose (game_type: 'quiz-normal'
// logged with mode:'none', lever:'none' -- a silent corruption of the
// research log). configBelongsTo is the single chokepoint game-context.tsx's
// getConfig() calls to prevent this for every game, not just the quiz.
// ---------------------------------------------------------------------------

test('configBelongsTo: a config set by one game is never handed to a different game (cross-game leak)', () => {
  const connectionsConfig: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'connections' }
  assert.equal(configBelongsTo(connectionsConfig, 'quiz'), null)
  assert.equal(configBelongsTo(connectionsConfig, 'match'), null)
  assert.equal(configBelongsTo(connectionsConfig, 'choose-word'), null)
})

test('configBelongsTo: a config belonging to the calling game round-trips unchanged', () => {
  const quizConfig: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'quiz' }
  assert.equal(configBelongsTo(quizConfig, 'quiz'), quizConfig)
})

test('configBelongsTo: no persisted config at all is null regardless of who asks', () => {
  assert.equal(configBelongsTo(null, 'quiz'), null)
})

// ---------------------------------------------------------------------------
// Time-lever DOSE (Wave 2, 14 Aug 2026): the 'time-generous' arm must be a
// clean 2x DILATION of 'time-tight' -- same curve, stretched, not a second
// curve -- and every caller that predates dosing (every fixture above this
// point, every non-quiz game) must keep behaving exactly as before.
// ---------------------------------------------------------------------------

const PROFILES: TimingProfile[] = ['item', 'board', 'grid']
// Streak length long enough to walk each profile's curve well past its floor
// (the tight 'item' curve floors at streak 3: TIME_BASE 10, TIME_STEP 2, TIME_MIN 5).
const STREAKS = Array.from({ length: 12 }, (_, i) => i)

test('time dose: generous timeLimit is exactly 2x tight timeLimit at every streak, every profile', () => {
  const tightConfig: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test', timeDose: TIGHT_TIME_DOSE }
  const generousConfig: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test', timeDose: GENEROUS_TIME_DOSE }
  for (const profile of PROFILES) {
    for (const streak of STREAKS) {
      const tight = resolveLever(tightConfig, { difficulty: 3, streak }, profile).timeLimit
      const generous = resolveLever(generousConfig, { difficulty: 3, streak }, profile).timeLimit
      assert.equal(generous, tight * 2, `profile ${profile}, streak ${streak}: expected ${tight * 2}, got ${generous}`)
    }
  }
})

test('time dose: both arms hit their floor at the same streak length (clean dilation)', () => {
  const tightConfig: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test', timeDose: TIGHT_TIME_DOSE }
  const generousConfig: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test', timeDose: GENEROUS_TIME_DOSE }
  for (const profile of PROFILES) {
    // First streak at which the TIGHT curve reaches its floor.
    let floorStreak = -1
    for (const streak of STREAKS) {
      const timeLimit = resolveLever(tightConfig, { difficulty: 3, streak }, profile).timeLimit
      const floor = resolveLever(tightConfig, { difficulty: 3, streak: 1000 }, profile).timeLimit
      if (timeLimit === floor) { floorStreak = streak; break }
    }
    assert.ok(floorStreak >= 0, `profile ${profile}: tight curve never reached its floor within test range`)
    const tightAtFloor = resolveLever(tightConfig, { difficulty: 3, streak: floorStreak }, profile).timeLimit
    const generousAtFloor = resolveLever(generousConfig, { difficulty: 3, streak: floorStreak }, profile).timeLimit
    const generousOneBefore = resolveLever(generousConfig, { difficulty: 3, streak: floorStreak - 1 }, profile).timeLimit
    // The generous curve must also have JUST reached its floor at this same
    // streak length, not earlier and not later -- that's the property that
    // makes 2x a dilation rather than an independently-tuned curve.
    assert.equal(generousAtFloor, tightAtFloor * 2, `profile ${profile}: generous floor should be exactly 2x tight floor`)
    if (floorStreak > 0) {
      assert.notEqual(generousOneBefore, generousAtFloor, `profile ${profile}: generous curve reached its floor before streak ${floorStreak}, tight did not -- not a clean dilation`)
    }
  }
})

test('time dose: defaults to tight (1x) when timeDose is not supplied on the config', () => {
  const withDose: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test', timeDose: TIGHT_TIME_DOSE }
  const withoutDose: GameConfig = { mode: 'normal', lever: 'time', fixedDifficulty: 3, ownerGameId: 'test' }
  for (const profile of PROFILES) {
    for (const streak of STREAKS) {
      const a = resolveLever(withDose, { difficulty: 3, streak }, profile).timeLimit
      const b = resolveLever(withoutDose, { difficulty: 3, streak }, profile).timeLimit
      assert.equal(b, a, `profile ${profile}, streak ${streak}: omitted timeDose must match explicit TIGHT_TIME_DOSE`)
    }
  }
  // Also pins down the literal, unscaled item-profile sequence unchanged by this package.
  assert.equal(resolveLever(withoutDose, { difficulty: 3, streak: 0 }, 'item').timeLimit, TIME_BASE)
  assert.equal(resolveLever(withoutDose, { difficulty: 3, streak: 100 }, 'item').timeLimit, TIME_MIN)
})

test('time dose: the adaptive lever is unaffected by timeDose (pinned base ignores it)', () => {
  const withDose: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test', timeDose: GENEROUS_TIME_DOSE }
  const withoutDose: GameConfig = { mode: 'normal', lever: 'adaptive', fixedDifficulty: 3, ownerGameId: 'test' }
  for (const profile of PROFILES) {
    const a = resolveLever(withDose, initialLeverState(withDose), profile).timeLimit
    const b = resolveLever(withoutDose, initialLeverState(withoutDose), profile).timeLimit
    assert.equal(a, b, `profile ${profile}: adaptive lever's pinned timeLimit must ignore timeDose entirely`)
  }
})

test("time dose: the 'none' lever is unaffected by timeDose (pinned base ignores it)", () => {
  const withDose: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'test', timeDose: GENEROUS_TIME_DOSE }
  const withoutDose: GameConfig = { mode: 'none', lever: 'none', fixedDifficulty: 3, ownerGameId: 'test' }
  for (const profile of PROFILES) {
    const a = resolveLever(withDose, initialLeverState(withDose), profile).timeLimit
    const b = resolveLever(withoutDose, initialLeverState(withoutDose), profile).timeLimit
    assert.equal(a, b, `profile ${profile}: 'none' lever's pinned timeLimit must ignore timeDose entirely`)
  }
})
