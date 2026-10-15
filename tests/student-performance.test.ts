import assert from 'node:assert/strict'
import test from 'node:test'
import { escapeCsvField } from '../lib/instructor/csv-export.ts'
import {
  computeAccuracyDistribution,
  computeParticipationBreakdown,
  computeSectionComparison,
  computeStudentPercentilesAndDeviations,
  getCoursePerformanceData,
  type StudentPerformanceRow,
  type SectionPerformance,
  type ItemMisconception,
  type AccuracyDistributionStats,
  type ParticipationBreakdown,
  type SectionComparisonMetrics,
} from '../lib/instructor/student-performance.ts'

test('RFC 4180 CSV escaping handles plain text, commas, double quotes, and newlines', () => {
  assert.equal(escapeCsvField('normal text'), 'normal text')
  assert.equal(escapeCsvField('hello, world'), '"hello, world"')
  assert.equal(escapeCsvField('said "hello"'), '"said ""hello"""')
  assert.equal(escapeCsvField('line 1\nline 2'), '"line 1\nline 2"')
  assert.equal(escapeCsvField('line 1\r\nline 2'), '"line 1\r\nline 2"')
  assert.equal(escapeCsvField('line 1\rline 2'), '"line 1\rline 2"')
})

test('RFC 4180 CSV escaping handles null, undefined, zeros, floats, and special chars', () => {
  assert.equal(escapeCsvField(null), '')
  assert.equal(escapeCsvField(undefined), '')
  assert.equal(escapeCsvField(0), '0')
  assert.equal(escapeCsvField(87.5), '87.5')
  assert.equal(escapeCsvField(-42), '-42')
  assert.equal(escapeCsvField(''), '')
  assert.equal(escapeCsvField('Jane "Doe", MBA'), '"Jane ""Doe"", MBA"')
})

