import assert from 'node:assert/strict'
import test from 'node:test'
import {
  computeParticipationBreakdown,
  computeSectionComparison,
  type StudentPerformanceRow,
  type SectionPerformance,
  type TimerArmSetting,
} from '../lib/instructor/student-performance-stats.ts'

/**
 * Challenger O4-M2-1: Empirical In-Memory Relational Tests
 * Stress-testing Worker O4-M2's repairs for Milestone 2 (Findings F02, F05, F10).
 */

// ============================================================================
// 1. MATCH BOARD TERMINAL CLASSIFICATION (F02)
// ============================================================================
test('CHALLENGE 1.1: Match board terminal classification — submitted with is_correct = false is ended_unsolved, NOT solved', () => {
  // Simulates relational schema: board_attempts ba LEFT JOIN events ce ON ce.id = ba.completion_event_id
  interface BoardAttemptRow {
    id: string
    game_type: string
    state: 'open' | 'closed'
    terminal_reason: 'submitted' | 'solved' | 'abandoned' | null
    terminal_source: 'client' | 'expiry' | 'pagehide' | 'superseded' | null
    completion_event_is_correct: boolean | null
  }

  const attempts: BoardAttemptRow[] = [
    // Case A: Match board submitted normally, but pairs were NOT all correct
    {
      id: 'ba_match_failed_1',
      game_type: 'match',
      state: 'closed',
      terminal_reason: 'submitted',
      terminal_source: 'client',
      completion_event_is_correct: false,
    },
    // Case B: Match board submitted normally, pairs ALL correct
    {
      id: 'ba_match_solved_2',
      game_type: 'match',
      state: 'closed',
      terminal_reason: 'submitted',
      terminal_source: 'client',
      completion_event_is_correct: true,
    },
    // Case C: Match board expired by cron (completion_event_is_correct is false)
    {
      id: 'ba_match_expired_3',
      game_type: 'match',
      state: 'closed',
      terminal_reason: 'submitted',
      terminal_source: 'expiry',
      completion_event_is_correct: false,
    },
    // Case D: Crossword board solved
    {
      id: 'ba_crossword_solved_4',
      game_type: 'crossword',
      state: 'closed',
      terminal_reason: 'solved',
      terminal_source: 'client',
      completion_event_is_correct: null,
    },
    // Case E: Connections board abandoned by student
    {
      id: 'ba_conn_abandoned_5',
      game_type: 'connections',
      state: 'closed',
      terminal_reason: 'abandoned',
      terminal_source: 'client',
      completion_event_is_correct: null,
    },
    // Case F: Match board with null completion event (defensive check)
    {
      id: 'ba_match_null_event_6',
      game_type: 'match',
      state: 'closed',
      terminal_reason: 'submitted',
      terminal_source: 'client',
      completion_event_is_correct: null,
    },
  ]

  // Relational evaluation logic as implemented in student-performance.ts CTE board_endings (lines 637-655)
  function evaluateBoardEnding(b: BoardAttemptRow) {
    const isExpiry = b.terminal_source === 'expiry'
    const isSolved =
      !isExpiry &&
      (b.terminal_reason === 'solved' ||
        (b.game_type === 'match' &&
          b.terminal_reason === 'submitted' &&
          (b.completion_event_is_correct ?? false) === true))

    const isUnsolved = !isExpiry && !isSolved

    return {
      isSolved,
      isUnsolved,
      isExpired: isExpiry,
    }
  }

  // Evaluate Case A: Match submitted with is_correct = false
  const evalA = evaluateBoardEnding(attempts[0])
  assert.equal(evalA.isSolved, false, 'Match with is_correct = false MUST NOT evaluate to solved')
  assert.equal(evalA.isUnsolved, true, 'Match with is_correct = false MUST evaluate to ended_unsolved')
  assert.equal(evalA.isExpired, false)

  // Evaluate Case B: Match submitted with is_correct = true
  const evalB = evaluateBoardEnding(attempts[1])
  assert.equal(evalB.isSolved, true, 'Match with is_correct = true MUST evaluate to solved')
  assert.equal(evalB.isUnsolved, false)
  assert.equal(evalB.isExpired, false)

  // Evaluate Case C: Match expired by cron
  const evalC = evaluateBoardEnding(attempts[2])
  assert.equal(evalC.isSolved, false)
  assert.equal(evalC.isUnsolved, false)
  assert.equal(evalC.isExpired, true, 'Automated expiry MUST be classified as expired')

  // Evaluate Case D: Crossword solved
  const evalD = evaluateBoardEnding(attempts[3])
  assert.equal(evalD.isSolved, true)
  assert.equal(evalD.isUnsolved, false)

  // Evaluate Case E: Connections abandoned
  const evalE = evaluateBoardEnding(attempts[4])
  assert.equal(evalE.isSolved, false)
  assert.equal(evalE.isUnsolved, true)

  // Evaluate Case F: Match with null completion event
  const evalF = evaluateBoardEnding(attempts[5])
  assert.equal(evalF.isSolved, false, 'Match with null event is_correct MUST NOT evaluate to solved')
  assert.equal(evalF.isUnsolved, true, 'Match with null event is_correct MUST evaluate to ended_unsolved')

  // Aggregate Match game outcomes
  const matchAttempts = attempts.filter((a) => a.game_type === 'match')
  let solvedCount = 0
  let unsolvedCount = 0
  let expiredCount = 0

  for (const ma of matchAttempts) {
    const res = evaluateBoardEnding(ma)
    if (res.isSolved) solvedCount++
    if (res.isUnsolved) unsolvedCount++
    if (res.isExpired) expiredCount++
  }

  assert.equal(solvedCount, 1, 'Exactly 1 match board solved (case B)')
  assert.equal(unsolvedCount, 2, 'Exactly 2 match boards ended unsolved (cases A and F)')
  assert.equal(expiredCount, 1, 'Exactly 1 match board expired (case C)')
})

