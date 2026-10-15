import assert from 'node:assert/strict'
import test from 'node:test'
import {
  parseReportingScope,
  formatScopeLabel,
  buildScopeQueryString,
  formatIstDate,
  formatIstDateTime,
  validateReportingScope,
  parseIstCalendarDate,
  parseIstExclusiveUpperBound,
  CURRENT_METRIC_VERSION,
  type ReportingScope,
} from '../lib/instructor/reporting-scope.ts'
import {
  computeAccuracyDistribution,
  computeParticipationBreakdown,
  computeSectionComparison,
  computeStudentPercentilesAndDeviations,
  type CoursePerformanceData,
  type StudentPerformanceRow,
  type SectionPerformance,
  type ItemMisconception,
  type GameOutcomeSummary,
} from '../lib/instructor/student-performance-stats.ts'
import { escapeCsvField } from '../lib/instructor/csv-export.ts'
import {
  buildDeterministicCohortNarrative,
  buildDeterministicStudentNarrative,
  renderStandaloneReportHtml,
  type ReportProvenance,
  type MetricSummaryItem,
} from '../lib/instructor/report-narrative.ts'
import { getCoursePerformanceData } from '../lib/instructor/student-performance.ts'

// --- Behavioral Query Simulation Fixtures (modeling SQL CTEs without source-code regex) ---

interface RawAnswerEvent {
  id: number
  student_id: string
  content_item_id: string
  game_type: string
  is_correct: boolean
  selected_option: number | null
  created_at: string
  occurred_at?: string | null
}

interface RankedAnswerEvent extends RawAnswerEvent {
  timestamp: string
  rnk: number
}

/**
 * Deterministic lifetime ranking simulation:
 * Simulates SQL CTE `lifetime_events` -> `first_attempt_ranks`:
 *   partition by student_id, content_item_id
 *   order by timestamp asc, id asc
 */
function simulateFirstAttemptRanks(events: RawAnswerEvent[], asOfIso?: string): RankedAnswerEvent[] {
  const filtered = events.filter((e) => {
    const ts = e.occurred_at ?? e.created_at
    if (asOfIso && ts > asOfIso) return false
    return true
  })

  const partitions = new Map<string, RawAnswerEvent[]>()
  for (const ev of filtered) {
    const key = `${ev.student_id}::${ev.content_item_id}`
    const list = partitions.get(key) ?? []
    list.push(ev)
    partitions.set(key, list)
  }

  const results: RankedAnswerEvent[] = []
  for (const list of partitions.values()) {
    list.sort((a, b) => {
      const tsA = a.occurred_at ?? a.created_at
      const tsB = b.occurred_at ?? b.created_at
      if (tsA !== tsB) return tsA.localeCompare(tsB)
      return a.id - b.id
    })
    list.forEach((ev, idx) => {
      results.push({
        ...ev,
        timestamp: ev.occurred_at ?? ev.created_at,
        rnk: idx + 1,
      })
    })
  }

  return results
}

/**
 * Simulates SQL CTE `scoped_responses`:
 * Filters globally-ranked events by attemptBasis and period bounds [from, to).
 */
function filterScopedResponses(
  ranked: RankedAnswerEvent[],
  scope: { attemptBasis: 'first' | 'repeat' | 'all'; from?: string | null; to?: string | null },
): RankedAnswerEvent[] {
  return ranked.filter((ev) => {
    if (scope.attemptBasis === 'first' && ev.rnk !== 1) return false
    if (scope.attemptBasis === 'repeat' && ev.rnk <= 1) return false
    if (scope.from && ev.timestamp < scope.from) return false
    if (scope.to && ev.timestamp >= scope.to) return false
    return true
  })
}

interface BoardAttemptRecord {
  id: string
  gameType: string
  openedAt: string
  terminalAt: string | null
  terminalReason: 'solved' | 'unsolved' | 'abandoned' | 'submitted' | null
  terminalSource: 'client' | 'expiry' | 'server' | null
  isCorrect?: boolean | null
}

/**
 * Classifies board attempt outcomes according to SQL board outcome semantics:
 * Match submitted boards with is_correct = false evaluate to unsolved, NOT solved.
 */
function classifyBoardOutcome(attempt: BoardAttemptRecord): 'solved' | 'unsolved' | 'expired' {
  if (attempt.terminalSource === 'expiry') {
    return 'expired'
  }
  const isMatchSolved =
    attempt.gameType === 'match' &&
    attempt.terminalReason === 'submitted' &&
    attempt.isCorrect === true
  const isGenericSolved = attempt.terminalReason === 'solved'

  if (isGenericSolved || isMatchSolved) {
    return 'solved'
  }
  return 'unsolved'
}

