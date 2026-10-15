import type { ReportingScope } from './reporting-scope'

export type TimerArmSetting = 'time-tight' | 'time-off' | 'unconfigured' | 'unknown'

export interface SectionPerformance {
  section: string
  currentTimerArm: TimerArmSetting
  studentCount: number
  claimedCount: number
  activeCount: number
  questionsAnswered: number
  accuracyPct: number | null
  avgAttemptsPerStudent: number
  scopedQuestionsAnswered?: number
  scopedCorrectAnswers?: number
  accuracyRate?: number | null
  humanActiveCount?: number
  recordedExposure?: { timed: number; untimed: number; unknown: number }
}

export interface ItemOptionDistribution {
  index: number
  text: string
  isCorrect: boolean
  count: number
  pct: number
}

export interface ItemMisconception {
  itemId: string
  stem: string
  sourceTitle: string
  correctAnswerText: string
  firstAttemptCount: number
  firstAttemptAccuracyPct: number
  avgAttemptsPerStudent: number
  // Backward compatible trapDistractor field
  trapDistractor: {
    text: string
    selectionPct: number
  } | null
  // Factual non-judgmental choice analysis (R05, R14)
  mostSelectedWrongOption?: {
    text: string
    selectionPct: number
    count: number
    isTie: boolean
  } | null
  isTieForMostSelectedWrong?: boolean
  optionsDistribution: ItemOptionDistribution[]
  totalEligibleResponses?: number
  distinctStudentsCount?: number
  isSparseEvidence?: boolean
  unselectedCount?: number
  invalidOptionCount?: number
  keyedSelectionMarkedIncorrectCount?: number
  attemptBasis?: 'first' | 'repeat' | 'all'
  scopedAttemptCount?: number
  scopedAccuracyPct?: number | null
  unscoredCount?: number
  correctResponseCount?: number
}

export interface AccuracyBin {
  tier: string
  min: number
  max: number
  count: number
  pct: number
}

export interface AccuracyDistributionStats {
  bins: AccuracyBin[]
  mean: number | null
  median: number | null
  stdDev: number | null
  q1: number | null
  q3: number | null
  iqr: number | null
  sampleSize: number
  studentWeightedMean?: number | null
  responseWeightedMean?: number | null
}

export interface ParticipationCategory {
  key: 'active' | 'claimedInactive' | 'unclaimed'
  label: string
  count: number
  pct: number
}

export interface ParticipationBreakdown {
  totalRoster: number
  active: ParticipationCategory
  claimedInactive: ParticipationCategory
  unclaimed: ParticipationCategory
}

export interface SectionComparisonMetrics {
  hasBothSections: boolean
  timedSection: SectionPerformance | null
  untimedSection: SectionPerformance | null
  accuracyDelta: number | null
  volumeDelta: number
  avgAttemptsDelta: number
  interpretation: string
}

export interface StudentPerformanceRow {
  rollNumber: string
  name: string
  section: string
  claimed: boolean
  studentId: string | null
  timerArm: string
  hasRecordedGameplay?: boolean
  questionsAttempted: number
  uniqueQuestionsSeen: number
  accuracyPct: number | null
  firstAttemptAccuracyPct: number | null
  retryRate: number
  boardsCompleted: number
  snapshotPoints: number
  netPoints: number
  lastActiveAt: string | null
  percentileRank?: number
  cohortMedianDeviation?: number
  sectionMedianDeviation?: number
  scopedQuestionsAttempted?: number
  scopedCorrectCount?: number
  accuracyRate?: number | null
  firstAttemptAccuracyRate?: number | null
  firstAttemptCount?: number
  firstAttemptCorrectCount?: number
  scopedUnscoredCount?: number
  scopedSubmittedCount?: number
  scopedUniqueItemsCount?: number
  recordedExposure?: { timed: number; untimed: number; unknown: number }
  questionReview?: Array<{ itemId: string; question: string; source: string; correctAnswer: string;
    correct: number; answered: number; wrongChoices: Array<{ text: string; count: number }>;
    missingSelectionCount: number; invalidSelectionCount: number; keyedSelectionMarkedIncorrect: number }>
  questionReviewAvailable?: boolean
  missedQuestionCount?: number
}

export interface GameOutcomeSummary {
  gameType: string
  displayName: string
  startedCount: number
  humanMovesCount: number
  solvedCount: number
  unsolvedCount: number
  expiredCount: number
  isAvailable: boolean
  openCount?: number
  interactionEventCount?: number
  unscoredCount?: number
  unknownReleaseCount?: number
}

export interface DailyActivityPoint {
  date: string // YYYY-MM-DD in Asia/Kolkata
  activeStudents: number
  questionsAnswered: number
  boardsEnded: number
}