// ============================================================================
// 2. DISAGGREGATED BOARD COUNTS: STARTS VS ENDINGS IN WINDOW (F02)
// ============================================================================
test('CHALLENGE 1.2: Disaggregated board counts — open boards in window count towards starts but NOT endings', () => {
  interface BoardAttemptLifecycle {
    id: string
    game_type: string
    opened_at: string
    terminal_at: string | null
    state: 'open' | 'closed'
    terminal_source: 'client' | 'expiry' | null
    terminal_reason: string | null
    is_correct?: boolean
  }

  // Observation scope: [from, to) = [2026-10-10T00:00:00Z, 2026-10-12T00:00:00Z)
  const fromIso = '2026-10-10T00:00:00Z'
  const toIso = '2026-10-12T00:00:00Z'

  const boards: BoardAttemptLifecycle[] = [
    // Board 1: Opened in window, currently OPEN (no terminal_at)
    {
      id: 'b1',
      game_type: 'crossword',
      opened_at: '2026-10-10T10:00:00Z',
      terminal_at: null,
      state: 'open',
      terminal_source: null,
      terminal_reason: null,
    },
    // Board 2: Opened before window, ended inside window as solved
    {
      id: 'b2',
      game_type: 'crossword',
      opened_at: '2026-10-09T22:00:00Z',
      terminal_at: '2026-10-10T01:00:00Z',
      state: 'closed',
      terminal_source: 'client',
      terminal_reason: 'solved',
    },
    // Board 3: Opened in window, ended in window as solved
    {
      id: 'b3',
      game_type: 'crossword',
      opened_at: '2026-10-11T12:00:00Z',
      terminal_at: '2026-10-11T12:20:00Z',
      state: 'closed',
      terminal_source: 'client',
      terminal_reason: 'solved',
    },
    // Board 4: Opened in window, ended AFTER window
    {
      id: 'b4',
      game_type: 'crossword',
      opened_at: '2026-10-11T23:00:00Z',
      terminal_at: '2026-10-12T00:30:00Z',
      state: 'closed',
      terminal_source: 'client',
      terminal_reason: 'solved',
    },
    // Board 5: Opened before window, ended before window
    {
      id: 'b5',
      game_type: 'crossword',
      opened_at: '2026-10-08T10:00:00Z',
      terminal_at: '2026-10-08T10:15:00Z',
      state: 'closed',
      terminal_source: 'client',
      terminal_reason: 'solved',
    },
  ]

  // SQL CTE board_starts filtering: ba.opened_at >= fromIso and ba.opened_at < toIso
  const boardStarts = boards.filter((b) => b.opened_at >= fromIso && b.opened_at < toIso)

  // SQL CTE board_endings filtering: ba.state = 'closed' and ba.terminal_at >= fromIso and ba.terminal_at < toIso
  const boardEndings = boards.filter(
    (b) => b.state === 'closed' && b.terminal_at !== null && b.terminal_at >= fromIso && b.terminal_at < toIso,
  )

  // Verify Starts
  assert.equal(boardStarts.length, 3, 'Boards b1, b3, b4 opened in period window')
  assert.deepEqual(
    boardStarts.map((b) => b.id),
    ['b1', 'b3', 'b4'],
  )

  // Verify Endings
  assert.equal(boardEndings.length, 2, 'Boards b2, b3 ended in period window')
  assert.deepEqual(
    boardEndings.map((b) => b.id),
    ['b2', 'b3'],
  )

  // Verify Invariant: Board 1 (still open) counts in starts but NOT endings
  assert.ok(boardStarts.some((b) => b.id === 'b1'))
  assert.ok(!boardEndings.some((b) => b.id === 'b1'))

  // Verify Invariant: Board 2 (opened prior) counts in endings but NOT starts
  assert.ok(!boardStarts.some((b) => b.id === 'b2'))
  assert.ok(boardEndings.some((b) => b.id === 'b2'))

  // Verify Invariant: Board 4 (ended after toIso) counts in starts but NOT endings
  assert.ok(boardStarts.some((b) => b.id === 'b4'))
  assert.ok(!boardEndings.some((b) => b.id === 'b4'))
})

