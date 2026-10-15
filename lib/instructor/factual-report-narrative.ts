import type { CoursePerformanceData, StudentPerformanceRow } from './student-performance-stats.ts'
import type { DiagnosticReportNarrative, DiagnosticReportSection } from './report-narrative.ts'
import { formatIstDateTime, type ReportingScope } from './reporting-scope.ts'

export const displayPercent = (value: number | null | undefined) => value == null ? 'No answers' : `${Math.round(value)}%`
export function answerLabel(scope?: ReportingScope): string {
  const game = scope?.gameType === 'choose-word' ? 'Choose Word' : scope?.gameType === 'match' ? 'Match pairs' : scope?.gameType === 'connections' ? 'Connections' : scope?.gameType === 'crossword' ? 'Crossword' : 'Quiz'
  if (scope?.gameType === 'connections' || scope?.gameType === 'crossword') return `${game} · board activity`
  const basis = scope?.attemptBasis === 'all' ? 'all answers' : scope?.attemptBasis === 'repeat' ? 'repeat answers' : 'first answers'
  return `${game} · ${basis}`
}
export function reportPeriod(scope?: ReportingScope): string {
  const date = (at:string) => new Date(at).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata',day:'numeric',month:'short',year:'numeric'})
  if (scope?.from && scope.to) {
    const midnight=(at:string)=>(Date.parse(at)+330*60000)%86400000===0
    if(!midnight(scope.from)||!midnight(scope.to)) return `${formatIstDateTime(scope.from)} – before ${formatIstDateTime(scope.to)} IST`
    const start=date(scope.from),end=date(new Date(Date.parse(scope.to)-1).toISOString())
    return start===end ? start : `${start} – ${end}`
  }
  if (scope?.from) return `Since ${formatIstDateTime(scope.from)} IST`
  if (scope?.to) return `Before ${formatIstDateTime(scope.to)} IST`
  return 'All dates'
}
const generatedAt = () => `${formatIstDateTime(new Date())} IST`
const hasQuizScope = (scope?:ReportingScope) => !scope?.gameType || ['quiz','quiz-normal','quiz-rapid'].includes(scope.gameType)
const formatName = (scope?:ReportingScope) => answerLabel(scope).split(' · ')[0]
export const isBoardOnlyScope = (scope?:ReportingScope) => scope?.gameType === 'connections' || scope?.gameType === 'crossword'
export function buildDeterministicCohortNarrative(data: CoursePerformanceData, sectionFilter?: string): DiagnosticReportNarrative {
  const students = data.students.filter(student=>(student.scopedQuestionsAttempted ?? 0)>0)
  const sections: DiagnosticReportSection[] = []
  const questions = data.challengingItems.filter(item=>item.correctResponseCount === undefined ? item.firstAttemptAccuracyPct<100 : item.correctResponseCount<item.firstAttemptCount).sort((a,b)=>{
    const wrongA=a.correctResponseCount === undefined ? -1 : a.firstAttemptCount-a.correctResponseCount
    const wrongB=b.correctResponseCount === undefined ? -1 : b.firstAttemptCount-b.correctResponseCount
    return wrongB-wrongA || a.firstAttemptAccuracyPct-b.firstAttemptAccuracyPct
  }).slice(0,3)
  if (hasQuizScope(data.scope)) sections.push({heading:'Questions to revisit',
    summary:questions.length ? 'Selected questions and the answers students chose.' : 'No quiz questions to review for these filters.',bullets:[],
    rows:questions.map(item=>({label:item.stem,
      value:item.correctResponseCount === undefined ? `${displayPercent(item.firstAttemptAccuracyPct)} correct · ${item.firstAttemptCount} answers`
        : `${item.firstAttemptCount-item.correctResponseCount} of ${item.firstAttemptCount} incorrect`,
      detail:`${item.sourceTitle}${item.distinctStudentsCount !== undefined ? ` · ${item.distinctStudentsCount} student${item.distinctStudentsCount===1 ? '' : 's'}` : ''} · Correct answer: ${item.correctAnswerText}${item.mostSelectedWrongOption ? ` · Wrong choice${item.mostSelectedWrongOption.isTie ? 's (tie)' : ''}: ${item.mostSelectedWrongOption.text} (${item.mostSelectedWrongOption.count}${item.mostSelectedWrongOption.isTie ? ' each' : item.mostSelectedWrongOption.count===1 ? ' selection' : ' selections'})` : ''}${item.unselectedCount ? ` · ${item.unselectedCount} selection${item.unselectedCount===1 ? '' : 's'} not recorded` : ''}${item.invalidOptionCount ? ` · ${item.invalidOptionCount} invalid selection${item.invalidOptionCount===1 ? '' : 's'}` : ''}${item.keyedSelectionMarkedIncorrectCount ? ` · ${item.keyedSelectionMarkedIncorrectCount} selection${item.keyedSelectionMarkedIncorrectCount===1 ? '' : 's'} matched the key but ${item.keyedSelectionMarkedIncorrectCount===1 ? 'was' : 'were'} marked incorrect` : ''}${item.unscoredCount ? ` · ${item.unscoredCount} unscored answer${item.unscoredCount===1 ? '' : 's'} excluded` : ''}`,
      }))})
  if (isBoardOnlyScope(data.scope)) {
    const games=(data.gameOutcomes ?? []).filter(game=>game.gameType===data.scope?.gameType)
    sections.push({heading:'Board activity',summary:'Starts and endings in the selected period.',bullets:[],rows:games.flatMap(game=>[
      {label:'Boards started',value:String(game.startedCount),detail:`${game.openCount ?? 0} of these starts remain open`},
      {label:'Boards ended',value:String(game.solvedCount+game.unsolvedCount+game.expiredCount),detail:`${game.solvedCount} solved · ${game.unsolvedCount} unsolved · ${game.expiredCount} expired`},
    ])})
  } else if (students.length>0 && students.length<=8) {
    sections.push({heading:'Student results',summary:`${formatName(data.scope)} results cover ${students.length} of ${data.totalRoster} students. Bar length shows percent correct.`,bullets:[],
      rows:students.map(student=>({label:student.name,value:`${student.scopedCorrectCount ?? '—'} of ${student.scopedQuestionsAttempted} correct`,
        detail:`${student.rollNumber} · ${student.section}`,barPct:student.accuracyRate ?? student.accuracyPct ?? undefined}))})
  } else if (students.length>8 && data.accuracyDistribution) {
    const max=Math.max(1,...data.accuracyDistribution.bins.map(bin=>bin.count))
    sections.push({heading:'Spread of student results',summary:`${students.length} students have checked answers. Bar length shows the number of students.`,bullets:[],
      rows:data.accuracyDistribution.bins.map(bin=>({label:`${bin.tier} correct`,value:`${bin.count} students`,barPct:bin.count/max*100}))})
  } else {
    sections.push({heading:'Student results',summary:data.scopedUnscoredAnswers ? `No scored answers; ${data.scopedUnscoredAnswers} unscored answers are excluded.` : `No ${formatName(data.scope)} answers in this period.`,bullets:[]})
  }
  if (data.sections.length>1) sections.push({heading:'Participation by section',summary:'Students who practised in each section.',bullets:[],
    rows:data.sections.map(section=>({label:section.section,value:`${section.humanActiveCount ?? section.activeCount} of ${section.studentCount} students`,
      detail:isBoardOnlyScope(data.scope) ? undefined : section.questionsAnswered ? `${section.questionsAnswered} checked ${answerLabel(data.scope).toLowerCase()} · ${displayPercent(section.accuracyPct)} correct` : 'No checked answers',
      barPct:section.studentCount ? (section.humanActiveCount ?? section.activeCount)/section.studentCount*100 : 0}))})
  const notes=isBoardOnlyScope(data.scope) ? ['Board starts and endings are counted separately for the selected dates.']
    : [`Current roster: ${data.totalRoster} students. ${students.length} have checked answers for these filters.`,
    'First answers are the first submitted answers recorded for each question. Repeat answers are counted separately.']
  if (data.scopedUnscoredAnswers) notes.push(`${data.scopedUnscoredAnswers} answers could not be scored and are excluded from accuracy.`)
  if (data.excludedEventCount) notes.push(`${data.excludedEventCount} records could not be linked to the current roster.`)
  if (data.unknownReleaseEventCount) notes.push(`${data.unknownReleaseEventCount} records have no release attribution.`)
  if (data.missingItemResponseCount) notes.push(`${data.missingItemResponseCount} answers have unavailable question content.`)
  return {title:`${data.courseName} — Class practice report`,subtitle:sectionFilter ?? (data.sections.length===1 ? data.sections[0].section : ''),
    generatedAt:generatedAt(),sections,notes}
}
export function buildDeterministicStudentNarrative(student: StudentPerformanceRow, courseName: string, _cohortMedian?:number|null, scope?:ReportingScope): DiagnosticReportNarrative {
  const missed=(student.questionReview ?? []).filter(item=>item.correct<item.answered).sort((a,b)=>(b.answered-b.correct)-(a.answered-a.correct)).slice(0,5)
  const attempts=student.scopedQuestionsAttempted ?? student.questionsAttempted
  const submittedCount=student.scopedSubmittedCount ?? (attempts+(student.scopedUnscoredCount ?? 0))
  const basisWord=scope?.attemptBasis==='repeat' ? 'repeat' : scope?.attemptBasis==='all' ? 'submitted' : 'first'
  const itemWord=hasQuizScope(scope) ? 'question' : 'item'
  const sections:DiagnosticReportSection[]=[]
  if(hasQuizScope(scope)) sections.push({heading:'Questions to revisit',
    summary:missed.length ? (student.missedQuestionCount ?? missed.length)>missed.length ? `Showing ${missed.length} of ${student.missedQuestionCount} questions with answers marked incorrect.` : 'Questions with answers marked incorrect.'
      : attempts>0 ? student.questionReviewAvailable ? 'No incorrect quiz answers for these filters.' : 'Question-level review is unavailable for these answers.' : student.scopedUnscoredCount ? `No scored answers; ${student.scopedUnscoredCount} unscored answers are excluded.` : 'No quiz answers in this period.',
    bullets:[],rows:missed.map(item=>({label:item.question,value:`${item.answered-item.correct} of ${item.answered} marked incorrect`,
      detail:`${item.source} · Correct answer: ${item.correctAnswer}${item.wrongChoices.length ? ` · Recorded selections: ${item.wrongChoices.map(choice=>`${choice.text}${choice.count>1 ? ` (${choice.count} times)` : ''}`).join('; ')}` : ''}${item.missingSelectionCount ? ` · ${item.missingSelectionCount} selection${item.missingSelectionCount===1 ? '' : 's'} not recorded` : ''}${item.invalidSelectionCount ? ` · ${item.invalidSelectionCount} invalid selection${item.invalidSelectionCount===1 ? '' : 's'}` : ''}${item.keyedSelectionMarkedIncorrect ? ` · ${item.keyedSelectionMarkedIncorrect} selection${item.keyedSelectionMarkedIncorrect===1 ? '' : 's'} matched the key but ${item.keyedSelectionMarkedIncorrect===1 ? 'was' : 'were'} marked incorrect` : ''}`}))})
  sections.push({heading:'Practice activity',summary:student.hasRecordedGameplay === false ? 'No practice recorded for these filters.' : 'Activity across the selected games.',
      bullets:[...(!isBoardOnlyScope(scope)&&submittedCount>0 ? [`${submittedCount} ${basisWord} answer${submittedCount===1 ? '' : 's'}${student.scopedUniqueItemsCount === undefined ? '' : ` across ${student.scopedUniqueItemsCount} ${itemWord}${student.scopedUniqueItemsCount===1 ? '' : 's'}`}.`] : []),...(isBoardOnlyScope(scope)||(!scope?.gameType&&student.boardsCompleted>0) ? [`${student.boardsCompleted} boards solved.`] : [])]})
  const notes=isBoardOnlyScope(scope) ? [] : [`${answerLabel(scope)}. First answers and repeat answers are kept separate.`]
  if (student.scopedUnscoredCount) notes.push(`${student.scopedUnscoredCount} answers could not be scored.`)
  return {title:`${student.name} — Practice report`,subtitle:`${student.rollNumber} · ${student.section} · ${courseName}`,
    generatedAt:generatedAt(),sections,notes}
}