export interface CoursePerformanceData {
  courseId: number
  courseName: string
  totalRoster: number
  claimedCount: number
  activeStudentCount: number
  participationPct: number
  totalQuestionsAnswered: number
  totalBoardsCompleted: number
  overallAccuracyPct: number | null
  totalRawQuestionsAnswered?: number
  sections: SectionPerformance[]
  challengingItems: ItemMisconception[]
  students: StudentPerformanceRow[]
  sources: Array<{ id: string; title: string }>
  accuracyDistribution?: AccuracyDistributionStats
  participationBreakdown?: ParticipationBreakdown
  sectionComparison?: SectionComparisonMetrics
  scope?: ReportingScope
  gameOutcomes?: GameOutcomeSummary[]
  dailyActivityTrend?: DailyActivityPoint[]
  studentWeightedAccuracyPct?: number | null
  responseWeightedAccuracyPct?: number | null
  asOf?: string
  metricVersion?: string
  availableSections?: string[]
  availableReleases?: Array<{ id: string; label: string }>
  scopedUnscoredAnswers?: number
  excludedEventCount?: number
  unknownReleaseEventCount?: number
  missingItemResponseCount?: number
  unsubmittedMatchPairCount?: number
  noLearningEvidenceCount?: number
}

/**
 * Computes 5-tier frequency histogram and descriptive parameters (μ, median, σ, Q1, Q3, IQR)
 * across an array of student accuracy percentages.
 */
export function computeAccuracyDistribution(
  accuracies: (number | null | undefined)[],
  responseWeightedMean?: number | null,
): AccuracyDistributionStats {
  const validAccuracies = accuracies.filter((a): a is number => typeof a === 'number' && !Number.isNaN(a))
  const sampleSize = validAccuracies.length

  const bins: AccuracyBin[] = [
    { tier: '0–20%', min: 0, max: 20, count: 0, pct: 0 },
    { tier: '>20–40%', min: 20, max: 40, count: 0, pct: 0 },
    { tier: '>40–60%', min: 40, max: 60, count: 0, pct: 0 },
    { tier: '>60–80%', min: 60, max: 80, count: 0, pct: 0 },
    { tier: '>80–100%', min: 80, max: 100, count: 0, pct: 0 },
  ]

  if (sampleSize === 0) {
    return {
      bins,
      mean: null,
      median: null,
      stdDev: null,
      q1: null,
      q3: null,
      iqr: null,
      sampleSize: 0,
      studentWeightedMean: null,
      responseWeightedMean: responseWeightedMean ?? null,
    }
  }

  for (const acc of validAccuracies) {
    if (acc <= 20) bins[0].count++
    else if (acc <= 40) bins[1].count++
    else if (acc <= 60) bins[2].count++
    else if (acc <= 80) bins[3].count++
    else bins[4].count++
  }

  for (const bin of bins) {
    bin.pct = Math.round((bin.count / sampleSize) * 100)
  }

  const sorted = [...validAccuracies].sort((a, b) => a - b)

  const sum = sorted.reduce((acc, val) => acc + val, 0)
  const mean = Number((sum / sampleSize).toFixed(1))

  const variance = sorted.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / sampleSize
  const stdDev = Number(Math.sqrt(variance).toFixed(1))

  const getPercentile = (p: number): number => {
    if (sampleSize === 1) return sorted[0]
    const index = (sampleSize - 1) * p
    const lower = Math.floor(index)
    const upper = Math.ceil(index)
    const weight = index - lower
    if (lower === upper) return sorted[lower]
    return Number((sorted[lower] * (1 - weight) + sorted[upper] * weight).toFixed(1))
  }

  const median = getPercentile(0.5)
  const q1 = getPercentile(0.25)
  const q3 = getPercentile(0.75)
  const iqr = Number(Math.max(0, q3 - q1).toFixed(1))

  return {
    bins,
    mean,
    median,
    stdDev,
    q1,
    q3,
    iqr,
    sampleSize,
    studentWeightedMean: mean,
    responseWeightedMean: responseWeightedMean ?? mean,
  }
}

/**
 * Computes participation breakdown counts and percentages for Active, Claimed Inactive, and Unclaimed.
 */
export function computeParticipationBreakdown(
  totalRoster: number,
  claimedCount: number,
  activeStudentCount: number,
): ParticipationBreakdown {
  const safeRoster = Math.max(0, totalRoster)
  const safeClaimed = Math.min(safeRoster, Math.max(0, claimedCount))
  const safeActive = Math.min(safeClaimed, Math.max(0, activeStudentCount))
  const safeClaimedInactive = Math.max(0, safeClaimed - safeActive)
  const safeUnclaimed = Math.max(0, safeRoster - safeClaimed)

  const activePct = safeRoster > 0 ? Math.round((safeActive / safeRoster) * 100) : 0
  const claimedInactivePct = safeRoster > 0 ? Math.round((safeClaimedInactive / safeRoster) * 100) : 0
  const unclaimedPct = safeRoster > 0 ? Math.max(0, 100 - activePct - claimedInactivePct) : 0

  return {
    totalRoster: safeRoster,
    active: { key: 'active', label: 'Active Learners', count: safeActive, pct: activePct },
    claimedInactive: { key: 'claimedInactive', label: 'Claimed Inactive', count: safeClaimedInactive, pct: claimedInactivePct },
    unclaimed: { key: 'unclaimed', label: 'Unclaimed Roster', count: safeUnclaimed, pct: unclaimedPct },
  }
}

