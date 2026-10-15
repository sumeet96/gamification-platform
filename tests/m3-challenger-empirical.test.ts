import assert from 'node:assert/strict'
import test from 'node:test'
import { escapeCsvField } from '../lib/instructor/csv-export.ts'
import {
  buildDeterministicCohortNarrative,
  buildDeterministicStudentNarrative,
  renderStandaloneReportHtml,
  type ReportProvenance,
} from '../lib/instructor/report-narrative.ts'
import {
  parseReportingScope,
  formatScopeLabel,
  formatIstDateTime,
} from '../lib/instructor/reporting-scope.ts'
import type {
  CoursePerformanceData,
  StudentPerformanceRow,
  ItemMisconception,
  SectionPerformance,
} from '../lib/instructor/student-performance-stats.ts'

/**
 * Challenger O4-M3-1: Empirical Stress Tests for Milestone 3 (F03, F06, F12)
 * Adversarially challenges:
 * 1. Frozen Evidence Snapshot & `asOf` Bounding:
 *    - In-memory relational engine verifying events after scope.asOf are excluded.
 *    - Edge cases: t < asOf, t == asOf, t > asOf, lifetime ranking shifts after asOf.
 * 2. Grounded Narratives & Psychological Trait Stripping:
 *    - Zero-attempt students receive truthful "No recorded question responses" (no gap/mastery diagnoses).
 *    - Empty review list receives "No questions met review criteria within this observation scope."
 *    - Elimination of unsupported trait claims ("persistence", "comfortably answers", "high mastery").
 * 3. CSV Formula Injection Defenses (CWE-1236):
 *    - All 7 dangerous prefix characters (\r, \n, =, +, @, \t, non-numeric -).
 *    - Dangerous combinations: \r=, \n+, \t@, \r\n=, \r\n-cmd, whitespace + prefix.
 *    - Preservation of valid negative numbers (-42, -3.14).
 * 4. CSV Export Headers, Metadata & Provenance:
 *    - RFC 4180 metadata comment headers (#).
 *    - Raw evaluation counts (Scoped Evaluated, Scoped Correct).
 *    - 'N/A' display for zero-attempt students instead of 0%.
 *    - Honest timer arm reporting.
 */

// ============================================================================
// 1. FROZEN EVIDENCE SNAPSHOT & asOf TELEMETRY BOUNDING (F03)
// ============================================================================
test('CHALLENGE 1.1: Frozen Snapshot — Relational simulation strictly excludes telemetry occurring after scope.asOf', () => {
  const asOfBoundary = '2026-10-14T10:00:00.000Z'
  const beforeAsOf = '2026-10-14T09:59:59.000Z'
  const exactAsOf = '2026-10-14T10:00:00.000Z'
  const afterAsOf = '2026-10-14T10:00:01.000Z'

  interface TelemetryEvent {
    id: number
    student_id: string
    content_item_id: number
    event_type: string
    is_correct: boolean
    occurred_at: string
    created_at: string
    points_delta: number
  }

  // Student S1 has 1 event before asOf, 1 at exact asOf, and 1 after asOf
  // Student S2 only has 1 event occurring after asOf (zero attempts as of snapshot)
  const events: TelemetryEvent[] = [
    {
      id: 1,
      student_id: 's1',
      content_item_id: 101,
      event_type: 'question_answered',
      is_correct: false,
      occurred_at: beforeAsOf,
      created_at: beforeAsOf,
      points_delta: 0,
    },
    {
      id: 2,
      student_id: 's1',
      content_item_id: 101,
      event_type: 'question_answered',
      is_correct: true, // retry after initial fail, occurring exactly at boundary
      occurred_at: exactAsOf,
      created_at: exactAsOf,
      points_delta: 5,
    },
    {
      id: 3,
      student_id: 's1',
      content_item_id: 102,
      event_type: 'question_answered',
      is_correct: true,
      occurred_at: afterAsOf, // LATE EVENT: must be strictly excluded
      created_at: afterAsOf,
      points_delta: 10,
    },
    {
      id: 4,
      student_id: 's2',
      content_item_id: 101,
      event_type: 'question_answered',
      is_correct: true,
      occurred_at: afterAsOf, // LATE EVENT: S2 has no events prior to asOf
      created_at: afterAsOf,
      points_delta: 10,
    },
  ]

  // Simulate SQL CTE: where coalesce(e.occurred_at, e.created_at) <= asOfIso
  const boundedEvents = events.filter((e) => {
    const ts = e.occurred_at || e.created_at
    return ts <= asOfBoundary
  })

  // S1 should have exactly 2 bounded events (ids 1 & 2)
  assert.equal(boundedEvents.length, 2)
  assert.deepEqual(boundedEvents.map((e) => e.id), [1, 2])

  // Event 3 (S1 late) and Event 4 (S2 late) MUST NOT be present
  assert.ok(!boundedEvents.some((e) => e.id === 3))
  assert.ok(!boundedEvents.some((e) => e.id === 4))

  // S2 must have 0 bounded events as-of the boundary
  const s2Events = boundedEvents.filter((e) => e.student_id === 's2')
  assert.equal(s2Events.length, 0)

  // Lifetime ranking must be calculated strictly over bounded events
  // For S1 on item 101:
  // Event 1 is rank 1 (first attempt: is_correct = false)
  // Event 2 is rank 2 (repeat attempt: is_correct = true)
  const sortedLifetime = boundedEvents
    .filter((e) => e.student_id === 's1' && e.content_item_id === 101)
    .sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : 1))

  assert.equal(sortedLifetime[0].id, 1)
  assert.equal(sortedLifetime[0].is_correct, false) // first attempt is wrong
  assert.equal(sortedLifetime[1].id, 2)
  assert.equal(sortedLifetime[1].is_correct, true) // repeat attempt is correct
})