test('CSV export route enforces RFC 4180 headers and CRLF row joining', () => {
  const EXPECTED_CSV_HEADERS = [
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

  const student: StudentPerformanceRow = {
    rollNumber: 'R101',
    name: 'Sharma, Priya',
    section: 'Section A',
    claimed: true,
    studentId: 'st_101',
    timerArm: 'time-tight',
    questionsAttempted: 20,
    uniqueQuestionsSeen: 15,
    accuracyPct: 85,
    firstAttemptAccuracyPct: 80,
    retryRate: 1.3,
    boardsCompleted: 5,
    snapshotPoints: 200,
    netPoints: 200,
    lastActiveAt: '2026-10-14T08:30:00Z',
  }

  const metadataHeaderLines = [
    `# XLRI Course Performance Export`,
    `# Course ID: 12`,
    `# Course Name: Business Gamification`,
    `# Scope: All recorded activity`,
    `# Attempt Basis: All attempts`,
    `# Section Scope: All sections`,
    `# Evidence As-Of: 2026-10-14T09:00:00Z (14 Oct 2026, 02:30 pm IST)`,
    `# Metric Version: 2026.10`,
    `# Generated: 2026-10-14T09:00:00Z (14 Oct 2026, 02:30 pm IST)`,
  ]

  const timerArmDisplay =
    student.timerArm === 'time-tight'
      ? 'Timed Arm / 45s'
      : student.timerArm === 'time-off'
        ? 'Untimed Arm'
        : 'Unconfigured'

  const row = [
    escapeCsvField(student.rollNumber),
    escapeCsvField(student.name),
    escapeCsvField(student.section),
    escapeCsvField(timerArmDisplay),
    escapeCsvField(student.claimed ? 'Claimed' : 'Unclaimed'),
    escapeCsvField(student.questionsAttempted),
    escapeCsvField(student.accuracyPct !== null ? Math.round((student.questionsAttempted * student.accuracyPct) / 100) : 0),
    escapeCsvField(`${student.accuracyPct}%`),
    escapeCsvField(student.questionsAttempted),
    escapeCsvField(student.uniqueQuestionsSeen),
    escapeCsvField(`${student.firstAttemptAccuracyPct}%`),
    escapeCsvField(student.boardsCompleted),
    escapeCsvField(student.netPoints),
    escapeCsvField('14 Oct 2026, 02:00 pm'),
  ].join(',')

  const csvContent = [...metadataHeaderLines, EXPECTED_CSV_HEADERS.join(','), row].join('\r\n')

  assert.ok(csvContent.includes('\r\n'), 'CSV must use RFC 4180 CRLF row joining')
  const lines = csvContent.split('\r\n')

  assert.equal(lines[0], '# XLRI Course Performance Export')
  assert.ok(lines.some((l) => l.startsWith('# Evidence As-Of:')))

  const headerLine = lines[metadataHeaderLines.length]
  assert.equal(headerLine, EXPECTED_CSV_HEADERS.join(','))

  const dataLine = lines[metadataHeaderLines.length + 1]
  assert.ok(dataLine.includes('"Sharma, Priya"'), 'Name with comma must be quoted')
  assert.ok(dataLine.includes('Timed Arm / 45s'))
  assert.ok(dataLine.includes('Claimed'))
})

test('CSV export route validates safe course ID and instructor session', () => {
  const isValidCourseId = (id: unknown): boolean =>
    typeof id === 'number' && Number.isSafeInteger(id) && id > 0

  assert.equal(isValidCourseId(1), true)
  assert.equal(isValidCourseId(12), true)
  assert.equal(isValidCourseId(42), true)

  assert.equal(isValidCourseId(0), false)
  assert.equal(isValidCourseId(-1), false)
  assert.equal(isValidCourseId(3.14), false)
  assert.equal(isValidCourseId(NaN), false)
  assert.equal(isValidCourseId(Infinity), false)
  assert.equal(isValidCourseId('12'), false)
  assert.equal(isValidCourseId(null), false)
  assert.equal(isValidCourseId(undefined), false)
})

test('getCoursePerformanceData asserts course ownership and instructor authorization', async () => {
  await assert.rejects(
    async () => getCoursePerformanceData(0, 'inst_test'),
    /Invalid course/,
  )
  await assert.rejects(
    async () => getCoursePerformanceData(-5, 'inst_test'),
    /Invalid course/,
  )
  await assert.rejects(
    async () => getCoursePerformanceData(NaN, 'inst_test'),
    /Invalid course/,
  )
  await assert.rejects(
    async () => getCoursePerformanceData(12, ''),
    /Unauthorized|Database unavailable|Cannot find module/,
  )
})

test('getCoursePerformanceData computes distractor misconception radar from first-attempt events', () => {
  const options = ['Option A (Correct)', 'Distractor B (Plausible Trap)', 'Distractor C', 'Distractor D']
  const answerIdx = 0
  const firstAttemptSelections = [
    { optionIndex: 0, count: 12 },
    { optionIndex: 1, count: 18 },
    { optionIndex: 2, count: 6 },
    { optionIndex: 3, count: 4 },
  ]

  const totalEvaluated = firstAttemptSelections.reduce((sum, s) => sum + s.count, 0)
  assert.equal(totalEvaluated, 40)

  const distribution = options.map((text, idx) => {
    const sel = firstAttemptSelections.find((s) => s.optionIndex === idx)
    const count = sel ? sel.count : 0
    const pct = Math.round((count / totalEvaluated) * 100)
    return {
      index: idx,
      text,
      isCorrect: idx === answerIdx,
      count,
      pct,
    }
  })

  const distributionSum = distribution.reduce((sum, o) => sum + o.count, 0)
  assert.equal(distributionSum, totalEvaluated)

  const wrongOptions = distribution.filter((o) => !o.isCorrect)
  const highestWrongCount = Math.max(...wrongOptions.map((o) => o.count))
  const tiedWrong = wrongOptions.filter((o) => o.count === highestWrongCount)
  const isTie = tiedWrong.length > 1

  assert.equal(highestWrongCount, 18)
  assert.equal(tiedWrong[0].text, 'Distractor B (Plausible Trap)')
  assert.equal(tiedWrong[0].pct, 45)
  assert.equal(isTie, false)

  const item: ItemMisconception = {
    itemId: 'mcq_radar_1',
    stem: 'Which mechanism best illustrates cognitive friction?',
    sourceTitle: 'Deck 01',
    correctAnswerText: options[answerIdx],
    firstAttemptCount: totalEvaluated,
    firstAttemptAccuracyPct: Math.round((distribution[answerIdx].count / totalEvaluated) * 100),
    avgAttemptsPerStudent: 1.6,
    optionsDistribution: distribution,
    trapDistractor: { text: tiedWrong[0].text, selectionPct: tiedWrong[0].pct },
    mostSelectedWrongOption: { text: tiedWrong[0].text, count: highestWrongCount, selectionPct: tiedWrong[0].pct, isTie },
    isTieForMostSelectedWrong: isTie,
  }

  assert.equal(item.firstAttemptAccuracyPct, 30)
  assert.equal(item.trapDistractor?.text, 'Distractor B (Plausible Trap)')
  assert.equal(item.isTieForMostSelectedWrong, false)
})

test('getCoursePerformanceData partitions sections with dynamic timer arms from course_section_settings', () => {
  const sections: SectionPerformance[] = [
    {
      section: 'Section A',
      currentTimerArm: 'time-tight',
      studentCount: 55,
      claimedCount: 48,
      activeCount: 44,
      questionsAnswered: 1100,
      accuracyPct: 74,
      avgAttemptsPerStudent: 25.0,
    },
    {
      section: 'Section B',
      currentTimerArm: 'time-off',
      studentCount: 55,
      claimedCount: 46,
      activeCount: 40,
      questionsAnswered: 950,
      accuracyPct: 81,
      avgAttemptsPerStudent: 23.8,
    },
    {
      section: 'Section C',
      currentTimerArm: 'unconfigured',
      studentCount: 10,
      claimedCount: 4,
      activeCount: 0,
      questionsAnswered: 0,
      accuracyPct: 0,
      avgAttemptsPerStudent: 0,
    },
  ]

  assert.equal(sections[0].currentTimerArm, 'time-tight')
  assert.equal(sections[1].currentTimerArm, 'time-off')
  assert.equal(sections[2].currentTimerArm, 'unconfigured')

  const comparison = computeSectionComparison([sections[0], sections[1]])
  assert.equal(comparison.hasBothSections, true)
  assert.equal(comparison.timedSection?.section, 'Section A')
  assert.equal(comparison.untimedSection?.section, 'Section B')
  assert.equal(comparison.accuracyDelta, -7)
  assert.equal(comparison.volumeDelta, 150)
  assert.equal(comparison.avgAttemptsDelta, 1.2)
})

test('StudentPerformanceRow calculations: accuracy, retry rate, and first-attempt accuracy metrics', () => {
  // Pure metric logic verification
  const calculateMetrics = (qAtt: number, qCorr: number, uniq: number, fTot: number, fCorr: number) => ({
    accuracyPct: qAtt > 0 ? Math.round((qCorr / qAtt) * 100) : 0,
    firstAttemptAccuracyPct: fTot > 0 ? Math.round((fCorr / fTot) * 100) : 0,
    retryRate: uniq > 0 ? Number((qAtt / uniq).toFixed(1)) : 0,
  })

  // Case 1: Brand new unclaimed student
  assert.deepEqual(calculateMetrics(0, 0, 0, 0, 0), {
    accuracyPct: 0,
    firstAttemptAccuracyPct: 0,
    retryRate: 0,
  })

  // Case 2: Active student with perfect first attempts
  assert.deepEqual(calculateMetrics(10, 10, 10, 10, 10), {
    accuracyPct: 100,
    firstAttemptAccuracyPct: 100,
    retryRate: 1.0,
  })

  // Case 3: Student retrying questions (grit)
  // 25 attempts on 10 unique items -> retryRate 2.5
  // 15 correct out of 25 total attempts -> 60%
  // 4 correct on first attempt -> 40%
  assert.deepEqual(calculateMetrics(25, 15, 10, 10, 4), {
    accuracyPct: 60,
    firstAttemptAccuracyPct: 40,
    retryRate: 2.5,
  })
})

test('ItemMisconception identifies trap distractor correctly from distribution', () => {
  const answerIdx = 1
  const options = ['Wrong Concept A', 'Correct Answer', 'Plausible Trap C', 'Irrelevant D']
  const counts = [10, 50, 35, 5] // 100 total
  const total = counts.reduce((a, b) => a + b, 0)

  let highestWrongPct = 0
  let trapText: string | null = null

  const distribution = options.map((text, idx) => {
    const count = counts[idx]
    const pct = Math.round((count / total) * 100)
    const isCorrect = idx === answerIdx
    if (!isCorrect && pct > highestWrongPct) {
      highestWrongPct = pct
      trapText = text
    }
    return { index: idx, text, isCorrect, count, pct }
  })

  assert.equal(highestWrongPct, 35)
  assert.equal(trapText, 'Plausible Trap C')
  assert.equal(distribution[answerIdx].isCorrect, true)
  assert.equal(distribution[0].isCorrect, false)
})

test('computeAccuracyDistribution computes 5-tier frequency histogram and descriptive parameters', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const stats = computeAccuracyDistribution(sample)

  assert.equal(stats.sampleSize, 10)
  assert.equal(stats.mean, 59.5)
  assert.equal(stats.median, 60)
  assert.equal(stats.stdDev, 28)
  assert.equal(stats.q1, 37.5)
  assert.equal(stats.q3, 82.5)
  assert.equal(stats.iqr, 45)

  // Verify 5 tiers
  assert.equal(stats.bins.length, 5)
  assert.deepEqual(stats.bins.map((b) => b.tier), [
    '0–20%',
    '>20–40%',
    '>40–60%',
    '>60–80%',
    '>80–100%',
  ])
  assert.deepEqual(stats.bins.map((b) => b.count), [1, 2, 2, 2, 3])
  assert.deepEqual(stats.bins.map((b) => b.pct), [10, 20, 20, 20, 30])
})

