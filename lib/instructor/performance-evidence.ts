// The production aggregation seam. Queries supply one database snapshot;
// every learning surface consumes the same ranked and scoped response rows.
import { GAME_REGISTRY } from '../games/registry.ts'
import { computeAccuracyDistribution, computeParticipationBreakdown, computeSectionComparison,
  computeStudentPercentilesAndDeviations, type CoursePerformanceData, type StudentPerformanceRow,
  type ItemMisconception, type SectionPerformance } from './student-performance-stats.ts'
import type { ReportingScope } from './reporting-scope.ts'

export const QUIZ_EVENT_MODES = ['quiz-normal', 'quiz-rapid', 'quiz', 'rapid'] as const
const ITEM_MODES = [...QUIZ_EVENT_MODES, 'match', 'choose-word'] as readonly string[]
export interface EvidenceEvent {
  id: string; studentId: string | null; itemId: string | null; gameType: string; eventType: string;
  correct: boolean | null; selectedOption: number | null; at: string; points: number;
  attemptId: string | null; lever: string | null; timeLimit: number | null; submittedText?: string | null
}
export interface EvidenceItem {
  id: string; kind: string; stem: string | null; options: string[] | null; answer: number | null;
  sourceId: string; sourceTitle: string; releaseId: string | null
}
export interface EvidenceBoard {
  id: string; studentId: string; gameType: string; openedAt: string; terminalAt: string | null;
  terminalReason: string | null; terminalSource: string | null; completionCorrect: boolean | null;
  itemIds: string[]
}
export interface PerformanceEvidence {
  course: { id: number; name: string; activeReleaseId: string | null };
  roster: Array<{ rollNumber: string; name: string; section: string | null; studentId: string | null; timerArm: string | null }>;
  settings: Array<{ section: string; timerArm: string }>;
  releases: Array<{ id: string; label: string; publishedAt: string | null }>;
  gameStatus: Array<{ releaseId: string; gameType: string; status: string }>;
  events: EvidenceEvent[]; items: EvidenceItem[]; boards: EvidenceBoard[]
}
const rate = (correct: number, total: number) => total ? correct / total * 100 : null
const rounded = (value: number | null) => value === null ? null : Math.round(value)
const time = (value: string) => new Date(value).getTime()
export function matchesGame(game: string, selected: string | null): boolean {
  return !selected || selected === 'all' || (selected === 'quiz'
    ? (QUIZ_EVENT_MODES as readonly string[]).includes(game) : game === selected)
}
export function isHumanInteraction(event: EvidenceEvent, board?: EvidenceBoard): boolean {
  if (['board_progress', 'guess_submitted', 'group_solved', 'check_spent'].includes(event.eventType)) return true
  return ['question_answered', 'board_complete'].includes(event.eventType) && board?.terminalSource !== 'expiry'
}
export function isSubmittedAnswer(event: EvidenceEvent): boolean {
  return event.eventType === 'question_answered' && (event.gameType !== 'match' || event.submittedText != null)
}
function compareEvents(a: EvidenceEvent, b: EvidenceEvent): number {
  const delta = time(a.at) - time(b.at)
  if (delta) return delta
  // Event bigint identities must not lose precision through Number coercion.
  if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) return BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0
  return a.id.localeCompare(b.id)
}
export function aggregatePerformanceEvidence(evidence: PerformanceEvidence, scope: ReportingScope): CoursePerformanceData {
  if (scope.courseId !== evidence.course.id) throw new Error('Evidence course mismatch')
  const asOf = time(scope.asOf)
  const inWindow = (at: string) => time(at) <= asOf && (!scope.from || time(at) >= time(scope.from)) && (!scope.to || time(at) < time(scope.to))
  const items = new Map(evidence.items.map(item => [item.id, item]))
  const boards = new Map(evidence.boards.map(board => [board.id, board]))
  const boardRelease = (board: EvidenceBoard | undefined): string | null => {
    if (!board?.itemIds.length) return null
    const releases = board.itemIds.map(id => items.get(id)?.releaseId ?? null)
    return releases.every(id => id !== null && id === releases[0]) ? releases[0] : null
  }
  const eventRelease = (event: EvidenceEvent) => (event.itemId ? items.get(event.itemId)?.releaseId : null) ?? boardRelease(boards.get(event.attemptId ?? ''))
  const roster = evidence.roster.filter(row => !scope.section || row.section === scope.section)
  const linked = new Set(roster.flatMap(row => row.studentId ? [row.studentId] : []))
  const allLinked = new Set(evidence.roster.flatMap(row => row.studentId ? [row.studentId] : []))
  const boundedEvents = evidence.events.filter(event => time(event.at) <= asOf)
  // Rank submitted item answers before mode, section, date and release refinements.
  // Match finalization's unplaced pairs are bookkeeping. Acknowledged placements
  // remain eligible even at expiry; isSubmittedAnswer distinguishes the two.
  const answerEvents = boundedEvents.filter(event => isSubmittedAnswer(event) && event.studentId && event.itemId && ITEM_MODES.includes(event.gameType)).sort(compareEvents)
  const ranks = new Map<string, number>(); const seen = new Map<string, number>()
  for (const event of answerEvents) {
    const family = (QUIZ_EVENT_MODES as readonly string[]).includes(event.gameType) ? 'quiz' : event.gameType
    const key = `${event.studentId}\u0000${event.itemId}\u0000${family}`
    const rank = (seen.get(key) ?? 0) + 1; seen.set(key, rank); ranks.set(event.id, rank)
  }
  const learningGame = scope.gameType ?? 'quiz'
  const eligible = answerEvents.filter(event => linked.has(event.studentId!) && inWindow(event.at) && matchesGame(event.gameType, learningGame)
    && items.has(event.itemId!) && (!scope.releaseId || eventRelease(event) === scope.releaseId))
  const responses = eligible.filter(event => scope.attemptBasis === 'all' || (scope.attemptBasis === 'first' ? ranks.get(event.id) === 1 : (ranks.get(event.id) ?? 0) > 1))
  const first = eligible.filter(event => ranks.get(event.id) === 1)
  const scored = responses.filter(event => event.correct !== null)
  const correct = scored.filter(event => event.correct).length
  const activeContext = boundedEvents.filter(event => inWindow(event.at) && matchesGame(event.gameType, scope.gameType) && (!scope.releaseId || eventRelease(event) === scope.releaseId))
  const activity = activeContext.filter(event => event.studentId && linked.has(event.studentId) && isHumanInteraction(event, boards.get(event.attemptId ?? '')))
  const activeIds = new Set(activity.map(event => event.studentId))
  const settings = new Map(evidence.settings.map(setting => [setting.section, setting.timerArm]))
  const exposure = (events: EvidenceEvent[]) => ({
    timed: events.filter(event => event.lever === 'time' && (event.timeLimit ?? 0) > 0).length,
    untimed: events.filter(event => event.lever === 'none' && (event.timeLimit ?? 0) === 0).length,
    unknown: events.filter(event => !(event.lever === 'time' && (event.timeLimit ?? 0) > 0) && !(event.lever === 'none' && (event.timeLimit ?? 0) === 0)).length,
  })
  const students: StudentPerformanceRow[] = roster.map(row => {
    const raw = activity.filter(event => event.studentId === row.studentId)
    const answers = raw.filter(isSubmittedAnswer)
    const own = scored.filter(event => event.studentId === row.studentId)
    const ownResponses = responses.filter(event => event.studentId === row.studentId)
    const ownFirst = first.filter(event => event.studentId === row.studentId && event.correct !== null)
    const unique = new Set(answers.map(event => event.itemId).filter(Boolean)).size
    const accuracyRate = rate(own.filter(event => event.correct).length, own.length)
    const firstRate = rate(ownFirst.filter(event => event.correct).length, ownFirst.length)
    return { rollNumber: row.rollNumber, name: row.name, section: row.section ?? '—', claimed: row.studentId !== null,
      studentId: row.studentId, timerArm: row.section ? settings.get(row.section) ?? 'unconfigured' : 'unconfigured', hasRecordedGameplay: raw.length > 0,
      questionsAttempted: answers.length, uniqueQuestionsSeen: unique, accuracyPct: rounded(accuracyRate), accuracyRate,
      scopedQuestionsAttempted: own.length, scopedCorrectCount: own.filter(event => event.correct).length,
      scopedUnscoredCount: responses.filter(event => event.studentId === row.studentId && event.correct === null).length,
      scopedSubmittedCount: ownResponses.length,
      scopedUniqueItemsCount: new Set(ownResponses.map(event=>event.itemId)).size,
      firstAttemptCount: ownFirst.length, firstAttemptCorrectCount: ownFirst.filter(event => event.correct).length,
      firstAttemptAccuracyPct: rounded(firstRate), firstAttemptAccuracyRate: firstRate,
      retryRate: unique ? Number((answers.length / unique).toFixed(2)) : 0,
      boardsCompleted: raw.filter(event => event.eventType === 'board_complete' && event.correct === true).length,
      netPoints: activeContext.filter(event => event.studentId && event.studentId === row.studentId && linked.has(event.studentId)).reduce((sum, event) => sum + event.points, 0),
      snapshotPoints: 0, lastActiveAt: raw.length ? new Date(Math.max(...raw.map(event => time(event.at)))).toISOString() : null,
      recordedExposure: exposure(own) }
  })
  // Individual reports must use that student's answers, never a class-level
  // question list presented as if the student selected those choices.
  for (const student of students) {
    const own = scored.filter(event => event.studentId === student.studentId)
    student.questionReviewAvailable = matchesGame('quiz-normal',learningGame) || matchesGame('quiz-rapid',learningGame)
    student.questionReview = [...new Set(own.map(event=>event.itemId!))].flatMap(id=>{
      const item = items.get(id)
      if (!item || item.kind !== 'mcq' || !item.options) return []
      const rows = own.filter(event=>event.itemId === id)
      return [{itemId:id,question:item.stem ?? 'Question text unavailable',source:item.sourceTitle,
        correctAnswer:item.answer === null ? 'Answer unavailable' : item.options[item.answer] ?? 'Answer unavailable',
        correct:rows.filter(event=>event.correct === true).length,answered:rows.length,
        missingSelectionCount:rows.filter(event=>event.correct === false && event.selectedOption === null).length,
        invalidSelectionCount:rows.filter(event=>event.correct === false && event.selectedOption !== null && (!Number.isInteger(event.selectedOption) || event.selectedOption<0 || event.selectedOption>=item.options!.length)).length,
        keyedSelectionMarkedIncorrect:Number.isInteger(item.answer) && item.answer !== null && item.answer>=0 && item.answer<item.options.length ? rows.filter(event=>event.correct === false && event.selectedOption === item.answer).length : 0,
        wrongChoices:item.options.flatMap((text,index)=>{
          const count = rows.filter(event=>event.correct === false && event.selectedOption === index).length
          return count ? [{text,count}] : []
        })}]
    }).filter(item=>item.correct<item.answered).sort((a,b)=>(b.answered-b.correct)-(a.answered-a.correct))
    student.missedQuestionCount = student.questionReview.length
    student.questionReview = student.questionReview.slice(0,5)
  }
  // Legacy field retained as recorded points, never presented as standings.
  for (const student of students) student.snapshotPoints = student.netPoints
  const sections: SectionPerformance[] = [...new Set(roster.flatMap(row => row.section ? [row.section] : []))].sort().map(section => {
    const members = students.filter(student => student.section === section)
    const ids = new Set(members.map(student => student.studentId).filter(Boolean))
    const own = scored.filter(event => ids.has(event.studentId!))
    const acc = rate(own.filter(event => event.correct).length, own.length)
    const responders = new Set(own.map(event => event.studentId)).size
    const setting = settings.get(section)
    return { section, currentTimerArm: setting === 'time-tight' || setting === 'time-off' ? setting : 'unconfigured',
      studentCount: members.length, claimedCount: members.filter(student => student.claimed).length,
      activeCount: responders, humanActiveCount: members.filter(student => student.hasRecordedGameplay).length,
      questionsAnswered: own.length, scopedQuestionsAnswered: own.length, scopedCorrectAnswers: own.filter(event => event.correct).length,
      accuracyPct: rounded(acc), accuracyRate: acc, avgAttemptsPerStudent: responders ? own.length / responders : 0,
      recordedExposure: exposure(own) }
  })
  const challengingItems: ItemMisconception[] = []
  // Quiz option indices cannot interpret term submissions, pair actions or board checks.
  if (matchesGame('quiz-normal', learningGame) || matchesGame('quiz-rapid', learningGame)) {
    for (const item of evidence.items.filter(item => item.kind === 'mcq')) {
      const all = responses.filter(event => event.itemId === item.id)
      const rows = all.filter(event => event.correct !== null)
      if (!rows.length) continue
      const options = Array.isArray(item.options) ? item.options : []
      const choices = options.map((text, index) => ({ index, text, isCorrect: index === item.answer,
        count: rows.filter(event => event.selectedOption === index).length, pct: 0 }))
      for (const choice of choices) choice.pct = Math.round(choice.count / rows.length * 100)
      const wrong = choices.filter(choice => !choice.isCorrect); const max = Math.max(0, ...wrong.map(choice => choice.count))
      const tied = wrong.filter(choice => max > 0 && choice.count === max)
      challengingItems.push({ itemId: item.id, stem: item.stem ?? 'Question text unavailable', sourceTitle: item.sourceTitle,
        correctAnswerText: item.answer !== null ? options[item.answer] ?? 'Answer unavailable' : 'Answer unavailable',
        firstAttemptCount: rows.length, firstAttemptAccuracyPct: Math.round(rows.filter(event => event.correct).length / rows.length * 100),
        avgAttemptsPerStudent: rows.length / new Set(rows.map(event => event.studentId)).size,
        trapDistractor: null, mostSelectedWrongOption: tied[0] ? { text: tied.map(choice => choice.text).join(' / '), selectionPct: tied[0].pct, count: max, isTie: tied.length > 1 } : null,
        isTieForMostSelectedWrong: tied.length > 1, optionsDistribution: choices, totalEligibleResponses: rows.length,
        distinctStudentsCount: new Set(rows.map(event => event.studentId)).size, isSparseEvidence: rows.length < 3,
        unselectedCount: rows.filter(event => event.selectedOption === null).length,
        invalidOptionCount: rows.filter(event => event.selectedOption !== null && (!Number.isInteger(event.selectedOption) || event.selectedOption < 0 || event.selectedOption >= options.length)).length,
        keyedSelectionMarkedIncorrectCount: Number.isInteger(item.answer) && item.answer !== null && item.answer>=0 && item.answer<options.length ? rows.filter(event=>event.correct === false && event.selectedOption === item.answer).length : 0,
        attemptBasis: scope.attemptBasis, scopedAttemptCount: rows.length,
        scopedAccuracyPct: Math.round(rows.filter(event => event.correct).length / rows.length * 100),
        unscoredCount: all.length - rows.length, correctResponseCount:rows.filter(event=>event.correct === true).length })
    }
  }
  challengingItems.sort((a,b) => a.firstAttemptAccuracyPct - b.firstAttemptAccuracyPct || b.firstAttemptCount - a.firstAttemptCount || a.itemId.localeCompare(b.itemId))
  const targetRelease = scope.releaseId ?? evidence.course.activeReleaseId
  const statuses = evidence.gameStatus.filter(status => status.releaseId === targetRelease && status.status === 'ready')
  const ready = new Set(statuses.map(status => status.gameType))
  const gameOutcomes = GAME_REGISTRY.filter(game => game.enabled && matchesGame(game.id, scope.gameType === 'quiz-normal' || scope.gameType === 'quiz-rapid' ? 'quiz' : scope.gameType)).map(game => {
    const attempts = evidence.boards.filter(board => linked.has(board.studentId) && board.gameType === game.id && time(board.openedAt) <= asOf
      && (!scope.releaseId || boardRelease(board) === scope.releaseId))
    const starts = attempts.filter(board => inWindow(board.openedAt))
    const ends = attempts.filter(board => board.terminalAt && inWindow(board.terminalAt))
    const solved = (board: EvidenceBoard) => board.terminalSource !== 'expiry' && (board.terminalReason === 'solved' || (board.gameType === 'match' && board.terminalReason === 'submitted' && board.completionCorrect === true))
    const itemRows = responses.filter(event => matchesGame(event.gameType, game.id))
    const itemScored = itemRows.filter(event => event.correct !== null)
    const itemCorrect = itemScored.filter(event => event.correct).length
    const published = evidence.releases.some(release => release.id === targetRelease && release.publishedAt)
    const isAvailable = published && (game.id === 'quiz' ? ready.has('quiz-normal') && ready.has('quiz-rapid') : ready.has(game.id))
    return { gameType: game.id, displayName: game.displayName, isAvailable,
      startedCount: game.adaptGranularity === 'board' ? starts.length : itemScored.length,
      solvedCount: game.adaptGranularity === 'board' ? ends.filter(solved).length : itemCorrect,
      unsolvedCount: game.adaptGranularity === 'board' ? ends.filter(board => board.terminalSource !== 'expiry' && !solved(board)).length : itemScored.length - itemCorrect,
      expiredCount: ends.filter(board => board.terminalSource === 'expiry').length,
      openCount: starts.filter(board => !board.terminalAt || time(board.terminalAt) > asOf).length,
      interactionEventCount: activity.filter(event => matchesGame(event.gameType, game.id)).length,
      humanMovesCount: 0, unscoredCount: itemRows.length - itemScored.length,
      unknownReleaseCount: evidence.boards.filter(board => linked.has(board.studentId) && board.gameType === game.id && inWindow(board.openedAt) && !boardRelease(board)).length }
  })
  // When all formats are displayed, each item game's own basis is selected independently.
  if (!scope.gameType) {
    for (const game of gameOutcomes.filter(game => game.gameType === 'choose-word')) {
      const rows = answerEvents.filter(event => linked.has(event.studentId!) && event.gameType === 'choose-word' && inWindow(event.at) && (!scope.releaseId || eventRelease(event) === scope.releaseId)
        && (scope.attemptBasis === 'all' || (scope.attemptBasis === 'first' ? ranks.get(event.id) === 1 : (ranks.get(event.id) ?? 0) > 1)))
      game.startedCount = rows.filter(event => event.correct !== null).length; game.solvedCount = rows.filter(event => event.correct === true).length
      game.unsolvedCount = rows.filter(event => event.correct === false).length; game.unscoredCount = rows.filter(event => event.correct === null).length
    }
  }
  const days = [...new Set(activity.map(event => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Kolkata'}).format(new Date(event.at))))].sort()
  const dailyActivityTrend = days.map(date => {
    const rows = activity.filter(event => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(event.at)) === date)
    return { date, activeStudents: new Set(rows.map(event => event.studentId)).size,
      questionsAnswered: rows.filter(isSubmittedAnswer).length, boardsEnded: rows.filter(event => event.eventType === 'board_complete').length }
  })
  const distribution = computeAccuracyDistribution(students.filter(student => (student.scopedQuestionsAttempted ?? 0) > 0).map(student => student.accuracyRate), rate(correct, scored.length))
  const medians = new Map(sections.map(section => [section.section, computeAccuracyDistribution(students.filter(student => student.section === section.section).map(student => student.accuracyRate)).median]))
  return { courseId: evidence.course.id, courseName: evidence.course.name, totalRoster: roster.length,
    claimedCount: roster.filter(row => row.studentId).length, activeStudentCount: activeIds.size,
    participationPct: roster.length ? Math.round(activeIds.size / roster.length * 100) : 0,
    totalQuestionsAnswered: scored.length, overallAccuracyPct: rounded(rate(correct, scored.length)),
    totalRawQuestionsAnswered: activity.filter(isSubmittedAnswer).length,
    totalBoardsCompleted: activity.filter(event => event.eventType === 'board_complete').length,
    sections, students: computeStudentPercentilesAndDeviations(students, distribution.median, medians),
    challengingItems: challengingItems.slice(0,6), sources: [...new Map(evidence.items.map(item => [item.sourceId, {id:item.sourceId,title:item.sourceTitle}])).values()],
    accuracyDistribution: distribution, participationBreakdown: computeParticipationBreakdown(roster.length, roster.filter(row=>row.studentId).length, activeIds.size),
    sectionComparison: computeSectionComparison(sections), gameOutcomes, dailyActivityTrend,
    studentWeightedAccuracyPct: distribution.mean, responseWeightedAccuracyPct: rounded(rate(correct, scored.length)),
    scope, asOf: scope.asOf, metricVersion: scope.metricVersion,
    availableSections: [...new Set(evidence.roster.flatMap(row=>row.section ? [row.section] : []))].sort(),
    availableReleases: evidence.releases.map(release=>({id:release.id,label:release.label})),
    scopedUnscoredAnswers: responses.length - scored.length, noLearningEvidenceCount: students.filter(student=>!student.scopedQuestionsAttempted).length,
    unsubmittedMatchPairCount: activeContext.filter(event=>event.studentId && linked.has(event.studentId) && event.gameType === 'match' && event.eventType === 'question_answered' && event.submittedText == null).length,
    excludedEventCount: activeContext.filter(event=>!event.studentId || !allLinked.has(event.studentId)).length,
    unknownReleaseEventCount: boundedEvents.filter(event=>inWindow(event.at) && event.studentId && linked.has(event.studentId) && matchesGame(event.gameType,scope.gameType) && !eventRelease(event)).length,
    missingItemResponseCount: answerEvents.filter(event=>inWindow(event.at) && linked.has(event.studentId!) && matchesGame(event.gameType,learningGame) && !items.has(event.itemId!)).length }
}