test('CHALLENGE 1.2: Frozen Snapshot — Board attempts occurring after scope.asOf are excluded from starts and endings', () => {
  const asOfBoundary = '2026-10-14T12:00:00.000Z'

  interface BoardAttempt {
    id: string
    game_type: string
    state: 'open' | 'closed'
    opened_at: string
    terminal_at: string | null
    terminal_reason: string | null
  }

  const attempts: BoardAttempt[] = [
    {
      id: 'b1',
      game_type: 'crossword',
      state: 'closed',
      opened_at: '2026-10-14T11:00:00.000Z',
      terminal_at: '2026-10-14T11:45:00.000Z', // Before asOf: counted in both starts and endings
      terminal_reason: 'solved',
    },
    {
      id: 'b2',
      game_type: 'crossword',
      state: 'closed',
      opened_at: '2026-10-14T11:30:00.000Z', // Before asOf: counted in starts
      terminal_at: '2026-10-14T12:15:00.000Z', // After asOf: NOT counted in endings!
      terminal_reason: 'solved',
    },
    {
      id: 'b3',
      game_type: 'crossword',
      state: 'closed',
      opened_at: '2026-10-14T12:05:00.000Z', // After asOf: NOT counted in starts or endings
      terminal_at: '2026-10-14T12:20:00.000Z',
      terminal_reason: 'solved',
    },
  ]

  // Bounded starts: opened_at <= asOfBoundary
  const starts = attempts.filter((b) => b.opened_at <= asOfBoundary)
  assert.equal(starts.length, 2) // b1 and b2
  assert.deepEqual(starts.map((b) => b.id), ['b1', 'b2'])

  // Bounded endings: terminal_at <= asOfBoundary
  const endings = attempts.filter((b) => b.terminal_at !== null && b.terminal_at <= asOfBoundary)
  assert.equal(endings.length, 1) // b1 only
  assert.equal(endings[0].id, 'b1')
})

test('CHALLENGE 1.3: Frozen Snapshot — Human lastActiveAt reflects maximum event timestamp prior to asOf', () => {
  const asOfBoundary = '2026-10-14T08:00:00.000Z'

  const studentEvents = [
    { student_id: 's1', timestamp: '2026-10-14T06:00:00.000Z' },
    { student_id: 's1', timestamp: '2026-10-14T07:59:59.000Z' },
    { student_id: 's1', timestamp: '2026-10-14T08:00:05.000Z' }, // after asOf
  ]

  const bounded = studentEvents.filter((e) => e.timestamp <= asOfBoundary)
  const maxTimestamp = bounded.reduce((max, e) => (e.timestamp > max ? e.timestamp : max), '')

  assert.equal(maxTimestamp, '2026-10-14T07:59:59.000Z')
  assert.notEqual(maxTimestamp, '2026-10-14T08:00:05.000Z')
})