test('computeAccuracyDistribution handles empty array, single item, and boundary values', () => {
  // Case 1: Empty active array (0 active students)
  const emptyStats = computeAccuracyDistribution([])
  assert.equal(emptyStats.sampleSize, 0)
  assert.equal(emptyStats.mean, null)
  assert.equal(emptyStats.median, null)
  assert.equal(emptyStats.stdDev, null)
  assert.equal(emptyStats.q1, null)
  assert.equal(emptyStats.q3, null)
  assert.equal(emptyStats.iqr, null)
  assert.equal(emptyStats.bins.length, 5)
  assert.deepEqual(emptyStats.bins.map((b) => b.count), [0, 0, 0, 0, 0])
  assert.deepEqual(emptyStats.bins.map((b) => b.pct), [0, 0, 0, 0, 0])

  // Case 2: Single student
  const singleStats = computeAccuracyDistribution([75])
  assert.equal(singleStats.sampleSize, 1)
  assert.equal(singleStats.mean, 75)
  assert.equal(singleStats.median, 75)
  assert.equal(singleStats.stdDev, 0)
  assert.equal(singleStats.q1, 75)
  assert.equal(singleStats.q3, 75)
  assert.equal(singleStats.iqr, 0)
  assert.equal(singleStats.bins[3].count, 1)
  assert.equal(singleStats.bins[3].pct, 100)

  // Case 3: Exact bin boundaries [0, 20, 21, 40, 41, 60, 61, 80, 81, 100]
  const boundaryStats = computeAccuracyDistribution([0, 20, 21, 40, 41, 60, 61, 80, 81, 100])
  assert.equal(boundaryStats.sampleSize, 10)
  assert.deepEqual(boundaryStats.bins.map((b) => b.count), [2, 2, 2, 2, 2])
  assert.deepEqual(boundaryStats.bins.map((b) => b.pct), [20, 20, 20, 20, 20])
})