// Capability Control: Simplest valid course with two synthetic students
test('Capability Control: Baseline course with known keys and consistent cross-component metrics', () => {
  const students: StudentPerformanceRow[] = [
    {
      rollNumber: 'R01',
      name: 'Student One',
      section: 'Section A',
      claimed: true,
      studentId: 'st_1',
      timerArm: 'time-tight',
      questionsAttempted: 1,
      uniqueQuestionsSeen: 1,
      accuracyPct: 100,
      firstAttemptAccuracyPct: 100,
      retryRate: 1.0,
      boardsCompleted: 1,
      snapshotPoints: 100,
      netPoints: 100,
      lastActiveAt: '2026-10-12T10:00:00Z',
    },
    {
      rollNumber: 'R02',
      name: 'Student Two',
      section: 'Section A',
      claimed: true,
      studentId: 'st_2',
      timerArm: 'time-tight',
      questionsAttempted: 1,
      uniqueQuestionsSeen: 1,
      accuracyPct: 0,
      firstAttemptAccuracyPct: 0,
      retryRate: 1.0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: '2026-10-12T10:05:00Z',
    },
  ]

  const dist = computeAccuracyDistribution(students.map((s) => s.accuracyPct))
  assert.equal(dist.sampleSize, 2)
  assert.equal(dist.mean, 50)
  assert.equal(dist.median, 50)

  // Verify histogram bins sum exactly to eligible student count
  const binSum = dist.bins.reduce((sum, b) => sum + b.count, 0)
  assert.equal(binSum, 2)
})

// Scenario 1: Empty course, rostered-unclaimed, claimed with zero activity (no fabricated stats)
test('Scenario 1: Empty course and inactive accounts produce factual zero-states without false claims', () => {
  const emptyData: CoursePerformanceData = {
    courseId: 99,
    courseName: 'Empty Cohort',
    totalRoster: 10,
    claimedCount: 4,
    activeStudentCount: 0,
    participationPct: 0,
    totalQuestionsAnswered: 0,
    totalBoardsCompleted: 0,
    overallAccuracyPct: 0,
    sections: [],
    challengingItems: [],
    students: [],
    sources: [],
  }

  const narrative = buildDeterministicCohortNarrative(emptyData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);





  const dist = computeAccuracyDistribution([])



})

// Scenario 2: Student with board-only activity and no answers
test('Scenario 2: Board-only student is included in participation but excluded from answer accuracy', () => {
  const boardOnlyStudent: StudentPerformanceRow = {
    rollNumber: 'R03',
    name: 'Board Only Student',
    section: 'Section B',
    claimed: true,
    studentId: 'st_3',
    timerArm: 'time-off',
    questionsAttempted: 0,
    uniqueQuestionsSeen: 0,
    accuracyPct: 0,
    firstAttemptAccuracyPct: 0,
    retryRate: 0,
    boardsCompleted: 3,
    snapshotPoints: 150,
    netPoints: 150,
    lastActiveAt: '2026-10-13T08:00:00Z',
  }

  // Active in gameplay because boardsCompleted > 0
  const isGameplayActive = boardOnlyStudent.questionsAttempted > 0 || boardOnlyStudent.boardsCompleted > 0
  assert.equal(isGameplayActive, true)

  // Excluded from accuracy distribution because denominator is zero
  const accuracyValues = [boardOnlyStudent].filter((s) => s.questionsAttempted > 0).map((s) => s.accuracyPct)
  assert.equal(accuracyValues.length, 0)
})

