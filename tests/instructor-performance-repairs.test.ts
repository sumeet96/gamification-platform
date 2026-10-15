import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregatePerformanceEvidence, type PerformanceEvidence, type EvidenceEvent } from '../lib/instructor/performance-evidence.ts'
import { parseReportingScope,validateReportingScope,formatScopeLabel,CURRENT_METRIC_VERSION } from '../lib/instructor/reporting-scope.ts'
import { formatCsvMetadataLine } from '../lib/instructor/csv-export.ts'
import { prepareReviewedReport,signReviewedReport,verifyReviewedReport,REPORT_PREVIEW_TTL_MS } from '../lib/instructor/report-snapshot.ts'
import { buildDeterministicCohortNarrative,buildDeterministicStudentNarrative } from '../lib/instructor/report-narrative.ts'
import { persistReviewedReport } from '../lib/instructor/report-generator.ts'
import { getSql } from '../lib/db/client.ts'

const now='2026-10-14T12:00:00.000Z'
const scope=(query='')=>parseReportingScope(new URLSearchParams(query),12,now)
const event=(id:string,studentId:string,itemId:string,gameType:string,correct:boolean|null,at='2026-10-12T10:00:00Z'):EvidenceEvent=>({
  id,studentId,itemId,gameType,correct,at,eventType:'question_answered',selectedOption:correct===true ? 0:1,points:0,attemptId:null,lever:'none',timeLimit:null,
})
const fixture=():PerformanceEvidence=>({
 course:{id:12,name:'Capability course',activeReleaseId:'r1'},
 roster:[{rollNumber:'R1',name:'One',section:'A',studentId:'s1',timerArm:'time-tight'},
 {rollNumber:'R2',name:'Two',section:'B',studentId:'s2',timerArm:'time-off'},
 {rollNumber:'R3',name:'Three',section:'B',studentId:'s3',timerArm:null}],
 settings:[{section:'A',timerArm:'time-tight'},{section:'B',timerArm:'time-off'}],
 releases:[{id:'r1',label:'One',publishedAt:'2026-10-01T00:00:00Z'},{id:'r2',label:'Two',publishedAt:'2026-10-10T00:00:00Z'}],
 gameStatus:[{releaseId:'r1',gameType:'quiz-normal',status:'ready'},{releaseId:'r1',gameType:'quiz-rapid',status:'ready'}],
 items:[{id:'q1',kind:'mcq',stem:'Question one',options:['Correct','Wrong'],answer:0,sourceId:'src1',sourceTitle:'Source one',releaseId:'r1'},
 {id:'q2',kind:'mcq',stem:'Question two',options:['Correct','Wrong'],answer:0,sourceId:'src2',sourceTitle:'Source two',releaseId:'r2'},
 {id:'t1',kind:'term_definition',stem:null,options:null,answer:null,sourceId:'src1',sourceTitle:'Source one',releaseId:'r1'}],
 events:[event('1','s1','q1','quiz-normal',false),event('2','s2','q2','quiz-rapid',true),event('3','s1','q1','quiz-rapid',true,'2026-10-13T10:00:00Z')],
 boards:[],
})
test('capability control: actual production aggregator reconciles first/all/repeat summary, students, sections and Quiz outcome',()=>{
 const f=fixture()
 for(const [basis,total,correct] of [['first',2,1],['all',3,2],['repeat',1,1]] as const){
  const data=aggregatePerformanceEvidence(f,scope(`basis=${basis}`))
  assert.equal(data.totalQuestionsAnswered,total)
  assert.equal(data.students.reduce((n,s)=>n+(s.scopedQuestionsAttempted??0),0),total)
  assert.equal(data.students.reduce((n,s)=>n+(s.scopedCorrectCount??0),0),correct)
  assert.equal(data.sections.reduce((n,s)=>n+s.questionsAnswered,0),total)
  assert.equal(data.gameOutcomes?.find(g=>g.gameType==='quiz')?.startedCount,total)
  assert.equal(data.gameOutcomes?.find(g=>g.gameType==='quiz')?.solvedCount,correct)
 }
})
test('normal/rapid filtering follows lifetime rank consistently through all production populations',()=>{
 const normal=aggregatePerformanceEvidence(fixture(),scope('gameType=quiz-normal'))
 assert.equal(normal.totalQuestionsAnswered,1);assert.equal(normal.accuracyDistribution?.sampleSize,1)
 assert.equal(normal.students.reduce((n,s)=>n+(s.scopedQuestionsAttempted??0),0),1)
 assert.deepEqual(normal.challengingItems.map(i=>i.itemId),['q1'])
 const rapid=aggregatePerformanceEvidence(fixture(),scope('gameType=quiz-rapid'))
 assert.equal(rapid.totalQuestionsAnswered,1);assert.deepEqual(rapid.challengingItems.map(i=>i.itemId),['q2'])
 const repeat=aggregatePerformanceEvidence(fixture(),scope('gameType=quiz-rapid&basis=repeat'))
 assert.equal(repeat.totalQuestionsAnswered,1);assert.equal(repeat.students[0].firstAttemptCount,0)
 assert.equal(repeat.students[0].firstAttemptAccuracyPct,null)
})
test('date and release refinements never rerank a retry as first; catalog choices remain whole-course',()=>{
 const data=aggregatePerformanceEvidence(fixture(),scope('from=2026-10-13&to=2026-10-13'))
 assert.equal(data.totalQuestionsAnswered,0)
 assert.equal(aggregatePerformanceEvidence(fixture(),scope('from=2026-10-13&to=2026-10-13&basis=repeat')).totalQuestionsAnswered,1)
 const section=aggregatePerformanceEvidence(fixture(),scope('section=A&releaseId=r1'))
 assert.equal(section.sections.length,1);assert.deepEqual(section.availableSections,['A','B'])
 assert.equal(section.gameOutcomes?.find(g=>g.gameType==='quiz')?.startedCount,1)
})
test('unscored choices are explicit exclusions and scored option shares reconcile with item headline',()=>{
 const f=fixture();f.events.push(event('4','s3','q2','quiz-rapid',null))
 const data=aggregatePerformanceEvidence(f,scope())
 assert.equal(data.totalQuestionsAnswered,2);assert.equal(data.scopedUnscoredAnswers,1)
 const item=data.challengingItems.find(item=>item.itemId==='q2')!
 assert.equal(item.firstAttemptCount,1);assert.equal(item.optionsDistribution[0].pct,100);assert.equal(item.unscoredCount,1)
 assert.equal(data.gameOutcomes?.find(g=>g.gameType==='quiz')?.unscoredCount,1)
 assert.equal(data.students[2].accuracyPct,null);assert.equal(data.students[2].percentileRank,undefined)
})
test('missing/invalid choices and tied wrong maxima remain visible without diagnosis',()=>{
 const f=fixture();f.events=[event('1','s1','q1','quiz-normal',false),{...event('2','s2','q1','quiz-normal',false),selectedOption:null},{...event('3','s3','q1','quiz-normal',false),selectedOption:99}]
 const item=aggregatePerformanceEvidence(f,scope()).challengingItems[0]
 assert.equal(item.firstAttemptCount,3);assert.equal(item.unselectedCount,1);assert.equal(item.invalidOptionCount,1)
 assert.equal(item.optionsDistribution.reduce((n,o)=>n+o.count,0)+item.unselectedCount!+item.invalidOptionCount!,3)
 assert.equal(item.trapDistractor,null)
})
test('term submissions never enter Quiz option review; unknown modes never enter Quiz learning',()=>{
 const f=fixture();f.events.push({...event('4','s1','t1','choose-word',true),selectedOption:null},event('5','s3','q1','quiz-debug',true))
 assert.equal(aggregatePerformanceEvidence(f,scope()).totalQuestionsAnswered,2)
 const terms=aggregatePerformanceEvidence(f,scope('gameType=choose-word'))
 assert.equal(terms.totalQuestionsAnswered,1);assert.equal(terms.challengingItems.length,0)
 assert.equal(terms.gameOutcomes?.find(g=>g.gameType==='choose-word')?.startedCount,1)
})
test('issuance/expiry are not human interaction; open starts and release-attributed board outcomes are explicit',()=>{
 const f=fixture();f.boards=[{id:'b1',studentId:'s3',gameType:'connections',openedAt:'2026-10-12T10:00:00Z',terminalAt:null,terminalReason:null,terminalSource:null,completionCorrect:null,itemIds:['q1']}]
 f.events.push({...event('4','s3','q1','connections',null),eventType:'board_token_issued',attemptId:'b1'})
 const data=aggregatePerformanceEvidence(f,scope('releaseId=r1&gameType=connections'))
 assert.equal(data.activeStudentCount,0);assert.equal(data.students[2].lastActiveAt,null)
 const board=data.gameOutcomes?.find(g=>g.gameType==='connections')!
 assert.equal(board.startedCount,1);assert.equal(board.openCount,1);assert.equal(board.solvedCount,0)
 f.events.push({...event('5','s3','q1','connections',null),eventType:'guess_submitted',attemptId:'b1'})
 assert.equal(aggregatePerformanceEvidence(f,scope('releaseId=r1&gameType=connections')).activeStudentCount,1)
})
test('current settings do not overwrite recorded event exposure; absent rates/deltas stay absent',()=>{
 const f=fixture();f.settings[0].timerArm='time-off'
 f.events[0].lever='time';f.events[0].timeLimit=30
 const data=aggregatePerformanceEvidence(f,scope())
 assert.equal(data.sections[0].currentTimerArm,'time-off');assert.equal(data.sections[0].recordedExposure?.timed,1)
 assert.equal(data.students[0].timerArm,'time-off');assert.equal(data.students[0].recordedExposure?.timed,1)
 const empty=aggregatePerformanceEvidence({...f,events:[]},scope())
 assert.equal(empty.overallAccuracyPct,null);assert.equal(empty.accuracyDistribution?.median,null);assert.equal(empty.sectionComparison?.accuracyDelta,null)
 assert.doesNotMatch(JSON.stringify(buildDeterministicCohortNarrative(empty)),/null%|undefined%|achieved \+0|cognitive friction|foundational/i)
 assert.doesNotMatch(JSON.stringify(buildDeterministicStudentNarrative(empty.students[0],empty.courseName)),/null%|undefined%/)
})
test('course-owned validation accepts capability input and rejects invalid date, format, basis, membership, control characters and asOf',()=>{
 const membership={sections:['A','B'],releaseIds:['r1','r2']}
 assert.equal(validateReportingScope(new URLSearchParams('section=A&releaseId=r1&gameType=quiz-normal&basis=repeat'),12,now,membership).valid,true)
 for(const query of ['from=2026-02-31','gameType=quiz-debug','basis=bogus','section=Other','releaseId=foreign','asOf=invalid','section=A%0D%0Aevil','from=2026-10-13T12:00:00'])
  assert.equal(validateReportingScope(new URLSearchParams(query),12,now,membership).valid,false,query)
})
test('signed preview preserves exact evidence/HTML across later changes, rejects forgery/expiry/cross-owner/course and has stable save identity',()=>{
 process.env.SESSION_SECRET='test-report-snapshot-secret-not-for-production'
 const data=aggregatePerformanceEvidence(fixture(),scope())
 const report=prepareReviewedReport(data,'i1',undefined,new Date(now))
 const token=signReviewedReport(report)
 data.overallAccuracyPct=99;data.students[0].name='Changed later'
 const restored=verifyReviewedReport(token,'i1',12,new Date(now))
 assert.equal(restored.metrics.overallAccuracyPct,50);assert.equal(restored.metrics.students[0].name,'One')
 assert.equal(restored.html,report.html);assert.equal(restored.reportId,report.reportId)
 assert.ok(restored.html.includes(data.scope!.asOf));assert.match(restored.html,/From inclusive: unbounded; To exclusive: unbounded/)
 assert.throws(()=>verifyReviewedReport(token+'x','i1',12,new Date(now)),/signature/)
 assert.throws(()=>verifyReviewedReport(token,'i2',12,new Date(now)),/belong/)
 assert.throws(()=>verifyReviewedReport(token,'i1',13,new Date(now)),/belong/)
 assert.throws(()=>verifyReviewedReport(token,'i1',12,new Date(Date.parse(now)+REPORT_PREVIEW_TTL_MS)),/expired/)
 assert.equal(restored.metricVersion,CURRENT_METRIC_VERSION)
})
test('actual persistence seam saves the preview HTML and evidence, repeats the same identity and refuses changed ownership before insertion',async()=>{
 process.env.SESSION_SECRET='test-report-snapshot-secret-not-for-production'
 const report=prepareReviewedReport(aggregatePerformanceEvidence(fixture(),scope()),'i1')
 const token=signReviewedReport(report)
 let owns=true;let calls=0;let captured:unknown[]=[]
 const sql=(async(parts:TemplateStringsArray,...values:unknown[])=>{
   const query=parts.join('?')
   calls++;captured=values
   assert.match(query,/with owned as materialized/);assert.match(query,/for update/)
   assert.match(query,/r.html_content = excluded.html_content/)
   return owns ? [{id:report.reportId}] : []
 }) as unknown as NonNullable<ReturnType<typeof getSql>>
 assert.equal(await persistReviewedReport(sql,12,'i1',token),report.reportId)
 assert.ok(captured.includes(report.html));assert.ok(captured.includes(JSON.stringify(report.metrics)))
 assert.equal(await persistReviewedReport(sql,12,'i1',token),report.reportId)
 owns=false;const before=calls
 await assert.rejects(()=>persistReviewedReport(sql,12,'i1',token),/Forbidden/)
 assert.equal(calls,before+1)
 await assert.rejects(()=>persistReviewedReport(sql,12,'i2',token),/belong/)
})
test('Match unplaced expiry pairs do not consume first response; acknowledged placements and format-specific histories survive',()=>{
 const f=fixture();f.events=[{...event('1','s1','t1','match',false),attemptId:'expired',submittedText:null},
  {...event('2','s1','t1','match',true,'2026-10-13T10:00:00Z'),submittedText:'acknowledged'},
  {...event('3','s1','t1','choose-word',true,'2026-10-13T11:00:00Z'),submittedText:'term'}]
 f.boards=[{id:'expired',studentId:'s1',gameType:'match',openedAt:'2026-10-12T09:00:00Z',terminalAt:'2026-10-12T10:00:00Z',terminalReason:'timeout',terminalSource:'expiry',completionCorrect:false,itemIds:['t1']}]
 const match=aggregatePerformanceEvidence(f,scope('gameType=match'))
 assert.equal(match.totalQuestionsAnswered,1);assert.equal(match.overallAccuracyPct,100);assert.equal(match.unsubmittedMatchPairCount,1)
 assert.equal(aggregatePerformanceEvidence(f,scope('gameType=choose-word')).totalQuestionsAnswered,1)
 assert.equal(aggregatePerformanceEvidence(f,scope('gameType=choose-word&basis=repeat')).totalQuestionsAnswered,0)
 f.events=[{...f.events[1],attemptId:'expired'}]
 const expiryPlacement=aggregatePerformanceEvidence(f,scope('gameType=match'))
 assert.equal(expiryPlacement.totalQuestionsAnswered,1);assert.equal(expiryPlacement.activeStudentCount,0)
})
test('timestamp provenance rejects host-local parsing and preserves distinct intraday windows',()=>{
 for(const asOf of ['2026-10-14T12:00:00','10/14/2026','2026-10-14','2026-02-31T12:00:00Z'])
  assert.equal(validateReportingScope(new URLSearchParams({asOf}),12,now).valid,false)
 for(const asOf of ['2026-10-14T12:00:00Z','2026-10-14T17:30:00+05:30'])
  assert.equal(validateReportingScope(new URLSearchParams({asOf}),12,now).scope.asOf,now)
 const label=(from:string,to:string)=>formatScopeLabel(scope(new URLSearchParams({from,to}).toString()))
 assert.notEqual(label('2026-10-14T10:00:00Z','2026-10-14T11:00:00Z'),label('2026-10-14T13:00:00Z','2026-10-14T14:00:00Z'))
 assert.match(label('2026-10-14T10:00:00Z','2026-10-14T11:00:00Z'),/inclusive.*exclusive.*IST/)
 assert.equal(validateReportingScope(new URLSearchParams('gameType=QUIZ&section=ALL&releaseId=ALL'),12,now,{sections:[],releaseIds:[]}).scope.gameType,'quiz')
})
test('CSV metadata with commas, quotes and newlines remains one escaped record',()=>{
 assert.equal(formatCsvMetadataLine('Course Name','Business, "Design"\r\nLab'),'"# Course Name: Business, ""Design"" Lab"')
 assert.equal(formatCsvMetadataLine('Section','A\nB'),'# Section: A B')
})
test('actual board populations distinguish starts, open as-of, solved, unsolved, expiry and endings of earlier starts',()=>{
 const f=fixture();const openedAt='2026-10-12T09:00:00Z',terminalAt='2026-10-13T10:00:00Z'
 f.boards=[
  {id:'solved',studentId:'s1',gameType:'connections',openedAt,terminalAt,terminalReason:'solved',terminalSource:'client',completionCorrect:true,itemIds:['q1']},
  {id:'unsolved',studentId:'s1',gameType:'connections',openedAt,terminalAt,terminalReason:'abandoned',terminalSource:'client',completionCorrect:false,itemIds:['q1']},
  {id:'expired',studentId:'s1',gameType:'connections',openedAt,terminalAt,terminalReason:'timeout',terminalSource:'expiry',completionCorrect:false,itemIds:['q1']},
  {id:'open',studentId:'s1',gameType:'connections',openedAt,terminalAt:null,terminalReason:null,terminalSource:null,completionCorrect:null,itemIds:['q1']},
  {id:'earlier',studentId:'s1',gameType:'connections',openedAt:'2026-10-01T00:00:00Z',terminalAt,terminalReason:'solved',terminalSource:'client',completionCorrect:true,itemIds:['q1']},
 ]
 const data=aggregatePerformanceEvidence(f,scope('gameType=connections&releaseId=r1&from=2026-10-12&to=2026-10-13'))
 const outcome=data.gameOutcomes![0]
 assert.equal(outcome.startedCount,4);assert.equal(outcome.openCount,1)
 assert.equal(outcome.solvedCount,2);assert.equal(outcome.unsolvedCount,1);assert.equal(outcome.expiredCount,1)
 assert.equal(data.activeStudentCount,0) // Attempt bookkeeping alone establishes no human interaction.
})
test('first-response ties use bigint event IDs without losing precision',()=>{
 const f=fixture();f.events=[event('9007199254740993','s1','q1','quiz-rapid',true),event('9007199254740992','s1','q1','quiz-normal',false)]
 assert.equal(aggregatePerformanceEvidence(f,scope()).overallAccuracyPct,0)
 assert.equal(aggregatePerformanceEvidence(f,scope('basis=repeat')).overallAccuracyPct,100)
})