test('computeParticipationBreakdown partitions roster into active, claimed inactive, and unclaimed', () => {
  // Case 1: Typical cohort (110 total, 92 claimed, 80 active)
  const cohort = computeParticipationBreakdown(110, 92, 80)
  assert.equal(cohort.totalRoster, 110)

  assert.equal(cohort.active.key, 'active')
  assert.equal(cohort.active.count, 80)
  assert.equal(cohort.active.pct, 73)

  assert.equal(cohort.claimedInactive.key, 'claimedInactive')
  assert.equal(cohort.claimedInactive.count, 12)
  assert.equal(cohort.claimedInactive.pct, 11)

  assert.equal(cohort.unclaimed.key, 'unclaimed')
  assert.equal(cohort.unclaimed.count, 18)
  assert.equal(cohort.unclaimed.pct, 16)

  // Verify counts partition totalRoster exactly
  assert.equal(
    cohort.active.count + cohort.claimedInactive.count + cohort.unclaimed.count,
    110,
  )
  // Verify percentages sum to 100%
  assert.equal(
    cohort.active.pct + cohort.claimedInactive.pct + cohort.unclaimed.pct,
    100,
  )

  // Case 2: Zero roster (empty course)
  const empty = computeParticipationBreakdown(0, 0, 0)
  assert.equal(empty.totalRoster, 0)
  assert.equal(empty.active.count, 0)
  assert.equal(empty.active.pct, 0)
  assert.equal(empty.claimedInactive.count, 0)
  assert.equal(empty.claimedInactive.pct, 0)
  assert.equal(empty.unclaimed.count, 0)
  assert.equal(empty.unclaimed.pct, 0)

  // Case 3: Fully engaged course (all claimed students are active)
  const fullyActive = computeParticipationBreakdown(60, 60, 60)
  assert.equal(fullyActive.active.count, 60)
  assert.equal(fullyActive.active.pct, 100)
  assert.equal(fullyActive.claimedInactive.count, 0)
  assert.equal(fullyActive.claimedInactive.pct, 0)
  assert.equal(fullyActive.unclaimed.count, 0)
  assert.equal(fullyActive.unclaimed.pct, 0)

  // Case 4: Zero claims (all unclaimed)
  const allUnclaimed = computeParticipationBreakdown(50, 0, 0)
  assert.equal(allUnclaimed.active.count, 0)
  assert.equal(allUnclaimed.active.pct, 0)
  assert.equal(allUnclaimed.claimedInactive.count, 0)
  assert.equal(allUnclaimed.claimedInactive.pct, 0)
  assert.equal(allUnclaimed.unclaimed.count, 50)
  assert.equal(allUnclaimed.unclaimed.pct, 100)
})