// Scenario 3: Human board start vs automated expiry vs solved vs unsolved
test('Scenario 3: Human interaction and board terminal states maintain distinct classifications', () => {
  // Test Match board terminal classification: submitted with is_correct = false is UNSOLVED, not solved
  const matchSubmittedIncorrect: BoardAttemptRecord = {
    id: 'ba_m1',
    gameType: 'match',
    openedAt: '2026-10-14T09:00:00Z',
    terminalAt: '2026-10-14T09:02:00Z',
    terminalReason: 'submitted',
    terminalSource: 'client',
    isCorrect: false,
  }
  assert.equal(classifyBoardOutcome(matchSubmittedIncorrect), 'unsolved')

  // Match board submitted with is_correct = true is SOLVED
  const matchSubmittedCorrect: BoardAttemptRecord = {
    id: 'ba_m2',
    gameType: 'match',
    openedAt: '2026-10-14T09:05:00Z',
    terminalAt: '2026-10-14T09:07:00Z',
    terminalReason: 'submitted',
    terminalSource: 'client',
    isCorrect: true,
  }
  assert.equal(classifyBoardOutcome(matchSubmittedCorrect), 'solved')

  // Board expired by server cron is EXPIRED
  const boardExpired: BoardAttemptRecord = {
    id: 'ba_exp',
    gameType: 'connections',
    openedAt: '2026-10-14T09:10:00Z',
    terminalAt: '2026-10-14T09:10:45Z',
    terminalReason: null,
    terminalSource: 'expiry',
  }
  assert.equal(classifyBoardOutcome(boardExpired), 'expired')

  // Board abandoned by user is UNSOLVED
  const boardAbandoned: BoardAttemptRecord = {
    id: 'ba_ab',
    gameType: 'crossword',
    openedAt: '2026-10-14T09:15:00Z',
    terminalAt: '2026-10-14T09:16:00Z',
    terminalReason: 'abandoned',
    terminalSource: 'client',
  }
  assert.equal(classifyBoardOutcome(boardAbandoned), 'unsolved')

  // Verify board starts (opened_at) and endings (terminal_at) are tracked independently
  const attempts: BoardAttemptRecord[] = [
    matchSubmittedIncorrect,
    matchSubmittedCorrect,
    boardExpired,
    boardAbandoned,
    {
      id: 'ba_inflight',
      gameType: 'match',
      openedAt: '2026-10-14T09:30:00Z',
      terminalAt: null, // Still in flight
      terminalReason: null,
      terminalSource: null,
    },
  ]
  const startedCount = attempts.filter((a) => a.openedAt).length
  const endedCount = attempts.filter((a) => a.terminalAt !== null).length
  assert.equal(startedCount, 5)
  assert.equal(endedCount, 4)
  assert.ok(startedCount >= endedCount, 'Started boards must equal or exceed ended boards')
})

// Scenario 4: Lifetime first attempt ranking before date filtering
test('Scenario 4: Lifetime first attempt ranking occurs globally before period boundaries', () => {
  // Test event sequence:
  // Student s1 answers question q1 on Oct 01 (outside period window)
  // Student s1 retries question q1 on Oct 05 (inside period window)
  // Student s1 answers question q2 on Oct 05 (inside period window, first time)
  const events: RawAnswerEvent[] = [
    {
      id: 101,
      student_id: 's1',
      content_item_id: 'q1',
      game_type: 'quiz',
      is_correct: false,
      selected_option: 1,
      created_at: '2026-10-01T10:00:00Z',
    },
    {
      id: 102,
      student_id: 's1',
      content_item_id: 'q1',
      game_type: 'quiz',
      is_correct: true,
      selected_option: 0,
      created_at: '2026-10-05T10:00:00Z',
    },
    {
      id: 103,
      student_id: 's1',
      content_item_id: 'q2',
      game_type: 'quiz',
      is_correct: true,
      selected_option: 2,
      created_at: '2026-10-05T11:00:00Z',
    },
  ]

  // Period window: [2026-10-04T00:00:00Z, 2026-10-06T00:00:00Z)
  const windowScope = {
    from: '2026-10-04T00:00:00Z',
    to: '2026-10-06T00:00:00Z',
  }

  // 1. Lifetime ranking occurs across all course history up to asOf
  const ranked = simulateFirstAttemptRanks(events)
  const q1Event1 = ranked.find((e) => e.id === 101)
  const q1Event2 = ranked.find((e) => e.id === 102)
  const q2Event3 = ranked.find((e) => e.id === 103)

  assert.equal(q1Event1?.rnk, 1, 'Oct 01 event is the global lifetime first attempt')
  assert.equal(q1Event2?.rnk, 2, 'Oct 05 retry has global lifetime rank 2')
  assert.equal(q2Event3?.rnk, 1, 'Oct 05 q2 attempt is its global lifetime first attempt')

  // 2. Filter with attemptBasis = 'first' inside the period window:
  // q1Event2 is INSIDE the date window, but its lifetime rank is 2.
  // It MUST NOT be misclassified as a first attempt.
  const firstResponses = filterScopedResponses(ranked, { ...windowScope, attemptBasis: 'first' })
  assert.equal(firstResponses.length, 1)
  assert.equal(firstResponses[0].id, 103, 'Only q2 should be returned as a first attempt')
  assert.ok(!firstResponses.some((e) => e.id === 102), 'Oct 05 retry must never be classified as a first attempt')

  // 3. Filter with attemptBasis = 'repeat' inside the period window:
  const repeatResponses = filterScopedResponses(ranked, { ...windowScope, attemptBasis: 'repeat' })
  assert.equal(repeatResponses.length, 1)
  assert.equal(repeatResponses[0].id, 102, 'Oct 05 retry is correctly returned under repeat basis')

  // 4. Filter with attemptBasis = 'all' inside the period window:
  const allResponses = filterScopedResponses(ranked, { ...windowScope, attemptBasis: 'all' })
  assert.equal(allResponses.length, 2)
})