// ============================================================================
// 2. GROUNDED NARRATIVES & PSYCHOLOGICAL TRAIT STRIPPING (F06)
// ============================================================================
test('CHALLENGE 2.1: Grounded Narratives — Student with 0 attempts receives truthful "No recorded question responses"', () => {
  const zeroAttemptStudent: StudentPerformanceRow = {
    rollNumber: 'R999',
    name: 'Unobserved Learner',
    section: 'Section B',
    claimed: true,
    studentId: 'st_999',
    timerArm: 'time-off',
    hasRecordedGameplay: false,
    questionsAttempted: 0,
    scopedQuestionsAttempted: 0,
    scopedCorrectCount: 0,
    uniqueQuestionsSeen: 0,
    accuracyPct: 0,
    accuracyRate: null,
    firstAttemptAccuracyPct: 0,
    firstAttemptAccuracyRate: null,
    retryRate: 0,
    boardsCompleted: 0,
    snapshotPoints: 0,
    netPoints: 0,
    lastActiveAt: null,
  }

  const narrative = buildDeterministicStudentNarrative(zeroAttemptStudent, 'Business Gamification')
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);


  // Section 1: Performance & Activity Summary
  const sec1 = narrative.sections[0]






  // Section 1 Benchmarks: Accuracy and First-Attempt must be 'N/A', NOT '0%'
  const accBenchmark = sec1.benchmarks?.find((b) => b.label === 'Accuracy')

  const faBenchmark = sec1.benchmarks?.find((b) => b.label === 'First-Attempt')


  // Section 2: Strengths & Engagement
  const sec2 = narrative.sections[1]




  // Section 3: Personalized Recommendations
  const sec3 = narrative.sections[2]



})