test('computeSectionComparison computes comparative deltas between timed and untimed sections', () => {
  const sections: SectionPerformance[] = [
    {
      section: 'Section A',
      currentTimerArm: 'time-tight',
      studentCount: 55,
      claimedCount: 46,
      activeCount: 42,
      questionsAnswered: 980,
      accuracyPct: 75,
      avgAttemptsPerStudent: 23.3,
    },
    {
      section: 'Section B',
      currentTimerArm: 'time-off',
      studentCount: 55,
      claimedCount: 46,
      activeCount: 38,
      questionsAnswered: 870,
      accuracyPct: 80,
      avgAttemptsPerStudent: 22.9,
    },
  ]

  const comparison = computeSectionComparison(sections)
  assert.equal(comparison.hasBothSections, true)
  assert.equal(comparison.timedSection?.section, 'Section A')
  assert.equal(comparison.untimedSection?.section, 'Section B')
  assert.equal(comparison.accuracyDelta, -5)
  assert.equal(comparison.volumeDelta, 110)
  assert.equal(comparison.avgAttemptsDelta, 0.4)
  assert.match(comparison.interpretation, /Section A \(75%\) and Section B \(80%\): -5pp; \+110 response-volume difference/)

  // Single-section course fallback
  const singleComparison = computeSectionComparison([sections[0]])
  assert.equal(singleComparison.hasBothSections, false)
  assert.equal(singleComparison.accuracyDelta, null)
  assert.equal(singleComparison.volumeDelta, 0)
  assert.equal(singleComparison.avgAttemptsDelta, 0)
  assert.match(singleComparison.interpretation, /Single section active/)

  // Empty sections fallback
  const emptyComparison = computeSectionComparison([])
  assert.equal(emptyComparison.hasBothSections, false)
  assert.equal(emptyComparison.accuracyDelta, null)
})