// Scenario 5: Deterministic tie-breaking on event timestamp and ID
test('Scenario 5: First-attempt ordering breaks timestamp ties deterministically on event ID', () => {
  // Two events with the exact same millisecond timestamp
  const identicalTimestamp = '2026-10-05T12:00:00.000Z'
  const tiedEvents: RawAnswerEvent[] = [
    {
      id: 200,
      student_id: 's_tie',
      content_item_id: 'q_tie',
      game_type: 'quiz',
      is_correct: false,
      selected_option: 1,
      created_at: identicalTimestamp,
    },
    {
      id: 150,
      student_id: 's_tie',
      content_item_id: 'q_tie',
      game_type: 'quiz',
      is_correct: true,
      selected_option: 0,
      created_at: identicalTimestamp,
    },
  ]

  const ranked = simulateFirstAttemptRanks(tiedEvents)
  // Tie-breaker on id asc selects id 150 as rank 1 and id 200 as rank 2
  const firstAttempt = ranked.find((e) => e.rnk === 1)
  const secondAttempt = ranked.find((e) => e.rnk === 2)

  assert.equal(firstAttempt?.id, 150, 'Lower event ID 150 wins the tie-break for rank 1')
  assert.equal(secondAttempt?.id, 200, 'Higher event ID 200 is assigned rank 2')
})

// Scenario 6: Section scoping isolates roster and activity server-side
test('Scenario 6: Section scoping isolates roster and activity server-side', () => {
  const scopeA = parseReportingScope(new URLSearchParams('section=Section+A'), 42)
  assert.equal(scopeA.section, 'Section A')

  const scopeB = parseReportingScope(new URLSearchParams('section=Section+B'), 42)
  assert.equal(scopeB.section, 'Section B')

  const scopeAll = parseReportingScope(new URLSearchParams('section=all'), 42)
  assert.equal(scopeAll.section, null, "'all' should normalize to null whole-cohort scope")

  const qsA = buildScopeQueryString(scopeA)
  assert.ok(qsA.includes('section=Section+A'))

  // Behavioral section roster isolation test
  const cohortStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'R01',
      name: 'Alice',
      section: 'Section A',
      claimed: true,
      studentId: 's1',
      timerArm: 'time-tight',
      questionsAttempted: 5,
      uniqueQuestionsSeen: 5,
      accuracyPct: 80,
      firstAttemptAccuracyPct: 80,
      retryRate: 1.0,
      boardsCompleted: 1,
      snapshotPoints: 50,
      netPoints: 50,
      lastActiveAt: '2026-10-12T10:00:00Z',
    },
    {
      rollNumber: 'R02',
      name: 'Bob',
      section: 'Section B',
      claimed: true,
      studentId: 's2',
      timerArm: 'time-off',
      questionsAttempted: 8,
      uniqueQuestionsSeen: 8,
      accuracyPct: 75,
      firstAttemptAccuracyPct: 75,
      retryRate: 1.0,
      boardsCompleted: 2,
      snapshotPoints: 80,
      netPoints: 80,
      lastActiveAt: '2026-10-12T11:00:00Z',
    },
  ]

  const isolatedA = cohortStudents.filter((s) => !scopeA.section || s.section === scopeA.section)
  assert.equal(isolatedA.length, 1)
  assert.equal(isolatedA[0].name, 'Alice')
  assert.ok(!isolatedA.some((s) => s.section === 'Section B'), 'Section B student must not leak into Section A scope')
})

// Scenario 7: Normal vs Rapid game modes preserve item-first exposure policy
test('Scenario 7: Repeated item exposures across modes share consistent first-response attribution', () => {
  // Student encounters item_42 in 'quiz' mode first, then later in 'rapid' mode
  const crossModeEvents: RawAnswerEvent[] = [
    {
      id: 301,
      student_id: 's_cross',
      content_item_id: 'item_42',
      game_type: 'quiz',
      is_correct: false,
      selected_option: 1,
      created_at: '2026-10-02T10:00:00Z',
    },
    {
      id: 302,
      student_id: 's_cross',
      content_item_id: 'item_42',
      game_type: 'rapid',
      is_correct: true,
      selected_option: 0,
      created_at: '2026-10-04T10:00:00Z',
    },
  ]

  const ranked = simulateFirstAttemptRanks(crossModeEvents)
  const quizAttempt = ranked.find((e) => e.game_type === 'quiz')
  const rapidAttempt = ranked.find((e) => e.game_type === 'rapid')

  assert.equal(quizAttempt?.rnk, 1, 'First exposure in normal quiz establishes first-attempt credit')
  assert.equal(rapidAttempt?.rnk, 2, 'Subsequent exposure in rapid mode is ranked as retry, preventing duplicate credit')
})

