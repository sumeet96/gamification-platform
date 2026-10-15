import test from 'node:test'
import assert from 'node:assert/strict'
import {aggregatePerformanceEvidence,type PerformanceEvidence,type EvidenceEvent} from '../lib/instructor/performance-evidence.ts'
import {parseReportingScope} from '../lib/instructor/reporting-scope.ts'
import {prepareReviewedReport} from '../lib/instructor/report-snapshot.ts'
import {buildDeterministicCohortNarrative,buildDeterministicStudentNarrative,reportPeriod} from '../lib/instructor/factual-report-narrative.ts'
const now='2026-10-15T10:00:00Z'
const scope=(query='')=>parseReportingScope(new URLSearchParams(query),12,now)
const answer=(id:string,studentId:string,itemId:string,correct:boolean|null,selectedOption:number|null=1):EvidenceEvent=>({id,studentId,itemId,correct,selectedOption,eventType:'question_answered',gameType:'quiz-normal',at:'2026-10-14T10:00:00Z',points:0,attemptId:null,lever:'none',timeLimit:0})
const fixture=():PerformanceEvidence=>({course:{id:12,name:'Course',activeReleaseId:null},
 roster:[{rollNumber:'R1',name:'Student One',section:'A',studentId:'s1',timerArm:null},{rollNumber:'R2',name:'Student Two',section:'A',studentId:'s2',timerArm:null}],settings:[],releases:[],gameStatus:[],boards:[],
 items:[{id:'q1',kind:'mcq',stem:'First question',options:['Key one','Choice one'],answer:0,sourceId:'src',sourceTitle:'Deck',releaseId:null},{id:'q2',kind:'mcq',stem:'Second question',options:['Key two','Choice two'],answer:0,sourceId:'src',sourceTitle:'Deck',releaseId:null}],
 events:[answer('1','s1','q1',false),answer('2','s2','q2',false)]})