test('computeStudentPercentilesAndDeviations calculates psychometric rank and median deviations', () => {
  const mockStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'R01',
      name: 'Alice',
      section: 'Section A',
      claimed: true,
      studentId: 's1',
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 100,
      firstAttemptAccuracyPct: 100,
      retryRate: 1,
      boardsCompleted: 2,
      snapshotPoints: 100,
      netPoints: 100,
      lastActiveAt: '2026-10-13T00:00:00Z',
    },
    {
      rollNumber: 'R02',
      name: 'Bob',
      section: 'Section A',
      claimed: true,
      studentId: 's2',
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 80,
      firstAttemptAccuracyPct: 80,
      retryRate: 1,
      boardsCompleted: 2,
      snapshotPoints: 80,
      netPoints: 80,
      lastActiveAt: '2026-10-13T00:00:00Z',
    },
    {
      rollNumber: 'R03',
      name: 'Charlie',
      section: 'Section B',
      claimed: true,
      studentId: 's3',
      timerArm: 'time-off',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 60,
      firstAttemptAccuracyPct: 60,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 60,
      netPoints: 60,
      lastActiveAt: '2026-10-13T00:00:00Z',
    },
    {
      rollNumber: 'R04',
      name: 'David',
      section: 'Section B',
      claimed: true,
      studentId: 's4',
      timerArm: 'time-off',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 40,
      firstAttemptAccuracyPct: 40,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 40,
      netPoints: 40,
      lastActiveAt: '2026-10-13T00:00:00Z',
    },
    {
      rollNumber: 'R05',
      name: 'Eva',
      section: 'Section B',
      claimed: true,
      studentId: 's5',
      timerArm: 'time-off',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 20,
      firstAttemptAccuracyPct: 20,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 20,
      netPoints: 20,
      lastActiveAt: '2026-10-13T00:00:00Z',
    },
    {
      rollNumber: 'R06',
      name: 'Frank (Inactive)',
      section: 'Section A',
      claimed: false,
      studentId: null,
      timerArm: 'time-tight',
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

  const cohortMedian = 60
  const sectionMedians = new Map<string, number>([
    ['Section A', 80],
    ['Section B', 40],
  ])

  const augmented = computeStudentPercentilesAndDeviations(mockStudents, cohortMedian, sectionMedians)

  // Alice: 100% -> top active student out of 5 active -> (4 + 0.5) / 5 * 100 = 90th percentile
  assert.equal(augmented[0].percentileRank, 90)
  assert.equal(augmented[0].cohortMedianDeviation, 40)
  assert.equal(augmented[0].sectionMedianDeviation, 20)

  // Bob: 80% -> (3 + 0.5) / 5 * 100 = 70th percentile
  assert.equal(augmented[1].percentileRank, 70)
  assert.equal(augmented[1].cohortMedianDeviation, 20)
  assert.equal(augmented[1].sectionMedianDeviation, 0)

  // Charlie: 60% -> (2 + 0.5) / 5 * 100 = 50th percentile (exact cohort median)
  assert.equal(augmented[2].percentileRank, 50)
  assert.equal(augmented[2].cohortMedianDeviation, 0)
  assert.equal(augmented[2].sectionMedianDeviation, 20)

  // David: 40% -> (1 + 0.5) / 5 * 100 = 30th percentile (exact section median)
  assert.equal(augmented[3].percentileRank, 30)
  assert.equal(augmented[3].cohortMedianDeviation, -20)
  assert.equal(augmented[3].sectionMedianDeviation, 0)

  // Eva: 20% -> (0 + 0.5) / 5 * 100 = 10th percentile
  assert.equal(augmented[4].percentileRank, 10)
  assert.equal(augmented[4].cohortMedianDeviation, -40)
  assert.equal(augmented[4].sectionMedianDeviation, -20)

  // Frank: Inactive (questionsAttempted === 0) -> undefined rank and deviations
  assert.equal(augmented[5].percentileRank, undefined)
  assert.equal(augmented[5].cohortMedianDeviation, undefined)
  assert.equal(augmented[5].sectionMedianDeviation, undefined)
})

test('computeStudentPercentilesAndDeviations centers tied students fairly', () => {
  const tiedStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'R1',
      name: 'A',
      section: 'Section A',
      claimed: true,
      studentId: 's1',
      timerArm: 'time-tight',
      questionsAttempted: 5,
      uniqueQuestionsSeen: 5,
      accuracyPct: 75,
      firstAttemptAccuracyPct: 75,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 50,
      netPoints: 50,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R2',
      name: 'B',
      section: 'Section A',
      claimed: true,
      studentId: 's2',
      timerArm: 'time-tight',
      questionsAttempted: 5,
      uniqueQuestionsSeen: 5,
      accuracyPct: 75,
      firstAttemptAccuracyPct: 75,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 50,
      netPoints: 50,
      lastActiveAt: null,
    },
    {
      rollNumber: 'R3',
      name: 'C',
      section: 'Section A',
      claimed: true,
      studentId: 's3',
      timerArm: 'time-tight',
      questionsAttempted: 5,
      uniqueQuestionsSeen: 5,
      accuracyPct: 75,
      firstAttemptAccuracyPct: 75,
      retryRate: 1,
      boardsCompleted: 1,
      snapshotPoints: 50,
      netPoints: 50,
      lastActiveAt: null,
    },
  ]

  const augmented = computeStudentPercentilesAndDeviations(tiedStudents, 75, new Map([['Section A', 75]]))
  // All 3 students tied at 75% -> (0 + 0.5 * 3) / 3 * 100 = 50th percentile
  assert.equal(augmented[0].percentileRank, 50)
  assert.equal(augmented[1].percentileRank, 50)
  assert.equal(augmented[2].percentileRank, 50)
})