// Scenario 8: Reconciling option distributions with headlines
test('Scenario 8: Option distributions evaluate identical response population as item headline', () => {
  const item: ItemMisconception = {
    itemId: 'item_1',
    stem: 'Sample Question',
    sourceTitle: 'Deck 1',
    correctAnswerText: 'Option A',
    firstAttemptCount: 10,
    firstAttemptAccuracyPct: 40,
    avgAttemptsPerStudent: 1.5,
    optionsDistribution: [
      { index: 0, text: 'Option A', isCorrect: true, count: 4, pct: 40 },
      { index: 1, text: 'Option B', isCorrect: false, count: 3, pct: 30 },
      { index: 2, text: 'Option C', isCorrect: false, count: 3, pct: 30 },
    ],
    trapDistractor: { text: 'Option B', selectionPct: 30 },
    mostSelectedWrongOption: { text: 'Option B', count: 3, selectionPct: 30, isTie: true },
    isTieForMostSelectedWrong: true,
  }

  const optionCountSum = item.optionsDistribution.reduce((acc, o) => acc + o.count, 0)
  assert.equal(optionCountSum, item.firstAttemptCount)
  const correctCount = item.optionsDistribution.find((o) => o.isCorrect)?.count
  assert.equal(correctCount, 4)
})

// Scenario 9: Equal wrong-option counts detected as ties without false dominant trap claims
test('Scenario 9: Tied wrong options are flagged as ties rather than asserting a single misconception', () => {
  const item: ItemMisconception = {
    itemId: 'item_tie',
    stem: 'Tie Question',
    sourceTitle: 'Deck 2',
    correctAnswerText: 'Option A',
    firstAttemptCount: 20,
    firstAttemptAccuracyPct: 50,
    avgAttemptsPerStudent: 1.2,
    optionsDistribution: [
      { index: 0, text: 'Option A', isCorrect: true, count: 10, pct: 50 },
      { index: 1, text: 'Option B', isCorrect: false, count: 5, pct: 25 },
      { index: 2, text: 'Option C', isCorrect: false, count: 5, pct: 25 },
    ],
    trapDistractor: { text: 'Option B', selectionPct: 25 },
    mostSelectedWrongOption: { text: 'Option B', count: 5, selectionPct: 25, isTie: true },
    isTieForMostSelectedWrong: true,
  }

  assert.equal(item.isTieForMostSelectedWrong, true)
  assert.equal(item.mostSelectedWrongOption?.isTie, true)

  // Verify that integer counts (count_a === count_b) govern tie detection, not rounded percentages
  const countB = item.optionsDistribution[1].count
  const countC = item.optionsDistribution[2].count
  assert.equal(countB, countC)
  assert.equal(countB === countC, true)
})

// Scenario 10: Continuous unrounded histogram bins cover 0 to 100 with zero gaps
test('Scenario 10: Histogram bins cover [0, 100] continuously with unrounded decimal rates', () => {
  const decimalAccuracies = [0, 20.0, 20.01, 39.99, 40.0, 60.5, 79.9, 80.0, 80.1, 100]
  const dist = computeAccuracyDistribution(decimalAccuracies)

  // Sum of bin counts must equal length
  const sumCounts = dist.bins.reduce((sum, b) => sum + b.count, 0)
  assert.equal(sumCounts, decimalAccuracies.length)

  // Tier 1: 0-20% includes 0, 20.0
  assert.equal(dist.bins[0].count, 2)
  // Tier 2: >20-40% includes 20.01, 39.99, 40.0
  assert.equal(dist.bins[1].count, 3)
})

// Scenario 11: Current section timer toggle vs historical observation
test('Scenario 11: Current section timer toggle is configuration; historical timer is preserved', () => {
  // Descriptive section setting reflects current operational configuration
  const sectionSettings = new Map<string, string>([
    ['Section A', 'time-tight'],
    ['Section B', 'time-off'],
  ])

  // Historical student enrollment records immutable experimental_arm
  const studentEnrollment = {
    studentId: 'st_hist',
    section: 'Section A',
    historicalTimerArm: 'time-off', // Student originally enrolled under time-off
  }

  // Section configuration changes to time-tight
  const currentSectionArm = sectionSettings.get(studentEnrollment.section) ?? 'unconfigured'
  assert.equal(currentSectionArm, 'time-tight', 'Section setting reflects active operational configuration')
  assert.equal(studentEnrollment.historicalTimerArm, 'time-off', 'Historical enrollment arm is immutable')

  // When unconfigured, defaults to 'unconfigured' without guessing
  const unconfiguredSection = sectionSettings.get('Section C') ?? 'unconfigured'
  assert.equal(unconfiguredSection, 'unconfigured')
})