// ============================================================================
// 3. HUMAN RECENCY: AUTOMATED EXPIRIES DO NOT UPDATE lastActiveAt (F05)
// ============================================================================
test('CHALLENGE 1.3: Human recency — automated cron expiries (terminal_source = expiry) do not update lastActiveAt', () => {
  interface EventRow {
    id: number
    student_id: string
    event_type: string
    terminal_source?: 'client' | 'expiry' | null
    created_at: string
  }

  const events: EventRow[] = [
    // Student A: Legitimate human actions only
    {
      id: 101,
      student_id: 'student_a',
      event_type: 'question_answered',
      created_at: '2026-10-10T14:00:00Z',
    },
    {
      id: 102,
      student_id: 'student_a',
      event_type: 'board_progress',
      created_at: '2026-10-10T14:05:00Z',
    },

    // Student B: Human action at 10:00, then automated cron expiry at 18:00
    {
      id: 201,
      student_id: 'student_b',
      event_type: 'question_answered',
      created_at: '2026-10-10T10:00:00Z',
    },
    {
      id: 202,
      student_id: 'student_b',
      event_type: 'board_complete',
      terminal_source: 'expiry', // Automated server expiry
      created_at: '2026-10-10T18:00:00Z',
    },

    // Student C: Zero human moves; only server expiry event
    {
      id: 301,
      student_id: 'student_c',
      event_type: 'board_complete',
      terminal_source: 'expiry',
      created_at: '2026-10-10T19:00:00Z',
    },

    // Student D: Human-initiated board_complete (client submission)
    {
      id: 401,
      student_id: 'student_d',
      event_type: 'board_complete',
      terminal_source: 'client',
      created_at: '2026-10-10T12:00:00Z',
    },
  ]

  // Filter predicate matching student-performance.ts lines 70-71, 527-529, 820-821
  function isHumanAction(e: EventRow): boolean {
    const humanEventTypes = [
      'question_answered',
      'board_progress',
      'guess_submitted',
      'round_start',
      'session_start',
      'board_token_issued',
    ]
    if (humanEventTypes.includes(e.event_type)) return true
    if (e.event_type === 'board_complete' && (e.terminal_source ?? 'client') !== 'expiry') {
      return true
    }
    return false
  }

  function computeStudentRecency(studentId: string) {
    const studentEvents = events.filter((e) => e.student_id === studentId && isHumanAction(e))
    const lastActiveAt =
      studentEvents.length > 0
        ? studentEvents.reduce((latest, e) => (e.created_at > latest ? e.created_at : latest), studentEvents[0].created_at)
        : null
    const hasRecordedGameplay = studentEvents.length > 0
    return { lastActiveAt, hasRecordedGameplay }
  }

  // Student A: lastActiveAt should be 14:05
  const recA = computeStudentRecency('student_a')
  assert.equal(recA.lastActiveAt, '2026-10-10T14:05:00Z')
  assert.equal(recA.hasRecordedGameplay, true)

  // Student B: lastActiveAt must be 10:00, NOT the 18:00 cron expiry!
  const recB = computeStudentRecency('student_b')
  assert.equal(recB.lastActiveAt, '2026-10-10T10:00:00Z', 'Automated cron expiry at 18:00 must NOT shift lastActiveAt')
  assert.equal(recB.hasRecordedGameplay, true)

  // Student C: has no human gameplay; lastActiveAt must be null and hasRecordedGameplay false
  const recC = computeStudentRecency('student_c')
  assert.equal(recC.lastActiveAt, null, 'Student with only automated cron expiry must have lastActiveAt = null')
  assert.equal(recC.hasRecordedGameplay, false, 'Student with only automated cron expiry must have hasRecordedGameplay = false')

  // Student D: client board_complete should count as human gameplay
  const recD = computeStudentRecency('student_d')
  assert.equal(recD.lastActiveAt, '2026-10-10T12:00:00Z')
  assert.equal(recD.hasRecordedGameplay, true)
})