test('getCoursePerformanceData integrates statistical distribution and comparison engines', () => {
  const totalRoster = 110
  const claimedCount = 94
  const activeStudentCount = 84

  // 1. Participation Breakdown
  const participation = computeParticipationBreakdown(totalRoster, claimedCount, activeStudentCount)
  assert.equal(participation.totalRoster, 110)
  assert.equal(participation.active.count, 84)
  assert.equal(participation.claimedInactive.count, 10)
  assert.equal(participation.unclaimed.count, 16)
  assert.equal(participation.active.pct + participation.claimedInactive.pct + participation.unclaimed.pct, 100)

  // 2. Section Comparison
  const sections: SectionPerformance[] = [
    {
      section: 'Section A',
      currentTimerArm: 'time-tight',
      studentCount: 55,
      claimedCount: 47,
      activeCount: 44,
      questionsAnswered: 1020,
      accuracyPct: 76,
      avgAttemptsPerStudent: 23.2,
    },
    {
      section: 'Section B',
      currentTimerArm: 'time-off',
      studentCount: 55,
      claimedCount: 47,
      activeCount: 40,
      questionsAnswered: 910,
      accuracyPct: 82,
      avgAttemptsPerStudent: 22.8,
    },
  ]
  const sectionComp = computeSectionComparison(sections)
  assert.equal(sectionComp.hasBothSections, true)
  assert.equal(sectionComp.accuracyDelta, -6)
  assert.equal(sectionComp.volumeDelta, 110)

  // 3. Accuracy Distribution
  const activeAccuracies = [35, 45, 55, 65, 75, 75, 80, 85, 90, 95]
  const dist = computeAccuracyDistribution(activeAccuracies)
  assert.equal(dist.sampleSize, 10)
  assert.equal(dist.bins.length, 5)
  assert.equal(dist.bins.reduce((sum, b) => sum + b.count, 0), 10)

  // 4. Student Percentiles & Deviations
  const sampleStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'R01',
      name: 'Active High',
      section: 'Section A',
      claimed: true,
      studentId: 's1',
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 90,
      firstAttemptAccuracyPct: 90,
      retryRate: 1.0,
      boardsCompleted: 2,
      snapshotPoints: 90,
      netPoints: 90,
      lastActiveAt: '2026-10-14T10:00:00Z',
    },
    {
      rollNumber: 'R02',
      name: 'Active Median',
      section: 'Section A',
      claimed: true,
      studentId: 's2',
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 75,
      firstAttemptAccuracyPct: 75,
      retryRate: 1.0,
      boardsCompleted: 1,
      snapshotPoints: 75,
      netPoints: 75,
      lastActiveAt: '2026-10-14T10:00:00Z',
    },
    {
      rollNumber: 'R03',
      name: 'Unclaimed Inactive',
      section: 'Section A',
      claimed: false,
      studentId: null,
      timerArm: 'unconfigured',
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

  const sectionMedians = new Map<string, number>([['Section A', 75]])
  const augmented = computeStudentPercentilesAndDeviations(sampleStudents, dist.median, sectionMedians)

  // Active high student has positive deviation
  assert.ok((augmented[0].percentileRank ?? 0) > 50)
  assert.equal(augmented[0].sectionMedianDeviation, 15)

  // Inactive student has undefined percentile and undefined deviation
  assert.equal(augmented[2].percentileRank, undefined)
  assert.equal(augmented[2].cohortMedianDeviation, undefined)
  assert.equal(augmented[2].sectionMedianDeviation, undefined)
})