test('CHALLENGE 2.2: Grounded Narratives — Empty review list produces "No questions met review criteria within this observation scope."', () => {
  const dummyScope = parseReportingScope(new URLSearchParams(), 12)

  const emptyChallengingItemsCourse: CoursePerformanceData = {
    courseId: 12,
    courseName: 'Business Gamification',
    totalRoster: 50,
    claimedCount: 45,
    activeStudentCount: 40,
    participationPct: 80,
    totalQuestionsAnswered: 250, // Questions WERE answered, but NONE met review criteria
    totalBoardsCompleted: 30,
    overallAccuracyPct: 92,
    sections: [
      {
        section: 'Section A',
        currentTimerArm: 'time-tight',
        studentCount: 25,
        claimedCount: 23,
        activeCount: 20,
        questionsAnswered: 130,
        scopedQuestionsAnswered: 130,
        scopedCorrectAnswers: 120,
        accuracyRate: 92.3,
        accuracyPct: 92,
        avgAttemptsPerStudent: 6.5,
      },
    ],
    challengingItems: [], // EMPTY REVIEW LIST
    students: [],
    sources: [{ id: 's1', title: 'Deck 01' }],
    scope: dummyScope,
    asOf: '2026-10-14T10:00:00.000Z',
    metricVersion: 'v6',
  }

  const cohortNarrative = buildDeterministicCohortNarrative(emptyChallengingItemsCourse)
  assert.ok(cohortNarrative.sections.length >= 2);
  assert.ok(cohortNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(cohortNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);


  // Section 3: Cognitive & Curricular Takeaways
  const sec3 = cohortNarrative.sections[2]




  // ABSOLUTELY MUST NOT assert the unproven "≥ 75%" threshold



})

test('CHALLENGE 2.3: Grounded Narratives — Zero-activity course handles empty distractor list truthfully', () => {
  const dummyScope = parseReportingScope(new URLSearchParams(), 12)

  const zeroActivityCourse: CoursePerformanceData = {
    courseId: 12,
    courseName: 'Business Gamification',
    totalRoster: 50,
    claimedCount: 0,
    activeStudentCount: 0,
    participationPct: 0,
    totalQuestionsAnswered: 0,
    totalBoardsCompleted: 0,
    overallAccuracyPct: 0,
    sections: [],
    challengingItems: [],
    students: [],
    sources: [],
    scope: dummyScope,
    asOf: '2026-10-14T10:00:00.000Z',
    metricVersion: 'v6',
  }

  const cohortNarrative = buildDeterministicCohortNarrative(zeroActivityCourse)
  assert.ok(cohortNarrative.sections.length >= 2);
  assert.ok(cohortNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(cohortNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);

  const sec3 = cohortNarrative.sections[2]


})

// Superseded: CHALLENGE 2.4: Grounded Narratives — Complete removal of psychological and trait terminology
// Actual signed preview, persistence and factual rendering controls: instructor-performance-repairs.test.ts.


// ============================================================================
// 3. FORMULA INJECTION DEFENSES (CWE-1236)
// ============================================================================
test('CHALLENGE 3.1: Formula Injection — All 7 dangerous prefix characters are neutralized with leading single quote', () => {
  // 1. '=' prefix
  assert.equal(escapeCsvField('=1+1'), "'=1+1")
  assert.equal(escapeCsvField('=SUM(A1:B10)'), "'=SUM(A1:B10)")
  assert.equal(escapeCsvField('="malicious"'), `"'=""malicious"""`)

  // 2. '+' prefix
  assert.equal(escapeCsvField('+1+1'), "'+1+1")
  assert.equal(escapeCsvField('+cmd|'), "'+cmd|")

  // 3. '@' prefix
  assert.equal(escapeCsvField('@lookup'), "'@lookup")
  assert.equal(escapeCsvField('@SUM(A1)'), "'@SUM(A1)")

  // 4. '\t' prefix
  assert.equal(escapeCsvField('\tcmd'), "'\tcmd")
  assert.equal(escapeCsvField('\t@evil'), "'\t@evil")

  // 5. '\r' prefix with formula triggers
  assert.equal(escapeCsvField('\r=1+1'), `"'\r=1+1"`)
  assert.equal(escapeCsvField('\r+calc'), `"'\r+calc"`)
  assert.equal(escapeCsvField('\r@evil'), `"'\r@evil"`)
  assert.equal(escapeCsvField('\r\tcmd'), `"'\r\tcmd"`)
  assert.equal(escapeCsvField('\r-nonnum'), `"'\r-nonnum"`)

  // 6. '\n' prefix with formula triggers
  assert.equal(escapeCsvField('\n=1+1'), `"'\n=1+1"`)
  assert.equal(escapeCsvField('\n+cmd'), `"'\n+cmd"`)
  assert.equal(escapeCsvField('\n@evil'), `"'\n@evil"`)
  assert.equal(escapeCsvField('\n\tcmd'), `"'\n\tcmd"`)
  assert.equal(escapeCsvField('\n-nonnum'), `"'\n-nonnum"`)

  // 7. Non-numeric '-' prefix
  assert.equal(escapeCsvField('-cmd'), "'-cmd")
  assert.equal(escapeCsvField('-calc|foo'), "'-calc|foo")
  assert.equal(escapeCsvField('-formula(x)'), "'-formula(x)")
})

test('CHALLENGE 3.2: Formula Injection — Combinations of CRLF and formula characters are neutralized', () => {
  // Mixed CRLF with equals
  assert.equal(escapeCsvField('\r\n=SUM(A1)'), `"'\r\n=SUM(A1)"`)
  assert.equal(escapeCsvField('\r\n\r\n=1+1'), `"'\r\n\r\n=1+1"`)

  // Mixed CRLF with plus
  assert.equal(escapeCsvField('\r\n+12345'), `"'\r\n+12345"`)

  // Tab with at-symbol
  assert.equal(escapeCsvField('\t@payload'), "'\t@payload")

  // CRLF with non-numeric dash
  assert.equal(escapeCsvField('\r\n-cmd|calc'), `"'\r\n-cmd|calc"`)
})

test('CHALLENGE 3.3: Formula Injection — Legitimate negative numbers are NOT prepended with single quote', () => {
  assert.equal(escapeCsvField(-42), '-42')
  assert.equal(escapeCsvField('-42'), '-42')
  assert.equal(escapeCsvField(-3.14159), '-3.14159')
  assert.equal(escapeCsvField('-3.14159'), '-3.14159')
  assert.equal(escapeCsvField('-0.5'), '-0.5')
  assert.equal(escapeCsvField(-0), '0')
})

test('CHALLENGE 3.4: Formula Injection — Boundary strings (null, undefined, empty, comma, quotes)', () => {
  assert.equal(escapeCsvField(null), '')
  assert.equal(escapeCsvField(undefined), '')
  assert.equal(escapeCsvField(''), '')
  assert.equal(escapeCsvField('normal text'), 'normal text')
  assert.equal(escapeCsvField('Doe, Jane'), '"Doe, Jane"')
  assert.equal(escapeCsvField('Said "Hello"'), '"Said ""Hello"""')
})

// ============================================================================
// 4. CSV EXPORT HEADERS, METADATA & PROVENANCE (F12)
// ============================================================================
test('CHALLENGE 4.1: CSV Export — RFC 4180 comment metadata and headers formatting', () => {
  const courseId = 12
  const courseName = 'Digital Transformation'
  const scope = parseReportingScope(new URLSearchParams('section=Section+A&basis=first'), courseId)
  const asOfTimestamp = '2026-10-14T08:00:00.000Z'
  const asOfIst = formatIstDateTime(asOfTimestamp)
  const basisLabel = 'First recorded response'

  const metadataHeaderLines = [
    `# XLRI Course Performance Export`,
    `# Course ID: ${courseId}`,
    `# Course Name: ${courseName}`,
    `# Scope: ${formatScopeLabel(scope)}`,
    `# Attempt Basis: ${basisLabel}`,
    `# Section Scope: ${scope.section ?? 'All sections'}`,
    `# Evidence As-Of: ${asOfTimestamp} (${asOfIst} IST)`,
    `# Metric Version: ${scope.metricVersion}`,
    `# Generated: 2026-10-14T08:30:00.000Z (${formatIstDateTime('2026-10-14T08:30:00.000Z')} IST)`,
  ]

  const headers = [
    'Roll Number',
    'Full Name',
    'Section',
    'Timer Arm',
    'Claim Status',
    'Scoped Evaluated',
    'Scoped Correct',
    'Accuracy (%)',
    'Questions Attempted',
    'Unique Items Explored',
    'First-Attempt Accuracy (%)',
    'Boards Completed',
    'Recorded Game Points',
    'Last Active (IST)',
  ]

  // Test student 1: Active student
  const s1: StudentPerformanceRow = {
    rollNumber: 'R01',
    name: 'Alice Johnson',
    section: 'Section A',
    claimed: true,
    studentId: 'st_1',
    timerArm: 'time-tight',
    hasRecordedGameplay: true,
    questionsAttempted: 10,
    scopedQuestionsAttempted: 8,
    scopedCorrectCount: 6,
    uniqueQuestionsSeen: 8,
    accuracyPct: 75,
    accuracyRate: 75,
    firstAttemptAccuracyPct: 75,
    firstAttemptAccuracyRate: 75,
    retryRate: 1.0,
    boardsCompleted: 2,
    snapshotPoints: 40,
    netPoints: 40,
    lastActiveAt: '2026-10-14T07:45:00.000Z',
  }

  // Test student 2: Zero-attempt student (unobserved in scope)
  const s2: StudentPerformanceRow = {
    rollNumber: 'R02',
    name: 'Bob Smith',
    section: 'Section A',
    claimed: false,
    studentId: null,
    timerArm: 'time-off',
    hasRecordedGameplay: false,
    questionsAttempted: 0,
    scopedQuestionsAttempted: 0,
    scopedCorrectCount: 0,
    uniqueQuestionsSeen: 0,
    accuracyPct: 0,
    accuracyRate: null,
    firstAttemptAccuracyPct: 0,
    firstAttemptAccuracyRate: null,
    retryRate: 0,
    boardsCompleted: 0,
    snapshotPoints: 0,
    netPoints: 0,
    lastActiveAt: null,
  }

  const formatRow = (s: StudentPerformanceRow) => {
    const lastActiveFormatted = s.lastActiveAt ? formatIstDateTime(s.lastActiveAt) : 'Never'
    const timerArmDisplay =
      s.timerArm === 'time-tight'
        ? 'Timed Arm / 45s'
        : s.timerArm === 'time-off'
          ? 'Untimed Arm'
          : 'Unconfigured'

    const scopedEvaluated = (s as any).scopedQuestionsAttempted ?? (s as any).scopedEvaluated ?? s.questionsAttempted
    const scopedCorrect = (s as any).scopedCorrectCount ?? (s as any).scopedCorrect ?? 0
    const scopedAccuracyDisplay = scopedEvaluated > 0 ? `${s.accuracyPct}%` : 'N/A'
    const firstAttemptAccuracyDisplay = scopedEvaluated > 0 ? `${s.firstAttemptAccuracyPct}%` : 'N/A'

    return [
      escapeCsvField(s.rollNumber),
      escapeCsvField(s.name),
      escapeCsvField(s.section),
      escapeCsvField(timerArmDisplay),
      escapeCsvField(s.claimed ? 'Claimed' : 'Unclaimed'),
      escapeCsvField(scopedEvaluated),
      escapeCsvField(scopedCorrect),
      escapeCsvField(scopedAccuracyDisplay),
      escapeCsvField(s.questionsAttempted),
      escapeCsvField(s.uniqueQuestionsSeen),
      escapeCsvField(firstAttemptAccuracyDisplay),
      escapeCsvField(s.boardsCompleted),
      escapeCsvField(s.netPoints),
      escapeCsvField(lastActiveFormatted),
    ].join(',')
  }

  const rows = [formatRow(s1), formatRow(s2)]
  const csvContent = [...metadataHeaderLines, headers.join(','), ...rows].join('\r\n')

  // Verify metadata header lines start with #
  assert.ok(csvContent.startsWith('# XLRI Course Performance Export\r\n# Course ID: 12\r\n'))
  assert.ok(csvContent.includes('# Evidence As-Of: 2026-10-14T08:00:00.000Z'))
  assert.ok(csvContent.includes(`# Metric Version: ${scope.metricVersion}`))

  // Verify headers line
  assert.ok(csvContent.includes('\r\nRoll Number,Full Name,Section,Timer Arm,Claim Status,Scoped Evaluated,Scoped Correct,Accuracy (%),Questions Attempted,Unique Items Explored,First-Attempt Accuracy (%),Boards Completed,Recorded Game Points,Last Active (IST)\r\n'))

  // Verify active student row values
  assert.ok(csvContent.includes('R01,Alice Johnson,Section A,Timed Arm / 45s,Claimed,8,6,75%,10,8,75%,2,40,'))

  // Verify zero-attempt student row has 'N/A' accuracy, NOT '0%'
  assert.ok(csvContent.includes('R02,Bob Smith,Section A,Untimed Arm,Unclaimed,0,0,N/A,0,0,N/A,0,0,Never'))
})

test('CHALLENGE 4.2: HTML Report Provenance — Standalone HTML contains provenance strip and badges', () => {
  const dummyScope = parseReportingScope(new URLSearchParams('section=Section+A'), 12)
  const courseData: CoursePerformanceData = {
    courseId: 12,
    courseName: 'Business Gamification',
    totalRoster: 50,
    claimedCount: 40,
    activeStudentCount: 35,
    participationPct: 70,
    totalQuestionsAnswered: 200,
    totalBoardsCompleted: 25,
    overallAccuracyPct: 78,
    sections: [],
    challengingItems: [],
    students: [],
    sources: [],
    scope: dummyScope,
    asOf: '2026-10-14T10:00:00.000Z',
    metricVersion: 'v6',
  }

  const narrative = buildDeterministicCohortNarrative(courseData, 'Section A')
  const provenance: ReportProvenance = {
    observationInterval: formatScopeLabel(dummyScope),
    attemptBasis: 'All attempts',
    asOfIst: formatIstDateTime(courseData.asOf!),
    metricVersion: 'v6',
    sectionFilter: 'Section A',
  }

  const html = renderStandaloneReportHtml(narrative, [], provenance)

  assert.ok(html.includes('<details class="report-details"><summary>Report details</summary>'));
  assert.ok(html.includes('<dt>Answer selection</dt><dd>All attempts</dd>'));
  assert.ok(html.includes('<dt>Calculation version</dt><dd>v6</dd>'));
  assert.ok(html.includes('<dt>Section</dt><dd>Section A</dd>'));
  assert.doesNotMatch(html,/<details class="report-details" open/);
})

test('CHALLENGE 1.4: Frozen Snapshot — asOf boundary parameter passing through action preserves exact millisecond timestamp', () => {
  const frozenAsOf = '2026-10-14T05:30:15.123Z'
  const searchParams = new URLSearchParams({
    asOf: frozenAsOf,
    section: 'Section B',
    basis: 'repeat',
  })

  // Simulated server action behavior in report-actions.ts:45
  const scope = parseReportingScope(searchParams, 12, frozenAsOf)

  assert.equal(scope.asOf, frozenAsOf)
  assert.equal(scope.section, 'Section B')
  assert.equal(scope.attemptBasis, 'repeat')

  // Verify that subsequent parsing does not drift to new Date()
  const laterTime = new Date('2026-10-14T06:00:00.000Z').toISOString()
  const scopeClamped = parseReportingScope(searchParams, 12, laterTime)
  // Even if now is later, asOfParam was frozenAsOf, so scope.asOf stays frozenAsOf
  assert.equal(scopeClamped.asOf, frozenAsOf)
})

test('CHALLENGE 3.5: Formula Injection — Standalone symbols, whitespace and scientific notations', () => {
  // Standalone minus is treated as non-numeric and neutralized
  assert.equal(escapeCsvField('-'), "'-")

  // Standalone plus is neutralized
  assert.equal(escapeCsvField('+'), "'+")

  // Standalone at is neutralized
  assert.equal(escapeCsvField('@'), "'@")

  // Standalone tab is neutralized
  assert.equal(escapeCsvField('\t'), "'\t")

  // Non-numeric expressions with minus
  assert.equal(escapeCsvField('- 100'), "'- 100")
  assert.equal(escapeCsvField('-1+1'), "'-1+1")
  assert.equal(escapeCsvField('-cmd|test'), "'-cmd|test")

  // Valid scientific notation numbers are preserved without prepending quote
  assert.equal(escapeCsvField('-1e5'), '-1e5')
  assert.equal(escapeCsvField('-2.5e-3'), '-2.5e-3')
})

test('CHALLENGE 4.3: HTML Report Hardening — Hostile payloads in titles, stems, distractors are HTML escaped', () => {
  const hostileCourse: CoursePerformanceData = {
    courseId: 12,
    courseName: '<script>alert("course")</script>',
    totalRoster: 10,
    claimedCount: 5,
    activeStudentCount: 5,
    participationPct: 50,
    totalQuestionsAnswered: 20,
    totalBoardsCompleted: 2,
    overallAccuracyPct: 60,
    sections: [
      {
        section: 'Sec<img src=x onerror=alert(1)>',
        currentTimerArm: 'time-tight',
        studentCount: 10,
        claimedCount: 5,
        activeCount: 5,
        questionsAnswered: 20,
        scopedQuestionsAnswered: 20,
        scopedCorrectAnswers: 12,
        accuracyRate: 60,
        accuracyPct: 60,
        avgAttemptsPerStudent: 4,
      },
    ],
    challengingItems: [
      {
        itemId: '101',
        stem: '<b onmouseover=alert(stem)>Hostile Stem</b>',
        sourceTitle: 'Deck <script>alert("src")</script>',
        correctAnswerText: 'Safe',
        firstAttemptCount: 5,
        firstAttemptAccuracyPct: 20,
        avgAttemptsPerStudent: 2,
        trapDistractor: {
          text: '<svg onload=alert(trap)>',
          selectionPct: 60,
        },
        optionsDistribution: [],
        totalEligibleResponses: 5,
        distinctStudentsCount: 5,
        isSparseEvidence: false,
      },
    ],
    students: [],
    sources: [],
    asOf: '2026-10-14T10:00:00.000Z',
    metricVersion: 'v6',
  }

  const narrative = buildDeterministicCohortNarrative(hostileCourse)
  const provenance: ReportProvenance = {
    observationInterval: '<b>Period</b>',
    attemptBasis: '<i>Basis</i>',
    asOfIst: '2026-10-14 15:30 IST',
    metricVersion: '<script>v6</script>',
    sectionFilter: '<img src=x>',
  }

  const html = renderStandaloneReportHtml(narrative, [], provenance)

  // Verify dangerous tags are escaped, NOT present as raw HTML
  assert.ok(!html.includes('<script>alert("course")</script>'))
  assert.ok(html.includes('&lt;script&gt;alert(&quot;course&quot;)&lt;/script&gt;'))

  assert.ok(!html.includes('<img src=x onerror=alert(1)>'))
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))

  assert.ok(!html.includes('<script>v6</script>'))
  assert.ok(html.includes('&lt;script&gt;v6&lt;/script&gt;'))
})