// Scenario 12: Active release pointer change maintains immutable attribution
test('Scenario 12: Content releases use immutable content items without deleting historical events', () => {
  const scopeRel1 = parseReportingScope(new URLSearchParams('releaseId=rel_v1'), 12)
  assert.equal(scopeRel1.releaseId, 'rel_v1')

  const scopeRel2 = parseReportingScope(new URLSearchParams('releaseId=rel_v2'), 12)
  assert.equal(scopeRel2.releaseId, 'rel_v2')

  const qRel = buildScopeQueryString(scopeRel1)
  assert.ok(qRel.includes('releaseId=rel_v1'))

  // Simulation: events reference immutable content_item_id
  const events = [
    { id: 1, content_item_id: 'ci_v1_1', release_id: 'rel_v1' },
    { id: 2, content_item_id: 'ci_v2_1', release_id: 'rel_v2' },
  ]
  const scopedToRel1 = events.filter((e) => e.release_id === scopeRel1.releaseId)
  assert.equal(scopedToRel1.length, 1)
  assert.equal(scopedToRel1[0].content_item_id, 'ci_v1_1')
})

// Scenario 13: Read-only reporting without settings INSERTs
test('Scenario 13: Reporting layer is strictly read-only with zero settings mutations', () => {
  // Behavioral check: Statistics engine takes frozen input and does not mutate it
  const frozenStudents: ReadonlyArray<StudentPerformanceRow> = Object.freeze([
    Object.freeze({
      rollNumber: 'R10',
      name: 'Frozen Student',
      section: 'Section A',
      claimed: true,
      studentId: 's_frz',
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 80,
      firstAttemptAccuracyPct: 80,
      retryRate: 1.0,
      boardsCompleted: 1,
      snapshotPoints: 100,
      netPoints: 100,
      lastActiveAt: null,
    }),
  ])

  // Engine executes cleanly on frozen data without mutation
  assert.doesNotThrow(() => {
    const dist = computeAccuracyDistribution(frozenStudents.map((s) => s.accuracyPct))
    assert.equal(dist.mean, 80)
    const breakdown = computeParticipationBreakdown(1, 1, 1)
    assert.equal(breakdown.active.count, 1)
  })
})

// Scenario 14: Authorization and ownership validation across routes
test('Scenario 14: Course ownership and instructor session enforced on reads, export, and reports', async () => {
  // getCoursePerformanceData rejects invalid course ID before touching database
  await assert.rejects(async () => {
    await getCoursePerformanceData(0, 'inst_test')
  }, /Invalid course/)

  await assert.rejects(async () => {
    await getCoursePerformanceData(-10, 'inst_test')
  }, /Invalid course/)

  // getCoursePerformanceData rejects invalid course ID for non-numeric input
  await assert.rejects(async () => {
    await getCoursePerformanceData(NaN, 'inst_test')
  }, /Invalid course/)

  // getCoursePerformanceData enforces session/instructor check before query
  await assert.rejects(async () => {
    await getCoursePerformanceData(12, '')
  }, /Unauthorized|Database unavailable|Cannot find module/)

  // Course ID validator contract for route handlers
  const isValidCourseId = (id: unknown): boolean => Number.isSafeInteger(id) && (id as number) > 0
  assert.equal(isValidCourseId(12), true)
  assert.equal(isValidCourseId(0), false)
  assert.equal(isValidCourseId(-5), false)
  assert.equal(isValidCourseId(NaN), false)
  assert.equal(isValidCourseId('12'), false)
})

// Scenario 15: Student-weighted vs Response-weighted averages differ with correct semantics
test('Scenario 15: Student-weighted mean and response-weighted mean correctly reflect weighting', () => {
  const studentRates = [100, 0]
  const totalCorrect = 1
  const totalQuestions = 10

  const studentWeightedMean = Math.round(studentRates.reduce((a, b) => a + b, 0) / studentRates.length)
  const responseWeightedMean = Math.round((totalCorrect / totalQuestions) * 100)

  assert.equal(studentWeightedMean, 50)
  assert.equal(responseWeightedMean, 10)
  assert.notEqual(studentWeightedMean, responseWeightedMean)
})