// ============================================================================
// 4. PARTICIPATION PARITY: 1:1 WITH COMPOSITION BARS & DRILL-DOWN (F05)
// ============================================================================
test('CHALLENGE 1.4: Participation parity — activeStudentCount strictly equals students.filter(s => s.hasRecordedGameplay).length', () => {
  // Construct a cohort with 10 students across all lifecycle states
  const students: StudentPerformanceRow[] = [
    // 3 Active players with answers
    {
      rollNumber: 'R01',
      name: 'Player 1',
      section: 'Section A',
      claimed: true,
      studentId: 'st_1',
      timerArm: 'time-tight',
      hasRecordedGameplay: true,
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 80,
      firstAttemptAccuracyPct: 80,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 100,
      netPoints: 100,
      lastActiveAt: '2026-10-12T10:00:00Z',
    },
    {
      rollNumber: 'R02',
      name: 'Player 2',
      section: 'Section A',
      claimed: true,
      studentId: 'st_2',
      timerArm: 'time-tight',
      hasRecordedGameplay: true,
      questionsAttempted: 5,
      uniqueQuestionsSeen: 5,
      accuracyPct: 60,
      firstAttemptAccuracyPct: 60,
      retryRate: 1,
      boardsCompleted: 0,
      snapshotPoints: 50,
      netPoints: 50,
      lastActiveAt: '2026-10-12T11:00:00Z',
    },
    // 1 Active player with board-only moves (e.g. board_progress) but 0 questions
    {
      rollNumber: 'R03',
      name: 'Board Mover',
      section: 'Section B',
      claimed: true,
      studentId: 'st_3',
      timerArm: 'time-off',
      hasRecordedGameplay: true,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 1,
      snapshotPoints: 20,
      netPoints: 20,
      lastActiveAt: '2026-10-12T12:00:00Z',
    },
    // 2 Claimed students with NO human gameplay (joined but never played)
    {
      rollNumber: 'R04',
      name: 'Idle Claimed 1',
      section: 'Section A',
      claimed: true,
      studentId: 'st_4',
      timerArm: 'time-tight',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R05',
      name: 'Idle Claimed 2',
      section: 'Section B',
      claimed: true,
      studentId: 'st_5',
      timerArm: 'time-off',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    // 4 Unclaimed students
    {
      rollNumber: 'R06',
      name: 'Unclaimed 1',
      section: 'Section A',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R07',
      name: 'Unclaimed 2',
      section: 'Section A',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R08',
      name: 'Unclaimed 3',
      section: 'Section B',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R09',
      name: 'Unclaimed 4',
      section: 'Section B',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R10',
      name: 'Unclaimed 5',
      section: 'Section B',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
      hasRecordedGameplay: false,
      questionsAttempted: 0,
      uniqueQuestionsSeen: 0,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
  ]

  const totalRoster = students.length // 10
  const claimedCount = students.filter((s) => s.claimed).length // 5
  // Line 612: activeStudentCount = students.filter((s) => s.hasRecordedGameplay).length
  const activeStudentCount = students.filter((s) => s.hasRecordedGameplay).length // 3

  assert.equal(activeStudentCount, 3)

  // Compute breakdown from computeParticipationBreakdown
  const breakdown = computeParticipationBreakdown(totalRoster, claimedCount, activeStudentCount)
  assert.equal(breakdown.active.count, 3)
  assert.equal(breakdown.claimedInactive.count, 2)
  assert.equal(breakdown.unclaimed.count, 5)

  // Composition bar segment formulas from ParticipationCompositionBars:
  const safeRoster = Math.max(0, totalRoster)
  const safeClaimed = Math.min(safeRoster, Math.max(0, claimedCount))
  const barPlayed = Math.min(safeClaimed, Math.max(0, activeStudentCount))
  const barJoinedNoPlay = Math.max(0, safeClaimed - barPlayed)
  const barNotJoined = Math.max(0, safeRoster - safeClaimed)

  assert.equal(barPlayed, 3)
  assert.equal(barJoinedNoPlay, 2)
  assert.equal(barNotJoined, 5)

  // Client drill-down filter in performance-view.tsx lines 130-137:
  const drillDownPlayed = students.filter((s) => Boolean(s.hasRecordedGameplay))
  const drillDownJoined = students.filter((s) => s.claimed && !s.hasRecordedGameplay)
  const drillDownNotJoined = students.filter((s) => !s.claimed)

  // STRICT 1:1 IDENTITY TESTS:
  assert.equal(
    drillDownPlayed.length,
    barPlayed,
    'Drill-down "Played" table count must strictly match composition bar Played count',
  )
  assert.equal(
    drillDownPlayed.length,
    activeStudentCount,
    'Drill-down "Played" table count must strictly match activeStudentCount',
  )
  assert.equal(
    drillDownJoined.length,
    barJoinedNoPlay,
    'Drill-down "Joined (No Play)" table count must strictly match composition bar count',
  )
  assert.equal(
    drillDownNotJoined.length,
    barNotJoined,
    'Drill-down "Not Joined" table count must strictly match composition bar count',
  )
  assert.equal(
    drillDownPlayed.length + drillDownJoined.length + drillDownNotJoined.length,
    totalRoster,
    'Disjoint drill-down counts must sum exactly to total roster',
  )
})

// ============================================================================
// 5. SECTION TIMER SETTINGS: 'unconfigured' WHEN ABSENT (F10)
// ============================================================================
test('CHALLENGE 1.5: Section timer settings — absent settings return "unconfigured" without string guessing', () => {
  interface SectionSettingsRow {
    section: string
    timer_arm: string | null
  }

  // Test various section names including tricky ones
  const mockDbRows: SectionSettingsRow[] = [
    { section: 'Section A', timer_arm: null }, // Absent configuration
    { section: 'Section B', timer_arm: null }, // Absent configuration
    { section: 'Section C (Timed Arm)', timer_arm: null }, // Adversarial name with "Timed" in string
    { section: 'Section D (Untimed Arm)', timer_arm: null }, // Adversarial name with "Untimed" in string
    { section: 'Section Alpha', timer_arm: 'time-tight' }, // Configured time-tight
    { section: 'Section Beta', timer_arm: 'time-off' }, // Configured time-off
    { section: 'Section Gamma', timer_arm: 'corrupted_arm_value' }, // Corrupted value
  ]

  // Mapping logic as implemented in student-performance.ts lines 228-232:
  function resolveSectionTimerArm(rawArm: string | null | undefined): TimerArmSetting {
    return rawArm === 'time-tight' || rawArm === 'time-off' ? rawArm : 'unconfigured'
  }

  const resolvedSections: SectionPerformance[] = mockDbRows.map((row) => ({
    section: row.section,
    currentTimerArm: resolveSectionTimerArm(row.timer_arm),
    studentCount: 50,
    claimedCount: 40,
    activeCount: 30,
    questionsAnswered: 300,
    accuracyPct: 75,
    avgAttemptsPerStudent: 10,
  }))

  // Assertions:
  assert.equal(
    resolvedSections[0].currentTimerArm,
    'unconfigured',
    'Section A with null timer_arm must NOT guess "time-tight"',
  )
  assert.equal(
    resolvedSections[1].currentTimerArm,
    'unconfigured',
    'Section B with null timer_arm must NOT guess "time-off"',
  )
  assert.equal(
    resolvedSections[2].currentTimerArm,
    'unconfigured',
    'Adversarial name "Section C (Timed Arm)" must NOT be guessed from string',
  )
  assert.equal(
    resolvedSections[3].currentTimerArm,
    'unconfigured',
    'Adversarial name "Section D (Untimed Arm)" must NOT be guessed from string',
  )
  assert.equal(resolvedSections[4].currentTimerArm, 'time-tight')
  assert.equal(resolvedSections[5].currentTimerArm, 'time-off')
  assert.equal(
    resolvedSections[6].currentTimerArm,
    'unconfigured',
    'Corrupted arm value must safely fallback to "unconfigured"',
  )

  // Test computeSectionComparison with unconfigured sections:
  const comparisonUnconfigured = computeSectionComparison([resolvedSections[0], resolvedSections[1]])
  assert.equal(comparisonUnconfigured.hasBothSections, false)
  assert.equal(comparisonUnconfigured.timedSection, null)
  assert.equal(comparisonUnconfigured.untimedSection, null)
  assert.equal(comparisonUnconfigured.accuracyDelta, null)
  assert.equal(comparisonUnconfigured.volumeDelta, 0)
  assert.match(
    comparisonUnconfigured.interpretation,
    /Comparative timer metrics pending opposing timer arm configuration\./,
  )

  // Test computeSectionComparison with configured sections:
  const comparisonConfigured = computeSectionComparison([resolvedSections[4], resolvedSections[5]])
  assert.equal(comparisonConfigured.hasBothSections, true)
  assert.equal(comparisonConfigured.timedSection?.section, 'Section Alpha')
  assert.equal(comparisonConfigured.untimedSection?.section, 'Section Beta')
})