/**
 * Computes Section timer comparative metrics (Section A timed vs Section B untimed, ΔAcc, ΔVol).
 * Requires configured 'time-tight' and 'time-off' arms; does not guess settings from section names.
 */
export function computeSectionComparison(sections: SectionPerformance[]): SectionComparisonMetrics {
  const timed = sections.find((s) => s.currentTimerArm === 'time-tight') ?? null
  const untimed = sections.find((s) => s !== timed && s.currentTimerArm === 'time-off') ?? null

  if (!timed || !untimed || sections.length < 2) {
    let interpretation = 'Single section active; comparative timer metrics pending multi-section telemetry.'
    if (sections.length >= 2) {
      const isSameArm =
        sections[0].currentTimerArm === sections[1].currentTimerArm &&
        sections[0].currentTimerArm !== 'unconfigured' &&
        sections[0].currentTimerArm !== 'unknown'

      interpretation = isSameArm
        ? `Both sections share the same timer setting (${sections[0].currentTimerArm}); no timer contrast present.`
        : 'Comparative timer metrics pending opposing timer arm configuration.'
    }

    return {
      hasBothSections: false,
      timedSection: timed,
      untimedSection: untimed,
      accuracyDelta: null,
      volumeDelta: 0,
      avgAttemptsDelta: 0,
      interpretation,
    }
  }

  const accuracyDelta = timed.accuracyPct !== null && untimed.accuracyPct !== null
    ? timed.accuracyPct - untimed.accuracyPct : null
  const volumeDelta = timed.questionsAnswered - untimed.questionsAnswered
  const avgAttemptsDelta = Number((timed.avgAttemptsPerStudent - untimed.avgAttemptsPerStudent).toFixed(1))

  const signAcc = accuracyDelta === null ? 'no comparable accuracy estimate' : accuracyDelta > 0 ? `+${accuracyDelta}pp` : `${accuracyDelta}pp`
  const signVol = volumeDelta > 0 ? `+${volumeDelta}` : `${volumeDelta}`

  const timedAccDisplay = timed.accuracyPct !== null ? `${timed.accuracyPct}%` : 'N/A'
  const untimedAccDisplay = untimed.accuracyPct !== null ? `${untimed.accuracyPct}%` : 'N/A'
  const interpretation = `${timed.section} (${timedAccDisplay}) and ${untimed.section} (${untimedAccDisplay}): ${signAcc}; ${signVol} response-volume difference. Timer labels are current configuration, not historical exposure or an effect estimate.`

  return {
    hasBothSections: true,
    timedSection: timed,
    untimedSection: untimed,
    accuracyDelta,
    volumeDelta,
    avgAttemptsDelta,
    interpretation,
  }
}

/**
 * Computes individual student percentile ranks (among active students) and median deviations.
 * Uses exact unrounded accuracyRate if available; inactive students receive 0 rank and 0 deviation.
 */
export function computeStudentPercentilesAndDeviations(
  students: StudentPerformanceRow[],
  cohortMedian: number | null | undefined,
  sectionMedians: Map<string, number | null | undefined>,
): StudentPerformanceRow[] {
  const getAttempts = (s: StudentPerformanceRow) =>
    s.scopedQuestionsAttempted !== undefined ? s.scopedQuestionsAttempted : s.questionsAttempted

  const getRate = (s: StudentPerformanceRow) =>
    s.accuracyRate !== null && s.accuracyRate !== undefined
      ? s.accuracyRate
      : s.accuracyPct !== null && s.accuracyPct !== undefined
        ? s.accuracyPct
        : null

  const eligibleStudents = students.filter((s) => {
    const attempts = getAttempts(s)
    const rate = getRate(s)
    return attempts > 0 && rate !== null
  })
  const activeAccuracies = eligibleStudents.map((s) => getRate(s)!)
  const totalActive = activeAccuracies.length

  return students.map((student) => {
    const attempts = getAttempts(student)
    const studentRate = getRate(student)
    const hasEvidence = attempts > 0 && studentRate !== null

    if (!hasEvidence || totalActive === 0 || cohortMedian === null || cohortMedian === undefined) {
      return {
        ...student,
        percentileRank: undefined,
        cohortMedianDeviation: undefined,
        sectionMedianDeviation: undefined,
      }
    }

    const countBelow = activeAccuracies.filter((a) => a < studentRate).length
    const countEqual = activeAccuracies.filter((a) => a === studentRate).length
    const percentileRank = totalActive > 0 ? Math.round(((countBelow + 0.5 * countEqual) / totalActive) * 100) : 50

    const cohortMedianDeviation = Number((studentRate - cohortMedian).toFixed(1))
    const secMed = sectionMedians.get(student.section)
    const sectionMedian = secMed !== null && secMed !== undefined ? secMed : cohortMedian
    const sectionMedianDeviation = Number((studentRate - sectionMedian).toFixed(1))

    return {
      ...student,
      percentileRank,
      cohortMedianDeviation,
      sectionMedianDeviation,
    }
  })
}