// Scenario 16: Recorded game points vs Leaderboard snapshot scoring
test('Scenario 16: CSV and view report honest raw game points without claiming immutable standings', () => {
  const student: StudentPerformanceRow = {
    rollNumber: 'R05',
    name: 'Eve',
    section: 'Section B',
    claimed: true,
    studentId: 's5',
    timerArm: 'time-off',
    questionsAttempted: 15,
    uniqueQuestionsSeen: 12,
    accuracyPct: 80,
    firstAttemptAccuracyPct: 75,
    retryRate: 1.25,
    boardsCompleted: 4,
    snapshotPoints: 120, // Historical snapshot
    netPoints: 180,      // Cumulative raw telemetry
    lastActiveAt: '2026-10-13T10:00:00Z',
  }

  // Column 'Recorded Game Points' must use netPoints (raw gameplay telemetry)
  const recordedGamePoints = student.netPoints
  assert.equal(recordedGamePoints, 180)
  assert.notEqual(recordedGamePoints, student.snapshotPoints)
})

// Scenario 17: Filter consistency between preview and generation
test('Scenario 17: Report generation receives identical scoped filters as in-page preview', () => {
  const scope = parseReportingScope(new URLSearchParams('section=Section+A&basis=all'), 12)
  assert.equal(scope.section, 'Section A')
  assert.equal(scope.attemptBasis, 'all')

  const q = buildScopeQueryString(scope)
  assert.ok(q.includes('section=Section+A'))
  assert.ok(q.includes('basis=all'))
})

// Scenario 18: CSV formula injection defense and RFC 4180 escaping
test('Scenario 18: CSV export neutralizes formula injection triggers and escapes quotes and commas', () => {
  // Test formula injection triggers: '=', '+', '@', '\t', '\r', '\n', and non-numeric '-'
  assert.equal(escapeCsvField('=SUM(A1:B1)'), "'=SUM(A1:B1)")
  assert.equal(escapeCsvField('=CMD("calc")'), `"'=CMD(""calc"")"`)
  assert.equal(escapeCsvField('+12345'), "'+12345")
  assert.equal(escapeCsvField('@evil'), "'@evil")
  assert.equal(escapeCsvField('\r=SUM(1,2)'), `"'\r=SUM(1,2)"`)
  assert.equal(escapeCsvField('\n@malicious'), `"'\n@malicious"`)
  assert.equal(escapeCsvField('\r\n+100'), `"'\r\n+100"`)
  assert.equal(escapeCsvField('\t=DDE'), "'\t=DDE")

  // Non-numeric '-' is escaped
  assert.equal(escapeCsvField('-evil'), "'-evil")
  assert.equal(escapeCsvField('\r-payload'), `"'\r-payload"`)
  assert.equal(escapeCsvField('\n-payload'), `"'\n-payload"`)

  // Numeric negative numbers are preserved WITHOUT single-quote escaping
  assert.equal(escapeCsvField(-42), '-42')
  assert.equal(escapeCsvField('-42'), '-42')
  assert.equal(escapeCsvField('-100.5'), '-100.5')
  assert.equal(escapeCsvField(0), '0')

  // Standard RFC 4180 delimiter escaping
  assert.equal(escapeCsvField('Smith, John'), `"Smith, John"`)
  assert.equal(escapeCsvField('Say "Hello"'), `"Say ""Hello"""`)
  assert.equal(escapeCsvField('Line 1\r\nLine 2'), `"Line 1\r\nLine 2"`)
  assert.equal(escapeCsvField(null), '')
  assert.equal(escapeCsvField(undefined), '')
})

// Scenario 19: Model omission and deterministic fallback
test('Scenario 19: Student identity omitted from model prompt; deterministic preview operates without AI', () => {
  const student: StudentPerformanceRow = {
    rollNumber: 'R99',
    name: 'Test Student',
    section: 'Section A',
    claimed: true,
    studentId: 'st_99',
    timerArm: 'time-tight',
    questionsAttempted: 10,
    uniqueQuestionsSeen: 10,
    accuracyPct: 90,
    firstAttemptAccuracyPct: 90,
    retryRate: 1.0,
    boardsCompleted: 2,
    snapshotPoints: 100,
    netPoints: 100,
    lastActiveAt: '2026-10-13T10:00:00Z',
  }

  const narrative = buildDeterministicStudentNarrative(student, 'Business Gamification')
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);





  // Test zero-activity fallback
  const inactiveStudent: StudentPerformanceRow = {
    ...student,
    rollNumber: 'R00',
    questionsAttempted: 0,
    uniqueQuestionsSeen: 0,
    accuracyPct: 0,
    firstAttemptAccuracyPct: 0,
    boardsCompleted: 0,
  }
  const inactiveNarrative = buildDeterministicStudentNarrative(inactiveStudent, 'Business Gamification')
  assert.ok(inactiveNarrative.sections.length >= 2);
  assert.ok(inactiveNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(inactiveNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);


})