test('capability: student report shows only that student’s actual missed question and selection',()=>{
 const data=aggregatePerformanceEvidence(fixture(),scope())
 const report=prepareReviewedReport(data,'instructor','R1',new Date(now))
 assert.match(report.html,/First question/);assert.match(report.html,/Choice one/);assert.match(report.html,/Key one/)
 assert.doesNotMatch(report.html,/Second question|Choice two/)
 assert.equal(data.students[0].questionReview?.[0].correct,0)
 assert.equal(data.students[0].questionReview?.[0].answered,1)
})
test('report presents two distinct measures without redundant gauge, IQR, sigma, diagnosis or statistics lesson',()=>{
 assert.notEqual(reportPeriod(scope('from=2026-10-14T10:00:00Z&to=2026-10-14T11:00:00Z')),reportPeriod(scope('from=2026-10-14T13:00:00Z&to=2026-10-14T14:00:00Z')))
 const data=aggregatePerformanceEvidence(fixture(),scope())
 data.accuracyDistribution!.median=52.17391304347826
 for(const report of [prepareReviewedReport(data,'instructor',undefined,new Date(now)),prepareReviewedReport(data,'instructor','R1',new Date(now))]){
  assert.equal((report.html.match(/class="metric-card"/g)||[]).length,2)
  assert.doesNotMatch(report.html,/<svg|IQR|σ|μ|Interpretation limits|descriptive statistics|52\.173913|Scoped response evidence/)
  assert.match(report.html,/<details class="report-details"><summary>Report details/)
  assert.doesNotMatch(report.html,/<details[^>]+open/)
  assert.match(report.html,/class="print-provenance"/);assert.match(report.html,/Data through:/)
  assert.ok(report.html.includes(data.scope!.asOf))
 }
 const narrative=buildDeterministicCohortNarrative(data)
 assert.equal(narrative.sections.find(section=>section.heading==='Student results')?.rows?.length,2)
 assert.equal(narrative.sections[0].rows?.[0].detail?.includes('1 student'),true)
})
test('missing and invalid selections do not disappear when the same item has valid incorrect selections',()=>{
 const f=fixture();f.events=[answer('1','s1','q1',false),answer('2','s1','q1',false,null),answer('3','s1','q1',false,99),answer('4','s1','q1',false,0)]
 const data=aggregatePerformanceEvidence(f,scope('basis=all'))
 const item=data.students[0].questionReview![0]
 assert.equal(item.missingSelectionCount,1);assert.equal(item.invalidSelectionCount,1);assert.equal(item.keyedSelectionMarkedIncorrect,1)
 const report=prepareReviewedReport(data,'instructor','R1',new Date(now))
 assert.match(report.html,/1 selection not recorded/);assert.match(report.html,/1 invalid selection/)
 assert.match(report.html,/matched the key but was marked incorrect/)
 const classReport=prepareReviewedReport(data,'instructor',undefined,new Date(now))
 assert.match(classReport.html,/1 selection not recorded/);assert.match(classReport.html,/1 invalid selection/)
 assert.match(classReport.html,/matched the key but was marked incorrect/)
 assert.equal(data.challengingItems[0].keyedSelectionMarkedIncorrectCount,1)
 f.items[0].answer=null
 assert.equal(aggregatePerformanceEvidence(f,scope('basis=all')).students[0].questionReview![0].keyedSelectionMarkedIncorrect,0)
 assert.equal(aggregatePerformanceEvidence(f,scope('basis=all')).challengingItems[0].keyedSelectionMarkedIncorrectCount,0)
})
test('student practice counts follow selected answer basis and omit irrelevant zero boards for Quiz',()=>{
 const f=fixture();f.events=[answer('1','s1','q1',false),answer('2','s1','q1',true,0),answer('3','s1','q2',null)]
 for(const [basis,total,unique,label] of [['first',2,2,'first'],['repeat',1,1,'repeat'],['all',3,2,'submitted']] as const){
  const data=aggregatePerformanceEvidence(f,scope(`basis=${basis}&gameType=quiz`)),student=data.students[0]
  assert.equal(student.scopedSubmittedCount,total);assert.equal(student.scopedUniqueItemsCount,unique)
  const activity=buildDeterministicStudentNarrative(student,data.courseName,undefined,data.scope).sections.find(section=>section.heading==='Practice activity')!
  assert.equal(activity.bullets[0],`${total} ${label} answer${total===1 ? '' : 's'} across ${unique} question${unique===1 ? '' : 's'}.`)
  assert.doesNotMatch(activity.bullets.join(' '),/boards solved/)
 }
 const empty=aggregatePerformanceEvidence(f,scope('gameType=quiz-rapid'))
 assert.deepEqual(buildDeterministicStudentNarrative(empty.students[0],'Course',undefined,empty.scope).sections.find(section=>section.heading==='Practice activity')!.bullets,[])
})
test('all-correct student has an available review with no missed questions; per-student payload is capped at five actual misses',()=>{
 const f=fixture();f.events=[answer('1','s1','q1',true,0)]
 let data=aggregatePerformanceEvidence(f,scope())
 assert.equal(data.students[0].questionReviewAvailable,true)
 assert.deepEqual(data.students[0].questionReview,[])
 assert.match(prepareReviewedReport(data,'i','R1',new Date(now)).html,/No incorrect quiz answers/)
 f.items=Array.from({length:12},(_,index)=>({...f.items[0],id:'q'+index,stem:'Question '+index}))
 f.events=f.items.map((item,index)=>answer(String(index+1),'s1',item.id,false,1))
 data=aggregatePerformanceEvidence(f,scope())
 assert.equal(data.students[0].questionReview?.length,5)
 assert.equal(data.students[0].missedQuestionCount,12)
 assert.equal(data.students[0].scopedQuestionsAttempted,12)
})
test('unscored-only responses are not misrepresented as no answers or an upcoming scoring promise',()=>{
 const f=fixture();f.events=[answer('1','s1','q1',null)]
 const data=aggregatePerformanceEvidence(f,scope())
 for(const report of [prepareReviewedReport(data,'instructor',undefined,new Date(now)),prepareReviewedReport(data,'instructor','R1',new Date(now))]){
  assert.match(report.html,/Not scored/);assert.match(report.html,/1 unscored/)
  assert.doesNotMatch(report.html,/<div class="metric-value">0%|Awaiting scoring|not yet scored/)
 }
})
test('Connections and Crossword reports show board facts and no quiz accuracy or answer-basis explanation',()=>{
 for(const game of ['connections','crossword']){
  const data=aggregatePerformanceEvidence(fixture(),scope('gameType='+game))
  const report=prepareReviewedReport(data,'instructor',undefined,new Date(now))
  const main=report.html.slice(report.html.indexOf('<main'),report.html.indexOf('<details'))
  assert.match(main,/boards solved|Boards started/);assert.doesNotMatch(main,/Quiz|Questions to revisit|No .* answers/)
  const student=buildDeterministicStudentNarrative(data.students[0],data.courseName,undefined,data.scope)
  assert.doesNotMatch(JSON.stringify(student),/quiz|First answers|submitted answers|boards completed/i)
 }
})
test('teacher-supplied names, questions and recorded selections are escaped in the new structured rows',()=>{
 const f=fixture();f.roster[0].name='<img src=x onerror=alert(1)>';f.items[0].stem='<script>alert(2)</script>';f.items[0].options![1]='<svg onload=alert(3)>'
 const report=prepareReviewedReport(aggregatePerformanceEvidence(f,scope()),'i','R1',new Date(now))
 assert.doesNotMatch(report.html,/<img src=x|<script>alert|<svg onload/)
 assert.match(report.html,/&lt;img src=x onerror=alert\(1\)&gt;/)
 assert.match(report.html,/&lt;script&gt;alert\(2\)&lt;\/script&gt;/)
 assert.match(report.html,/&lt;svg onload=alert\(3\)&gt;/)
})