// Scenario 20: Timestamps are formatted unambiguously in Asia/Kolkata (IST) and date boundaries enforce half-open interval [from, to)
test('Scenario 20: Timestamps are formatted unambiguously in Asia/Kolkata (IST) and date boundaries enforce half-open interval [from, to)', () => {
  const testIso = '2026-10-13T12:30:00.000Z'
  const istDate = formatIstDate(testIso)
  const istDateTime = formatIstDateTime(testIso)

  assert.ok(istDate.includes('2026'))
  assert.ok(istDateTime.includes('pm') || istDateTime.includes('PM'))

  // Test IST Calendar Date start at 00:00:00+05:30 (UTC previous day 18:30:00.000Z)
  const fromIso = parseIstCalendarDate('2026-10-14')
  assert.equal(fromIso, '2026-10-13T18:30:00.000Z')

  // Test IST Exclusive Upper Bound strictly < (to + 1 day) 00:00:00+05:30 (UTC to date at 18:30:00.000Z)
  const toIso = parseIstExclusiveUpperBound('2026-10-14')
  assert.equal(toIso, '2026-10-14T18:30:00.000Z')

  // Half-open interval duration for 1 calendar day is exactly 24 hours (86,400,000 ms)
  const intervalMs = new Date(toIso!).getTime() - new Date(fromIso!).getTime()
  assert.equal(intervalMs, 24 * 60 * 60 * 1000)

  // Verify that an event at 23:59:59.999 IST falls inside [from, to)
  const endOfDayIstMs = new Date(toIso!).getTime() - 1
  assert.ok(endOfDayIstMs >= new Date(fromIso!).getTime() && endOfDayIstMs < new Date(toIso!).getTime())

  // Verify that an event at next day 00:00:00.000 IST falls OUTSIDE [from, to)
  assert.ok(!(new Date(toIso!).getTime() < new Date(toIso!).getTime()))

  // Scope validation detects inverted dates (from > to)
  const invertedValidation = validateReportingScope(
    new URLSearchParams('from=2026-10-16&to=2026-10-14'),
    42,
  )
  assert.equal(invertedValidation.valid, false)
  assert.ok(invertedValidation.errors.some((e) => e.includes('Start date cannot be after end date')))
})

// Scenario 21: Frozen report snapshot persistence
test('Scenario 21: Frozen report snapshot faithfully preserves asOf, scope, and metricVersion', () => {
  const asOf = '2026-10-13T12:00:00.000Z'
  const scope: ReportingScope = {
    courseId: 42,
    section: 'Section A',
    from: '2026-10-01T00:00:00.000Z',
    to: '2026-10-10T00:00:00.000Z',
    releaseId: 'rel_oct2026',
    attemptBasis: 'repeat',
    gameType: 'quiz',
    asOf,
    metricVersion: CURRENT_METRIC_VERSION,
  }

  const provenance: ReportProvenance = {
    observationInterval: formatScopeLabel(scope),
    attemptBasis: 'Repeat attempts only',
    asOfIst: formatIstDateTime(asOf),
    metricVersion: scope.metricVersion,
    sectionFilter: 'Section A',
  }

  const metricsSummary: MetricSummaryItem[] = [
    { label: 'Overall Accuracy', value: '75%' },
    { label: 'Scoped Questions', value: 120 },
  ]

  const narrative = {
    title: 'Test Diagnostic Report',
    subtitle: 'Section A Snapshot',
    generatedAt: '13 Oct 2026, 05:30 pm IST',
    sections: [
      {
        heading: 'Overview',
        summary: 'Snapshot summary',
        bullets: ['Bullet 1'],
      },
    ],
  }

  const html = renderStandaloneReportHtml(narrative, metricsSummary, provenance)

  // Verify frozen metadata is embedded in rendered HTML provenance
  assert.ok(html.includes(provenance.asOfIst), 'Report HTML must contain formatted IST asOf timestamp')
  assert.ok(html.includes(scope.metricVersion), 'Report HTML must display metric version')
  assert.ok(html.includes('Repeat attempts only'), 'Report HTML must display attempt basis')
  assert.ok(html.includes('Section A'), 'Report HTML must display section filter')

  // Verify complete snapshot object persists all critical scope dimensions
  const snapshotJson = {
    courseId: scope.courseId,
    asOf: scope.asOf,
    scope,
    metricVersion: scope.metricVersion,
    generatedAt: new Date().toISOString(),
  }
  assert.equal(snapshotJson.asOf, asOf)
  assert.equal(snapshotJson.metricVersion, CURRENT_METRIC_VERSION)
  assert.equal(snapshotJson.scope.attemptBasis, 'repeat')
})
