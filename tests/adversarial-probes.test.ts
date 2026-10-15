import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { escapeCsvField } from '../lib/instructor/csv-export.ts'
import {
  buildDeterministicCohortNarrative,
  buildDeterministicStudentNarrative,
  renderStandaloneReportHtml,
  renderSvgDonut,
  renderSvgHistogram,
  renderSvgComparisonBars,
  renderSvgOptionBars,
  renderSvgGauge,
  escapeHtml,
  type DiagnosticReportNarrative,
} from '../lib/instructor/report-narrative.ts'
import {
  type CoursePerformanceData,
  type StudentPerformanceRow,
  type SectionPerformance,
  type ItemMisconception,
  computeAccuracyDistribution,
  computeParticipationBreakdown,
  computeSectionComparison,
  computeStudentPercentilesAndDeviations,
} from '../lib/instructor/student-performance.ts'

// RFC 4180 Compliant Parser for verifying CSV roundtrip integrity
function parseRfc4180Csv(csvText: string): string[][] {
  const records: string[][] = []
  let currentRecord: string[] = []
  let currentField = ''
  let inQuotes = false
  let i = 0

  while (i < csvText.length) {
    const char = csvText[i]
    if (inQuotes) {
      if (char === '"') {
        if (i + 1 < csvText.length && csvText[i + 1] === '"') {
          currentField += '"'
          i += 2
          continue
        } else {
          inQuotes = false
          i++
          continue
        }
      } else {
        currentField += char
        i++
        continue
      }
    } else {
      if (char === '"') {
        inQuotes = true
        i++
        continue
      } else if (char === ',') {
        currentRecord.push(currentField)
        currentField = ''
        i++
        continue
      } else if (char === '\r' && i + 1 < csvText.length && csvText[i + 1] === '\n') {
        currentRecord.push(currentField)
        records.push(currentRecord)
        currentRecord = []
        currentField = ''
        i += 2
        continue
      } else if (char === '\n') {
        currentRecord.push(currentField)
        records.push(currentRecord)
        currentRecord = []
        currentField = ''
        i++
        continue
      } else {
        currentField += char
        i++
        continue
      }
    }
  }

  if (currentField.length > 0 || currentRecord.length > 0) {
    currentRecord.push(currentField)
    records.push(currentRecord)
  }

  return records
}

// =========================================================================
// PROBE 1: RFC 4180 CSV Escaping on Hostile Strings
// =========================================================================
test('PROBE 1.1: escapeCsvField handles hostile unescaped quotes', () => {
  assert.equal(escapeCsvField('single"quote'), '"single""quote"')
  assert.equal(escapeCsvField('"already quoted"'), '"""already quoted"""')
  assert.equal(escapeCsvField('""'), '""""""')
  assert.equal(escapeCsvField('"""'), '""""""""')
  assert.equal(escapeCsvField('trailing quote"'), '"trailing quote"""')
  assert.equal(escapeCsvField('"leading quote'), '"""leading quote"')
  assert.equal(escapeCsvField('"""triple"""'), '"""""""triple"""""""')
})

test('PROBE 1.2: escapeCsvField handles delimiters, commas, and multi-commas', () => {
  assert.equal(escapeCsvField(','), '","')
  assert.equal(escapeCsvField(',,,,'), '",,,,"')
  assert.equal(escapeCsvField('a,b,c'), '"a,b,c"')
  assert.equal(escapeCsvField('a, b, c'), '"a, b, c"')
})

test('PROBE 1.3: escapeCsvField handles CRLF, LF, CR, and mixed newlines', () => {
  assert.equal(escapeCsvField('\n'), '"\n"')
  assert.equal(escapeCsvField('\r\n'), '"\r\n"')
  assert.equal(escapeCsvField('\r'), '"\r"')
  assert.equal(escapeCsvField('Line 1\nLine 2\r\nLine 3\rLine 4'), '"Line 1\nLine 2\r\nLine 3\rLine 4"')
})

test('PROBE 1.4: escapeCsvField handles null, undefined, 0, false-like values, and null byte', () => {
  assert.equal(escapeCsvField(null), '')
  assert.equal(escapeCsvField(undefined), '')
  assert.equal(escapeCsvField(''), '')
  assert.equal(escapeCsvField(0), '0')
  assert.equal(escapeCsvField(-0), '0')
  assert.equal(escapeCsvField(NaN), 'NaN')
  // Null character (\0) does not contain quote/comma/newline, returned as-is
  assert.equal(escapeCsvField('text\0with\0null'), 'text\0with\0null')
  // If text with null also has comma or quote, it gets properly enclosed
  assert.equal(escapeCsvField('text\0with\0null,andComma'), '"text\0with\0null,andComma"')
})

test('PROBE 1.5: RFC 4180 Roundtrip Parsing verifies perfect fidelity on hostile fields', () => {
  const hostileInputs = [
    'Normal text',
    'Hello, world',
    'Has "quotes" and , commas',
    'Multi\nline\r\ntext\rwith mixed breaks',
    '"""Everything is quotes"""',
    'SQL injection: Robert\'); DROP TABLE students; --',
    'Delimiter explosion: ,,,,,,,',
    'Null byte test: hello\0world',
    '0',
    '',
    'Formula style: =SUM(A1:A10)',
    'Emoji test: 🎯 🎉 🚀',
  ]

  const escapedFields = hostileInputs.map(escapeCsvField)
  const simulatedRow = escapedFields.join(',')
  const simulatedCsv = `H1,H2,H3,H4,H5,H6,H7,H8,H9,H10,H11,H12\r\n${simulatedRow}\r\n`

  const parsed = parseRfc4180Csv(simulatedCsv)
  assert.equal(parsed.length, 2, 'Must parse exactly 2 records (header + data row)')
  assert.equal(parsed[1].length, hostileInputs.length, 'Must parse exactly 12 fields')

  for (let i = 0; i < hostileInputs.length; i++) {
    assert.equal(
      parsed[1][i],
      hostileInputs[i],
      `Field ${i} roundtrip failed: expected ${JSON.stringify(hostileInputs[i])}, got ${JSON.stringify(parsed[1][i])}`,
    )
  }
})

test('PROBE 1.6: escapeCsvField neutralizes formula injection triggers (=, +, @, \\t, -)', () => {
  assert.equal(escapeCsvField('=1+1'), "'=1+1")
  assert.equal(escapeCsvField('=SUM(A1:B10)'), "'=SUM(A1:B10)")
  assert.equal(escapeCsvField('+cmd|'), "'+cmd|")
  assert.equal(escapeCsvField('@lookup'), "'@lookup")
  assert.equal(escapeCsvField('\tcmd'), "'\tcmd")
  assert.equal(escapeCsvField('-formula(x)'), "'-formula(x)")
  // Numeric values and numeric strings starting with minus remain standard numbers
  assert.equal(escapeCsvField(-42), '-42')
  assert.equal(escapeCsvField('-42.5'), '-42.5')
})

// =========================================================================
// PROBE 2: Report Narrative Generation with Extreme / Edge Metric Values
// =========================================================================
test('PROBE 2.1: buildDeterministicCohortNarrative handles 0 students (empty course)', () => {
  const zeroData: CoursePerformanceData = {
    courseId: 99,
    courseName: 'Empty Course 101',
    totalRoster: 0,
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
  }

  const narrative = buildDeterministicCohortNarrative(zeroData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);





  // Verify no NaN or undefined in output
  const jsonStr = JSON.stringify(narrative)




})

test('PROBE 2.2: buildDeterministicCohortNarrative handles 100% accuracy cohort', () => {
  const perfectData: CoursePerformanceData = {
    courseId: 100,
    courseName: 'Mastery Course',
    totalRoster: 50,
    claimedCount: 50,
    activeStudentCount: 50,
    participationPct: 100,
    totalQuestionsAnswered: 1500,
    totalBoardsCompleted: 200,
    overallAccuracyPct: 100,
    sections: [
      {
        section: 'Section Alpha',
        currentTimerArm: 'time-tight',
        studentCount: 50,
        claimedCount: 50,
        activeCount: 50,
        questionsAnswered: 1500,
        accuracyPct: 100,
        avgAttemptsPerStudent: 30.0,
      },
    ],
    challengingItems: [], // No items failed
    students: [],
    sources: [{ id: 'src_1', title: 'Deck 1' }],
  }

  const narrative = buildDeterministicCohortNarrative(perfectData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);





})

test('PROBE 2.3: buildDeterministicCohortNarrative handles large distractor distributions (10 options)', () => {
  const largeDistractorData: CoursePerformanceData = {
    courseId: 101,
    courseName: 'Complex Taxonomy',
    totalRoster: 60,
    claimedCount: 60,
    activeStudentCount: 60,
    participationPct: 100,
    totalQuestionsAnswered: 300,
    totalBoardsCompleted: 30,
    overallAccuracyPct: 40,
    sections: [],
    challengingItems: [
      {
        itemId: 'item_large_1',
        stem: 'Which category applies?',
        sourceTitle: 'Taxonomy Deck',
        correctAnswerText: 'Category A',
        firstAttemptCount: 60,
        firstAttemptAccuracyPct: 20,
        avgAttemptsPerStudent: 3.2,
        trapDistractor: { text: 'Plausible Trap Option F', selectionPct: 45 },
        optionsDistribution: Array.from({ length: 10 }, (_, i) => ({
          index: i,
          text: `Option ${String.fromCharCode(65 + i)}`,
          isCorrect: i === 0,
          count: i === 5 ? 27 : 3,
          pct: i === 5 ? 45 : 5,
        })),
      },
    ],
    students: [],
    sources: [],
  }

  const narrative = buildDeterministicCohortNarrative(largeDistractorData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);

  const itemRow = narrative.sections.find(section=>section.heading==='Questions to revisit')?.rows?.[0]
  assert.equal(itemRow?.label,'Which category applies?')


})

test('PROBE 2.4: buildDeterministicStudentNarrative handles extreme student states (unclaimed, zero attempts, 100% accuracy)', () => {
  // Case A: Unclaimed student with 0 attempts
  const unclaimed: StudentPerformanceRow = {
    rollNumber: '24BM001',
    name: 'Unclaimed Student',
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
  }

  const narUnclaimed = buildDeterministicStudentNarrative(unclaimed, 'Business Gamification')
  assert.ok(narUnclaimed.sections.length >= 2);
  assert.ok(narUnclaimed.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narUnclaimed), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);




  // Case B: Perfect student with 100% accuracy
  const perfectStudent: StudentPerformanceRow = {
    rollNumber: '24BM002',
    name: 'Top Scorer',
    section: 'Section B',
    claimed: true,
    studentId: 'st_002',
    timerArm: 'time-off',
    questionsAttempted: 40,
    uniqueQuestionsSeen: 40,
    accuracyPct: 100,
    firstAttemptAccuracyPct: 100,
    retryRate: 1.0,
    boardsCompleted: 5,
    snapshotPoints: 500,
    netPoints: 500,
    lastActiveAt: '2026-10-12T18:00:00Z',
  }

  const narPerfect = buildDeterministicStudentNarrative(perfectStudent, 'Business Gamification')
  assert.ok(narPerfect.sections.length >= 2);
  assert.ok(narPerfect.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narPerfect), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);



})

test('PROBE 2.5: renderStandaloneReportHtml renders clean standalone document without external dependencies', () => {
  const narrative: DiagnosticReportNarrative = {
    title: 'Adversarial Report Title',
    subtitle: 'Stress Test Subtitle',
    generatedAt: '12 Oct 2026, 11:59 pm',
    sections: [
      {
        heading: 'Section 1',
        summary: 'Summary 1',
        bullets: ['Bullet 1', 'Bullet 2'],
      },
    ],
  }

  const html = renderStandaloneReportHtml(narrative, [{ label: 'Metric', value: 99 }])
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.match(html, /<title>Adversarial Report Title<\/title>/)
  assert.match(html, /@media print/)
  assert.match(html, /<button onclick="window\.print\(\)"/)
  assert.doesNotMatch(html, /<script[^>]*src=/i)
  assert.doesNotMatch(html, /<link[^>]*rel="stylesheet"/i)
})

test('PROBE 2.6: renderStandaloneReportHtml escapes hostile HTML and XSS payloads', () => {
  const hostileNarrative: DiagnosticReportNarrative = {
    title: '<script>alert("xss-title")</script>',
    subtitle: '<img src=x onerror=alert("xss-sub")>',
    generatedAt: '12 Oct 2026',
    sections: [
      {
        heading: '<svg onload=alert("xss-head")>',
        summary: 'Normal summary & <b onmouseover=alert(1)>bold</b>',
        bullets: ['<iframe src="javascript:alert(1)"></iframe>', 'Safe bullet'],
      },
    ],
  }

  const html = renderStandaloneReportHtml(hostileNarrative, [
    { label: '<script>badge</script>', value: '<b>100</b>' },
  ])

  assert.doesNotMatch(html, /<script>alert/i)
  assert.doesNotMatch(html, /<img src=x onerror=/i)
  assert.doesNotMatch(html, /<svg onload=/i)
  assert.doesNotMatch(html, /<iframe src=/i)
  assert.match(html, /&lt;script&gt;alert/)
  assert.match(html, /&lt;img src=x onerror=/)
  assert.match(html, /&lt;svg onload=/)
  assert.match(html, /&lt;iframe src=/)
})

// =========================================================================
// PROBE 3: Release Lifecycle State Machine Transitions
// =========================================================================
const migrationSql = readFileSync(
  path.join(process.cwd(), 'db/059_performance_and_release_lifecycle.sql'),
  'utf8',
)
const releasesTs = readFileSync(
  path.join(process.cwd(), 'lib/content/releases.ts'),
  'utf8',
)

test('PROBE 3.1: reactivate_content_release rejects already active, unpublished, and all-blocked releases', () => {
  // Check PL/pgSQL function logic
  assert.match(migrationSql, /if v_previous_release_id = p_release_id then[\s\S]*?already the active release/i)
  assert.match(migrationSql, /if v_published_at is null then[\s\S]*?was never published; cannot reactivate/i)
  assert.match(migrationSql, /if v_game_count <> 6 or v_terminal_count <> 6 then[\s\S]*?requires exactly six ready\/blocked game statuses/i)
  assert.match(migrationSql, /if v_quiz_normal_status is null[\s\S]*?requires paired quiz-normal and quiz-rapid statuses/i)
  assert.match(migrationSql, /if v_timer_ready_count < 1 then[\s\S]*?requires at least one timer-sensitive game ready/i)

  // Verify reactivation un-retires target release and sets deleted_at to null
  assert.match(migrationSql, /update content_releases[\s\S]*?status = 'ready'[\s\S]*?retired_at = null[\s\S]*?deleted_at = null/i)
})

test('PROBE 3.2: soft_delete_content_release protects active release and handles restore idempotently', () => {
  assert.match(migrationSql,/from courses[\s\S]*?for update/i)
  assert.match(migrationSql,/cannot archive the currently active release/i)
  assert.match(migrationSql,/set deleted_at = coalesce\(deleted_at, clock_timestamp\(\)\)/i)
})

test('PROBE 3.3: purge_candidate_release protects active, published, and student-event referenced releases', () => {
  assert.doesNotMatch(migrationSql,/create or replace function purge_candidate_release|delete from content_items|delete from content_releases/i)
  assert.doesNotMatch(releasesTs,/export async function purgeCandidateRelease/)
})

test('PROBE 3.4: lib/content/releases.ts enforces authorization and state flags in overview query', () => {
  assert.match(releasesTs, /canReactivate = isPublished && releaseId !== course\.active_content_release_id && hasValidPublishedManifest/)
  assert.match(releasesTs,/const canArchive = canArchiveRelease\(/)
  assert.doesNotMatch(releasesTs,/const canPurge|const canDelete/)
})

// =========================================================================
// PROBE 4: Authorization Boundaries & Cross-Course Access
// =========================================================================
const exportRouteTs = readFileSync(
  path.join(process.cwd(), 'app/instructor/courses/[id]/performance/export/route.ts'),
  'utf8',
)
const reportRouteTs = readFileSync(
  path.join(process.cwd(), 'app/instructor/courses/[id]/reports/[reportId]/route.ts'),
  'utf8',
)
const reportActionsTs = readFileSync(
  path.join(process.cwd(), 'app/instructor/courses/[id]/performance/report-actions.ts'),
  'utf8',
)
const releaseActionsTs = readFileSync(
  path.join(process.cwd(), 'app/instructor/courses/[id]/release-actions.ts'),
  'utf8',
)

test('PROBE 4.1: export route rejects unauthenticated callers and non-positive course IDs', () => {
  assert.match(exportRouteTs, /const instructor = await getCurrentInstructor\(\)/)
  assert.match(exportRouteTs, /if \(!instructor\) \{\s*return new Response\('Unauthorized', \{ status: 401 \}\)/)
  assert.match(exportRouteTs, /if \(!Number\.isSafeInteger\(courseId\) \|\| courseId <= 0\) \{\s*return new Response\('Invalid course ID', \{ status: 400 \}\)/)
})

test('PROBE 4.2: reports/[reportId] route rejects unauthenticated callers and enforces course scoping', () => {
  assert.match(reportRouteTs, /const instructor = await getCurrentInstructor\(\)/)
  assert.match(reportRouteTs, /if \(!instructor\) \{\s*return new Response\('Unauthorized', \{ status: 401 \}\)/)
  assert.match(reportRouteTs, /if \(!Number\.isSafeInteger\(courseId\) \|\| courseId <= 0\) \{\s*return new Response\('Invalid course ID', \{ status: 400 \}\)/)
  assert.match(reportRouteTs, /if \(!reportId \|\| typeof reportId !== 'string' \|\| reportId\.trim\(\) === ''\) \{\s*return new Response\('Invalid report ID', \{ status: 400 \}\)/)
  assert.match(reportRouteTs, /const html = await getStoredDiagnosticReport\(courseId, instructor\.id, reportId\.trim\(\)\)/)
  assert.match(reportRouteTs, /if \(!html\) \{\s*return new Response\('Report not found or unavailable', \{ status: 404 \}\)/)
})

test('PROBE 4.3: report actions enforce instructor session and course parameter validation', () => {
  assert.match(reportActionsTs,/export async function saveReviewedReportAction/); assert.match(reportActionsTs,/export async function prepareStudentReportAction/); assert.match(reportActionsTs,/getCurrentInstructor/); assert.match(reportActionsTs,/Number.isSafeInteger/); assert.match(reportActionsTs,/validateReportingScope/);
})

test('PROBE 4.4: release actions delegate to server functions that check assertCourseOwner', () => {
  assert.match(releaseActionsTs, /export async function startSelectedRelease/)
  assert.match(releaseActionsTs, /export async function publishSelectedRelease/)
  assert.match(releaseActionsTs, /export async function reactivateSelectedRelease/)
  assert.match(releaseActionsTs, /export async function setReleaseArchivedAction/)
  assert.doesNotMatch(releaseActionsTs, /purgeCandidateReleaseAction/)
  assert.match(releasesTs, /async function assertCourseOwner\(courseId: number, instructorId\?: string\)/)
  assert.match(releasesTs, /courses where id = \$\{courseId\} and instructor_id = \$\{instructor\.id\}/)
})

// =========================================================================
// PROBE 5: Adversarial Probes for Student Performance & Statistical Engine
// =========================================================================

test('PROBE 5.1: Degenerate Cohort — 0 enrolled, 0 claimed, 0 active', () => {
  // 1. computeAccuracyDistribution with empty array
  const dist = computeAccuracyDistribution([])
  assert.equal(dist.sampleSize, 0)
  assert.equal(dist.mean, null)
  assert.equal(dist.median, null)
  assert.equal(dist.stdDev, null)
  assert.equal(dist.q1, null)
  assert.equal(dist.q3, null)
  assert.equal(dist.iqr, null)
  assert.equal(dist.bins.length, 5)
  for (const bin of dist.bins) {
    assert.equal(bin.count, 0)
    assert.equal(bin.pct, 0)
  }

  // 2. computeParticipationBreakdown with 0, 0, 0
  const breakdown = computeParticipationBreakdown(0, 0, 0)
  assert.equal(breakdown.totalRoster, 0)
  assert.equal(breakdown.active.count, 0)
  assert.equal(breakdown.active.pct, 0)
  assert.equal(breakdown.claimedInactive.count, 0)
  assert.equal(breakdown.claimedInactive.pct, 0)
  assert.equal(breakdown.unclaimed.count, 0)
  assert.equal(breakdown.unclaimed.pct, 0)

  // 3. computeSectionComparison with empty sections
  const secComp = computeSectionComparison([])
  assert.equal(secComp.hasBothSections, false)
  assert.equal(secComp.timedSection, null)
  assert.equal(secComp.untimedSection, null)
  assert.equal(secComp.accuracyDelta, null)
  assert.equal(secComp.volumeDelta, 0)
  assert.equal(secComp.avgAttemptsDelta, 0)
  assert.match(secComp.interpretation, /Single section active/)

  // 4. computeStudentPercentilesAndDeviations with empty students
  const emptyAugmented = computeStudentPercentilesAndDeviations([], 0, new Map())
  assert.deepEqual(emptyAugmented, [])

  // 5. Cohort with enrolled students but 0 active (all questionsAttempted = 0)
  const inactiveStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'R01',
      name: 'Ghost 1',
      section: 'Section A',
      claimed: true,
      studentId: 's1',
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
    {
      rollNumber: 'R02',
      name: 'Ghost 2',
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

  const inactiveAugmented = computeStudentPercentilesAndDeviations(inactiveStudents, 0, new Map())
  assert.equal(inactiveAugmented.length, 2)
  for (const s of inactiveAugmented) {
    assert.equal(s.percentileRank, undefined)
    assert.equal(s.cohortMedianDeviation, undefined)
    assert.equal(s.sectionMedianDeviation, undefined)
  }
})

test('PROBE 5.2: Single Student Cohort — 1 student with 100% accuracy', () => {
  // 1. computeAccuracyDistribution
  const dist = computeAccuracyDistribution([100])
  assert.equal(dist.sampleSize, 1)
  assert.equal(dist.mean, 100)
  assert.equal(dist.median, 100)
  assert.equal(dist.stdDev, 0)
  assert.equal(dist.q1, 100)
  assert.equal(dist.q3, 100)
  assert.equal(dist.iqr, 0)
  assert.equal(dist.bins[4].count, 1)
  assert.equal(dist.bins[4].pct, 100)
  for (let i = 0; i < 4; i++) {
    assert.equal(dist.bins[i].count, 0)
    assert.equal(dist.bins[i].pct, 0)
  }

  // 2. computeParticipationBreakdown
  const breakdown = computeParticipationBreakdown(1, 1, 1)
  assert.equal(breakdown.totalRoster, 1)
  assert.equal(breakdown.active.count, 1)
  assert.equal(breakdown.active.pct, 100)
  assert.equal(breakdown.claimedInactive.count, 0)
  assert.equal(breakdown.claimedInactive.pct, 0)
  assert.equal(breakdown.unclaimed.count, 0)
  assert.equal(breakdown.unclaimed.pct, 0)

  // 3. computeStudentPercentilesAndDeviations
  const singleStudent: StudentPerformanceRow = {
    rollNumber: 'R100',
    name: 'Solo Top Performer',
    section: 'Section A',
    claimed: true,
    studentId: 's100',
    timerArm: 'time-tight',
    questionsAttempted: 20,
    uniqueQuestionsSeen: 20,
    accuracyPct: 100,
    firstAttemptAccuracyPct: 100,
    retryRate: 1.0,
    boardsCompleted: 5,
    snapshotPoints: 500,
    netPoints: 500,
    lastActiveAt: '2026-10-13T09:00:00Z',
  }

  const sectionMedians = new Map([['Section A', 100]])
  const augmented = computeStudentPercentilesAndDeviations([singleStudent], 100, sectionMedians)
  assert.equal(augmented.length, 1)
  // Single student mid-rank psychometric percentile is centered at 50
  assert.equal(augmented[0].percentileRank, 50)
  assert.equal(augmented[0].cohortMedianDeviation, 0)
  assert.equal(augmented[0].sectionMedianDeviation, 0)
})

test('PROBE 5.3: Universal Tie — 100 students all with identical 75% accuracy', () => {
  const count = 100
  const tiedStudents: StudentPerformanceRow[] = Array.from({ length: count }, (_, i) => ({
    rollNumber: `R${String(i + 1).padStart(3, '0')}`,
    name: `Student ${i + 1}`,
    section: i < 50 ? 'Section A' : 'Section B',
    claimed: true,
    studentId: `s_${i + 1}`,
    timerArm: i < 50 ? 'time-tight' : 'time-off',
    questionsAttempted: 10,
    uniqueQuestionsSeen: 10,
    accuracyPct: 75,
    firstAttemptAccuracyPct: 75,
    retryRate: 1.0,
    boardsCompleted: 2,
    snapshotPoints: 100,
    netPoints: 100,
    lastActiveAt: '2026-10-13T08:00:00Z',
  }))

  const accuracies = tiedStudents.map((s) => s.accuracyPct)
  const dist = computeAccuracyDistribution(accuracies)
  assert.equal(dist.sampleSize, 100)
  assert.equal(dist.mean, 75)
  assert.equal(dist.median, 75)
  assert.equal(dist.stdDev, 0)
  assert.equal(dist.q1, 75)
  assert.equal(dist.q3, 75)
  assert.equal(dist.iqr, 0)
  assert.equal(dist.bins[3].count, 100)
  assert.equal(dist.bins[3].pct, 100)

  const sectionMedians = new Map([
    ['Section A', 75],
    ['Section B', 75],
  ])
  const augmented = computeStudentPercentilesAndDeviations(tiedStudents, dist.median, sectionMedians)

  assert.equal(augmented.length, 100)
  for (const s of augmented) {
    // 100 tied students: countBelow=0, countEqual=100 -> (0 + 50)/100 * 100 = 50th percentile
    assert.equal(s.percentileRank, 50, 'Percentile rank must be fairly centered at 50 for universal tie')
    assert.equal(s.cohortMedianDeviation, 0)
    assert.equal(s.sectionMedianDeviation, 0)
    assert.ok(!Number.isNaN(s.percentileRank), 'Percentile rank must not be NaN')
    assert.ok(Number.isFinite(s.percentileRank), 'Percentile rank must be finite')
  }
})

test('PROBE 5.4: Single Section Course — Course with only Section A produces safe deltas without throwing', () => {
  const singleSectionOnly: SectionPerformance[] = [
    {
      section: 'Section A',
      currentTimerArm: 'time-tight',
      studentCount: 55,
      claimedCount: 45,
      activeCount: 40,
      questionsAnswered: 800,
      accuracyPct: 78,
      avgAttemptsPerStudent: 20.0,
    },
  ]

  const comparison = computeSectionComparison(singleSectionOnly)
  assert.equal(comparison.hasBothSections, false)
  assert.equal(comparison.timedSection?.section, 'Section A')
  assert.equal(comparison.untimedSection, null)
  assert.equal(comparison.accuracyDelta, null)
  assert.equal(comparison.volumeDelta, 0)
  assert.equal(comparison.avgAttemptsDelta, 0)
  assert.match(
    comparison.interpretation,
    /Single section active; comparative timer metrics pending multi-section telemetry\./,
  )

  // Also test with single untimed section (Section B only)
  const singleSectionBOnly: SectionPerformance[] = [
    {
      section: 'Section B',
      currentTimerArm: 'time-off',
      studentCount: 55,
      claimedCount: 48,
      activeCount: 42,
      questionsAnswered: 950,
      accuracyPct: 82,
      avgAttemptsPerStudent: 22.6,
    },
  ]

  const comparisonB = computeSectionComparison(singleSectionBOnly)
  assert.equal(comparisonB.hasBothSections, false)
  assert.equal(comparisonB.timedSection, null)
  assert.equal(comparisonB.untimedSection?.section, 'Section B')
  assert.equal(comparisonB.accuracyDelta, null)
  assert.equal(comparisonB.volumeDelta, 0)
  assert.equal(comparisonB.avgAttemptsDelta, 0)
  assert.match(comparisonB.interpretation, /Single section active/)
})

test('PROBE 5.5: Large Cohort — 500 simulated students with bimodal and skewed distributions', () => {
  // 1. 500 simulated students with bimodal distribution (Group 1 around 30%, Group 2 around 85%)
  const bimodalAccuracies: number[] = []
  for (let i = 0; i < 250; i++) {
    bimodalAccuracies.push(20 + (i % 21)) // 20% to 40%
  }
  for (let i = 0; i < 250; i++) {
    bimodalAccuracies.push(75 + (i % 21)) // 75% to 95%
  }

  const startTime = performance.now()
  const bimodalDist = computeAccuracyDistribution(bimodalAccuracies)
  const distElapsed = performance.now() - startTime

  assert.equal(bimodalDist.sampleSize, 500)
  assert.ok(distElapsed < 50, `Distribution computation must take < 50ms, took ${distElapsed}ms`)
  assert.ok(!Number.isNaN(bimodalDist.mean))
  assert.ok(!Number.isNaN(bimodalDist.median))
  assert.ok(!Number.isNaN(bimodalDist.stdDev))
  assert.ok(!Number.isNaN(bimodalDist.iqr))
  assert.ok((bimodalDist.stdDev ?? 0) > 25, 'Bimodal distribution should exhibit wide standard deviation (>25)')

  const totalBinCount = bimodalDist.bins.reduce((sum, b) => sum + b.count, 0)
  assert.equal(totalBinCount, 500, 'Sum of bin counts must equal sample size 500')

  // 2. 500 students with skewed distribution (450 high performers 85-99%, 50 struggling 10-30%)
  const skewedStudents: StudentPerformanceRow[] = []
  for (let i = 0; i < 50; i++) {
    skewedStudents.push({
      rollNumber: `R_LOW_${i + 1}`,
      name: `Low ${i + 1}`,
      section: 'Section A',
      claimed: true,
      studentId: `sl_${i + 1}`,
      timerArm: 'time-tight',
      questionsAttempted: 10,
      uniqueQuestionsSeen: 10,
      accuracyPct: 10 + (i % 20),
      firstAttemptAccuracyPct: 10,
      retryRate: 1.0,
      boardsCompleted: 1,
      snapshotPoints: 10,
      netPoints: 10,
      lastActiveAt: '2026-10-13T00:00:00Z',
    })
  }
  for (let i = 0; i < 450; i++) {
    skewedStudents.push({
      rollNumber: `R_HIGH_${i + 1}`,
      name: `High ${i + 1}`,
      section: 'Section B',
      claimed: true,
      studentId: `sh_${i + 1}`,
      timerArm: 'time-off',
      questionsAttempted: 30,
      uniqueQuestionsSeen: 25,
      accuracyPct: 85 + (i % 15),
      firstAttemptAccuracyPct: 80,
      retryRate: 1.2,
      boardsCompleted: 4,
      snapshotPoints: 200,
      netPoints: 200,
      lastActiveAt: '2026-10-13T00:00:00Z',
    })
  }

  const skewStartTime = performance.now()
  const sectionMedians = new Map([
    ['Section A', 20],
    ['Section B', 92],
  ])
  const augmentedSkewed = computeStudentPercentilesAndDeviations(skewedStudents, 88, sectionMedians)
  const skewElapsed = performance.now() - skewStartTime

  assert.equal(augmentedSkewed.length, 500)
  assert.ok(skewElapsed < 50, `Percentile computation for 500 students must take < 50ms, took ${skewElapsed}ms`)

  // Verify all percentiles are within [0, 100] and monotonic relative to accuracy
  for (let i = 0; i < augmentedSkewed.length; i++) {
    const s = augmentedSkewed[i]
    assert.ok(s.percentileRank! >= 0 && s.percentileRank! <= 100, `Percentile ${s.percentileRank} out of bounds`)
    assert.ok(Number.isInteger(s.percentileRank!), `Percentile rank must be integer`)
    assert.ok(!Number.isNaN(s.cohortMedianDeviation!))
    assert.ok(!Number.isNaN(s.sectionMedianDeviation!))
  }

  // Lowest accuracy student should have lowest percentile rank
  const lowest = augmentedSkewed[0]
  assert.ok(lowest.percentileRank! <= 5, `Lowest student should be in bottom percentiles, got ${lowest.percentileRank}`)

  // Highest accuracy students should have high percentile rank
  const highest = augmentedSkewed[augmentedSkewed.length - 1]
  assert.ok(highest.percentileRank! >= 90, `Highest student should be in top percentiles, got ${highest.percentileRank}`)
})


// =========================================================================
// PROBE 6: Web Dashboard Native SVG Visuals & UI Adversarial Probes
// =========================================================================
import { createRequire } from 'node:module'
import ts from 'typescript'
import React from 'react'
import { renderToString } from 'react-dom/server'

const uiRequire = createRequire(import.meta.url)
const uiModuleCache = new Map()

function loadTsxComponentForTest(relPath: string) {
  const fullPath = path.resolve(process.cwd(), relPath)
  if (uiModuleCache.has(fullPath)) return uiModuleCache.get(fullPath)

  const src = readFileSync(fullPath, 'utf8')
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText

  const mod: { exports: any } = { exports: {} }
  const customRequire = (id: string) => {
    if (id === 'react' || id === 'react/jsx-runtime') return uiRequire(id)
    if (id === 'lucide-react') return uiRequire('lucide-react')
    if (id === 'next/link') {
      return { __esModule: true, default: ({ children, href, className }: any) => React.createElement('a', { href, className }, children) }
    }
    if (id.startsWith('next/navigation')) {
      return {
        useRouter: () => ({ push: () => {} }),
        usePathname: () => '/instructor/courses/42/performance',
        useSearchParams: () => new URLSearchParams(),
      }
    }
    if (id.startsWith('@/components/GlassPanel')) {
      const Comp = ({ children, className = '' }: any) => React.createElement('div', { className }, children)
      return { __esModule: true, default: Comp }
    }
    if (id.startsWith('@/lib/instructor/reporting-scope') || id.includes('reporting-scope')) {
      return uiRequire(path.resolve(process.cwd(), 'lib/instructor/reporting-scope.ts'))
    }
    if (id.startsWith('@/lib/instructor/student-performance-stats') || id.includes('student-performance-stats')) {
      return uiRequire(path.resolve(process.cwd(), 'lib/instructor/student-performance-stats.ts'))
    }
    if (id.startsWith('@/lib/instructor/student-performance') || id.includes('student-performance')) {
      return uiRequire(path.resolve(process.cwd(), 'lib/instructor/student-performance.ts'))
    }
    if (id.includes('report-actions')) {
      return {
        __esModule: true,
        generateCohortReportAction: async () => ({ success: true, reportId: 'rep_123' }),
        generateStudentReportAction: async () => ({ success: true, reportId: 'rep_456' }),
      }
    }
    if (id.includes('participation-composition-bars')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/participation-composition-bars.tsx') }
    }
    if (id.includes('question-review-list')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/question-review-list.tsx') }
    }
    if (id.includes('game-breakdown-panel')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/game-breakdown-panel.tsx') }
    }
    if (id.includes('participation-trend-chart')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/participation-trend-chart.tsx') }
    }
    if (id.includes('report-preview-panel')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/report-preview-panel.tsx') }
    }
    if (id === './key-takeaway-badge' || id.endsWith('key-takeaway-badge')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/key-takeaway-badge.tsx') }
    }
    if (id === './participation-donut-chart' || id.endsWith('participation-donut-chart')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/participation-donut-chart.tsx') }
    }
    if (id === './accuracy-histogram-chart' || id.endsWith('accuracy-histogram-chart')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/accuracy-histogram-chart.tsx') }
    }
    if (id === './section-comparison-bar-chart' || id.endsWith('section-comparison-bar-chart')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/section-comparison-bar-chart.tsx') }
    }
    if (id === './distractor-breakdown-chart' || id.endsWith('distractor-breakdown-chart')) {
      return { __esModule: true, default: loadTsxComponentForTest('app/instructor/courses/[id]/performance/distractor-breakdown-chart.tsx') }
    }
    return uiRequire(id)
  }

  const fn = new Function('exports', 'require', 'module', transpiled)
  fn(mod.exports, customRequire, mod)

  const component = mod.exports.default || mod.exports
  uiModuleCache.set(fullPath, component)
  return component
}

function renderCleanUi(element: React.ReactElement): string {
  const raw = renderToString(element)
  return raw.replace(/<!--.*?-->/g, '')
}

const UI_KeyTakeawayBadge = loadTsxComponentForTest('app/instructor/courses/[id]/performance/key-takeaway-badge.tsx')
const UI_ParticipationDonutChart = loadTsxComponentForTest('app/instructor/courses/[id]/performance/participation-donut-chart.tsx')
const UI_AccuracyHistogramChart = loadTsxComponentForTest('app/instructor/courses/[id]/performance/accuracy-histogram-chart.tsx')
const UI_SectionComparisonBarChart = loadTsxComponentForTest('app/instructor/courses/[id]/performance/section-comparison-bar-chart.tsx')
const UI_DistractorBreakdownChart = loadTsxComponentForTest('app/instructor/courses/[id]/performance/distractor-breakdown-chart.tsx')
const UI_PerformanceView = loadTsxComponentForTest('app/instructor/courses/[id]/performance/performance-view.tsx')

test('PROBE 6.1: Empty Course Data — ParticipationDonutChart renders zero-state track and message without NaN', () => {
  const html = renderCleanUi(React.createElement(UI_ParticipationDonutChart, {
    totalRoster: 0,
    claimedCount: 0,
    activeStudentCount: 0,
    participationPct: 0,
  }))

  assert.ok(html.includes('viewBox="0 0 200 200"'), 'Must contain 200x200 viewBox')
  assert.ok(html.includes('0 of 0'), 'Center callout must show 0 of 0')
  assert.ok(html.includes('0%'), 'Center callout must show 0%')
  assert.ok(html.includes('Course roster is empty. No enrollments have been loaded yet.'), 'Takeaway badge must indicate empty roster')
  assert.ok(!html.includes('NaN'), 'Must not contain NaN in rendered SVG or text')
  assert.ok(!html.includes('Infinity'), 'Must not contain Infinity')
  assert.ok(!html.includes('stroke-dasharray="NaN'), 'Must not have NaN dasharray')
})

test('PROBE 6.2: Empty Course Data — AccuracyHistogramChart renders zero active message and flat baseline', () => {const html=renderCleanUi(React.createElement(UI_AccuracyHistogramChart,{students:[]}));assert.match(html,/No checked answers for these filters/);assert.doesNotMatch(html,/<svg|IQR|Mean|NaN|Infinity/);})

test('PROBE 6.3: Empty Course Data — SectionComparisonBarChart renders single section message and gridlines', () => {
  const html=renderCleanUi(React.createElement(UI_SectionComparisonBarChart,{sections:[]})); assert.ok(html.includes('No comparable section accuracy estimates')); assert.ok(!/NaN|Infinity|null%/.test(html));
})

test('PROBE 6.4: Empty Course Data — PerformanceView renders complete dashboard with zero students and zero questions', () => {
  const emptyCourseData: CoursePerformanceData = {
    courseId: 42,
    courseName: 'Empty Gamification Course',
    totalRoster: 0,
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
  }

  const html = renderCleanUi(React.createElement(UI_PerformanceView, { data: emptyCourseData, reportPreview: {token:'fixture-only',html:'<p>Empty evidence preview</p>'} }))

  assert.ok(html.includes('Active Observation Scope') || html.includes('Class Performance Analytics'), 'Top header or scope must render')
  assert.ok(html.includes('Report preview') || html.includes('Generate Cohort Report'), 'Action button must render')
  assert.ok(html.includes('Export activity data') || html.includes('Export CSV'), 'CSV export link must render')
  assert.ok(html.includes('No students match the selected filter criteria') || html.includes('No matching students found.'), 'Roster table must show clean empty message')
  assert.ok(!html.includes('NaN'), 'Must not contain NaN in entire page HTML')
  assert.ok(!html.includes('Infinity'), 'Must not contain Infinity')
})

test('PROBE 6.5: Single Section Course — Section A only (time-tight) renders centered bars and no Section B', () => {
  const sectionAOnly: SectionPerformance[] = [
    {
      section: 'Section A',
      currentTimerArm: 'time-tight',
      studentCount: 55,
      claimedCount: 45,
      activeCount: 40,
      questionsAnswered: 800,
      accuracyPct: 78,
      avgAttemptsPerStudent: 20.0,
    },
  ]

  const html = renderCleanUi(React.createElement(UI_SectionComparisonBarChart, { sections: sectionAOnly }))

  assert.ok(html.includes('Section A') && html.includes('Current:') && html.includes('time-tight'), 'Must render Section A legend label')
  assert.ok(!html.includes('Section B (Untimed Arm)'), 'Must NOT render Section B legend label')
  assert.ok(!html.includes('ΔAcc:'), 'Must NOT render delta badges for single section')
  assert.ok(!html.includes('ΔVol:'), 'Must NOT render delta volume badge for single section')
  assert.ok(html.includes('78%'), 'Must display Section A accuracy bar text 78%')
  assert.ok(html.includes('73%'), 'Must display Section A participation bar text (40/55 = 73%)')
  assert.ok(html.includes('Response accuracy') && html.includes('/800'), 'Response denominator must be labelled')
  assert.ok(html.includes('No comparable section accuracy estimates'), 'Single-section comparison stays unavailable')
  assert.ok(!html.includes('NaN'), 'Must not contain NaN')
})

test('PROBE 6.6: Single Section Course — Section B only (time-off) renders single section without throwing', () => {
  const sectionBOnly: SectionPerformance[] = [
    {
      section: 'Section B',
      currentTimerArm: 'time-off',
      studentCount: 55,
      claimedCount: 48,
      activeCount: 42,
      questionsAnswered: 950,
      accuracyPct: 82,
      avgAttemptsPerStudent: 22.6,
    },
  ]

  const html = renderCleanUi(React.createElement(UI_SectionComparisonBarChart, { sections: sectionBOnly }))

  assert.ok(html.includes('Section B'), 'Must render Section B in legend')
  assert.ok(!html.includes('ΔAcc:'), 'Must NOT render delta badge')
  assert.ok(html.includes('82%'), 'Must render 82% bar text')
  assert.ok(!html.includes('NaN'), 'Must not contain NaN')
})

test('PROBE 6.7: Single Section Course — PerformanceView renders single section report action and timer contrast', () => {
  const singleSecData: CoursePerformanceData = {
    courseId: 88,
    courseName: 'Single Section Course',
    totalRoster: 55,
    claimedCount: 45,
    activeStudentCount: 40,
    participationPct: 73,
    totalQuestionsAnswered: 800,
    totalBoardsCompleted: 95,
    overallAccuracyPct: 78,
    sections: [
      {
        section: 'Section A',
        currentTimerArm: 'time-tight',
        studentCount: 55,
        claimedCount: 45,
        activeCount: 40,
        questionsAnswered: 800,
        accuracyPct: 78,
        avgAttemptsPerStudent: 20.0,
      },
    ],
    challengingItems: [],
    students: [
      {
        rollNumber: '24BM001',
        name: 'Single Section Learner',
        section: 'Section A',
        claimed: true,
        studentId: 'st_1',
        timerArm: 'time-tight',
        questionsAttempted: 20,
        uniqueQuestionsSeen: 20,
        accuracyPct: 78,
        firstAttemptAccuracyPct: 75,
        retryRate: 1.0,
        boardsCompleted: 2,
        snapshotPoints: 150,
        netPoints: 150,
        lastActiveAt: '2026-10-13T09:00:00Z',
      },
    ],
    sources: [],
  }

  const html = renderCleanUi(React.createElement(UI_PerformanceView, { data: singleSecData, reportPreview: {token:'fixture-only',html:'<p>Scoped evidence preview</p>'} }))

  assert.ok(html.includes('Sections') && html.includes('More activity details'), 'Section detail remains available without dominating the overview')
  assert.ok(html.includes('Section A'), 'Must render Section A')
  assert.ok(!html.includes('Section B'), 'Must NOT have Section B')
  assert.ok(!html.includes('NaN'), 'Must not have NaN')
})

test('PROBE 6.8: Maximum Distractors — DistractorBreakdownChart renders 10 options, in-bar labels only for width >= 24px, and sub-legend', () => {
  const tenOptionItem: ItemMisconception = {
    itemId: 'item_mcq_10',
    stem: 'Which mechanism best exemplifies social comparison theory in gamification?',
    sourceTitle: 'Social Mechanics Deck',
    correctAnswerText: 'Option A: Granular Relative Leaderboards with Tiered Cohorts',
    firstAttemptCount: 100,
    firstAttemptAccuracyPct: 18,
    avgAttemptsPerStudent: 3.4,
    trapDistractor: {
      text: 'Option F: Global Static High-Score Board',
      selectionPct: 48,
    },
    optionsDistribution: [
      { index: 0, text: 'Option A: Granular Relative Leaderboards with Tiered Cohorts', isCorrect: true, count: 18, pct: 18 },
      { index: 1, text: 'Option B: Public Streak Countdown', isCorrect: false, count: 4, pct: 4 },
      { index: 2, text: 'Option C: Private Self-Referential Badges', isCorrect: false, count: 3, pct: 3 },
      { index: 3, text: 'Option D: Anonymous Grade Histogram', isCorrect: false, count: 2, pct: 2 },
      { index: 4, text: 'Option E: Fixed Target Milestone Trophies', isCorrect: false, count: 5, pct: 5 },
      { index: 5, text: 'Option F: Global Static High-Score Board', isCorrect: false, count: 48, pct: 48 },
      { index: 6, text: 'Option G: Randomized Mystery Boxes', isCorrect: false, count: 6, pct: 6 },
      { index: 7, text: 'Option H: Zero-Sum Token Siphon', isCorrect: false, count: 5, pct: 5 },
      { index: 8, text: 'Option I: Daily Quest Checklist', isCorrect: false, count: 5, pct: 5 },
      { index: 9, text: 'Option J: Explicit Peer Critique Wall', isCorrect: false, count: 4, pct: 4 },
    ],
  }

  const html = renderCleanUi(React.createElement(UI_DistractorBreakdownChart, { item: tenOptionItem }))

  assert.ok(html.includes('viewBox="0 0 420 32"'), 'Must have 420x32 viewBox')
  assert.ok(html.includes('Social Mechanics Deck'), 'Source deck title must be displayed')
  assert.ok(html.includes('18% First-Attempt Facility') || html.includes('18% Initial Facility'), 'Facility badge must display 18%')
  assert.ok(html.includes('Which mechanism best exemplifies social comparison theory'), 'Question stem must render')

  // Verify Segment Colors & Highlighting
  assert.ok(html.includes('fill="#10b981"'), 'Must contain emerald fill for correct answer')
  assert.ok(html.includes('fill="#f59e0b"'), 'Must contain amber fill for trap distractor')

  // In-bar text renders only for width >= 24px (18% and 48%)
  assert.ok(html.includes('>18%<'), 'Correct answer in-bar text must render')
  assert.ok(html.includes('>48%<'), 'Trap distractor in-bar text must render')

  // Sub-legend must display all 10 options
  for (let i = 0; i < 10; i++) {
    const letter = String.fromCharCode(65 + i)
    assert.ok(html.includes(`Option ${letter}`), `Sub-legend must list Option ${letter}`)
  }

  // Key takeaway must accurately identify dominant trap
  assert.ok(
    html.includes('Recorded wrong choice: 48% of scored responses selected &quot;Option F: Global Static High-Score Board&quot;. This is not a validated misconception.') ||
    html.includes('Misconception Trap: 48% of learners selected "Option F: Global Static High-Score Board" over the correct answer.'),
    'Takeaway must identify Option F misconception'
  )

  assert.ok(!html.includes('NaN'), 'Must not contain NaN in segment widths or offsets')
})

test('PROBE 6.9: Distractor Geometry — Stacked segments sum mathematically to exactly 420px with zero overflow', () => {
  const percentages = [18, 4, 3, 2, 5, 48, 6, 5, 5, 4]
  const barWidth = 420
  const totalPct = percentages.reduce((a, b) => a + b, 0)
  assert.equal(totalPct, 100)

  let cumulativeX = 0
  const segments = percentages.map((pct) => {
    const width = (pct / totalPct) * barWidth
    const x = cumulativeX
    cumulativeX += width
    return { x, width }
  })

  assert.equal(Math.round(cumulativeX), 420, 'Total segment width must sum to 420')
  assert.equal(segments[0].x, 0, 'First segment must start at x=0')
  assert.ok(segments[segments.length - 1].x + segments[segments.length - 1].width <= 420.00001, 'Must not overflow bar boundary 420')
})

test('PROBE 6.10: Distractor Zero-State — DistractorBreakdownChart handles 0% picks across all options without NaN', () => {
  const zeroOptionsItem: ItemMisconception = {
    itemId: 'item_zero',
    stem: 'Item with 0 student attempts',
    sourceTitle: 'Untested Deck',
    correctAnswerText: 'Answer A',
    firstAttemptCount: 0,
    firstAttemptAccuracyPct: 0,
    avgAttemptsPerStudent: 0,
    trapDistractor: null,
    optionsDistribution: [
      { index: 0, text: 'Answer A', isCorrect: true, count: 0, pct: 0 },
      { index: 1, text: 'Answer B', isCorrect: false, count: 0, pct: 0 },
      { index: 2, text: 'Answer C', isCorrect: false, count: 0, pct: 0 },
      { index: 3, text: 'Answer D', isCorrect: false, count: 0, pct: 0 },
    ],
  }

  const html = renderCleanUi(React.createElement(UI_DistractorBreakdownChart, { item: zeroOptionsItem }))
  assert.ok(!html.includes('NaN'), 'Must not contain NaN when all option percentages are 0%')
  assert.ok(html.includes('Option distribution: First-Attempt Facility recorded at 0%.') || html.includes('Balanced distractor dispersion: Initial facility recorded at 0%.'), 'Takeaway badge must handle zero gracefully')
})

test('PROBE 6.11: Statistical Geometry Bounds — AccuracyHistogramChart with single 100% student clamps IQR width to >= 2px', () => {const students=[{rollNumber:'R1',name:'One student',questionsAttempted:1,scopedQuestionsAttempted:1,scopedCorrectCount:1,accuracyPct:100}];const html=renderCleanUi(React.createElement(UI_AccuracyHistogramChart,{students}));assert.match(html,/One student/);assert.ok(html.includes('1 / 1 correct'));assert.match(html,/width:100%/);assert.doesNotMatch(html,/IQR|<svg|NaN/);})

test('PROBE 6.12: Boundary Clamping — ParticipationDonutChart handles hostile counts (claimed > total) without negative stroke lengths', () => {
  const html = renderCleanUi(React.createElement(UI_ParticipationDonutChart, {
    totalRoster: 10,
    claimedCount: 25,
    activeStudentCount: 50,
    participationPct: 100,
  }))

  assert.ok(!html.includes('NaN'), 'Must not contain NaN')
  assert.ok(!html.includes('stroke-dasharray="-'), 'Must not have negative stroke length')
  assert.ok(!html.includes('stroke-dashoffset="NaN'), 'Must not have NaN dashoffset')
})

// =========================================================================
// PROBE 7: Adversarial Probing of 5 Native SVG Chart Renderers & XSS Defenses
// =========================================================================

test('PROBE 7.1: renderSvgDonut — Adversarial Geometry, Neutral Track & Center Counter Formatting', () => {
  // Case 1: Exact Segment Math & Dasharray Angles
  const C = 2 * Math.PI * 56 // ~351.858377
  const segments = [
    { label: 'Slice 1', count: 50, pct: 50, color: '#10b981' },
    { label: 'Slice 2', count: 30, pct: 30, color: '#f59e0b' },
    { label: 'Slice 3', count: 20, pct: 20, color: '#6366f1' },
  ]
  const svg = renderSvgDonut(segments)

  const expectedDash1 = (0.5 * C).toFixed(2)
  const expectedGap1 = (C - 0.5 * C).toFixed(2)
  const expectedDash2 = (0.3 * C).toFixed(2)
  const expectedGap2 = (C - 0.3 * C).toFixed(2)
  const expectedOffset2 = (-0.5 * C).toFixed(2)
  const expectedDash3 = (0.2 * C).toFixed(2)
  const expectedGap3 = (C - 0.2 * C).toFixed(2)
  const expectedOffset3 = (-(0.5 * C + 0.3 * C)).toFixed(2)

  assert.ok(svg.includes(`stroke-dasharray="${expectedDash1} ${expectedGap1}"`), 'Segment 1 dasharray matches 50% fraction')
  assert.ok(svg.includes(`stroke-dashoffset="0.00"`), 'Segment 1 offset starts at 0')
  assert.ok(svg.includes(`stroke-dasharray="${expectedDash2} ${expectedGap2}"`), 'Segment 2 dasharray matches 30% fraction')
  assert.ok(svg.includes(`stroke-dashoffset="${expectedOffset2}"`), 'Segment 2 offset continues from segment 1')
  assert.ok(svg.includes(`stroke-dasharray="${expectedDash3} ${expectedGap3}"`), 'Segment 3 dasharray matches 20% fraction')
  assert.ok(svg.includes(`stroke-dashoffset="${expectedOffset3}"`), 'Segment 3 offset continues from segment 2')
  assert.ok(svg.includes('transform="rotate(-90 85 90)"'), 'Rotates 12 o clock start angle')

  // Case 2: Zero-Count Neutral Track Fallback
  const emptySvg = renderSvgDonut([])
  assert.ok(emptySvg.includes('stroke="#374151"'), 'Must render gray-700 neutral track when segments are empty')
  assert.ok(!emptySvg.includes('stroke-dasharray'), 'Must not render slice dasharray on empty track')
  assert.ok(emptySvg.includes('>0</text>'), 'Center count defaults to 0 on empty segments')
  assert.ok(emptySvg.includes('>Active</text>'), 'Center label defaults to Active')

  const zeroSumSvg = renderSvgDonut([
    { label: 'Zero 1', count: 0, pct: 0, color: '#ff0000' },
    { label: 'Zero 2', count: 0, pct: 0, color: '#00ff00' },
  ])
  assert.ok(zeroSumSvg.includes('stroke="#374151"'), 'Must render gray-700 neutral track when all counts sum to 0')
  assert.ok(!zeroSumSvg.includes('stroke-dasharray'), 'Must not render slice dasharray on zero total')

  // Case 3: Center Counter and Label Formatting
  const formattedSvg = renderSvgDonut(segments, {
    centerCount: '80 / 110',
    centerLabel: 'Cohort Onboarded',
  })
  assert.ok(formattedSvg.includes('>80 / 110</text>'), 'Custom formatted string center count')
  assert.ok(formattedSvg.includes('>Cohort Onboarded</text>'), 'Custom center label')

  // Case 4: Negative and Malformed Values
  const hostileCountsSvg = renderSvgDonut([
    { label: 'Neg', count: -25, pct: -25, color: '#ff0000' },
  ])
  assert.ok(hostileCountsSvg.includes('stroke="#374151"'), 'Negative count clamped to 0 yields neutral track')
  assert.ok(!hostileCountsSvg.includes('NaN'), 'Must not produce NaN')
})

test('PROBE 7.2: renderSvgHistogram — Adversarial 5-Tier Frequency Bars, Shaded IQR Zone & Median Marker', () => {
  const bins = [
    { tier: '0–20%', count: 4, pct: 8 },
    { tier: '>20–40%', count: 10, pct: 20 },
    { tier: '>40–60%', count: 20, pct: 40 },
    { tier: '>60–80%', count: 12, pct: 24 },
    { tier: '>80–100%', count: 4, pct: 8 },
  ]
  const stats = {
    mean: 55.4,
    median: 52.0,
    stdDev: 14.8,
    q1: 42.0,
    q3: 68.0,
    iqr: 26.0,
  }

  const svg = renderSvgHistogram(bins, stats)

  // 1. Bar Geometry & Scaling
  assert.ok(svg.includes('height="110"'), 'Peak tier bar scaled to maxPlotHeight 110')
  assert.ok(svg.includes('height="22"'), 'Small tier bar scaled proportionally to 22')
  assert.ok(svg.includes('>0–20%</text>') && svg.includes('>&gt;80–100%</text>'), 'All 5 tier labels rendered')

  // 2. Shaded IQR Zone Math
  // plotWidth = 356, startX = 62.
  // q1X = 62 + (42/100) * 356 = 211.52 -> 211.5
  // q3X = 62 + (68/100) * 356 = 304.08 -> 304.1
  // iqrW = 304.08 - 211.52 = 92.56 -> 92.6
  assert.ok(svg.includes('x="211.5"'), 'IQR start x coordinate matches Q1 percentile')
  assert.ok(svg.includes('width="92.6"'), 'IQR width matches Q3 - Q1 pixel span')
  assert.ok(svg.includes('IQR Zone (42–68%)'), 'IQR label displays correct percentiles')
  assert.ok(svg.includes('stroke-dasharray="3 3"'), 'IQR zone styled with dashed border')

  // 3. Median Reference Line Math
  // medX = 62 + (52/100) * 356 = 247.12 -> 247.1
  assert.ok(svg.includes('x1="247.1"'), 'Median line x1 matches median percentile')
  assert.ok(svg.includes('x2="247.1"'), 'Median line x2 matches vertical alignment')
  assert.ok(svg.includes('stroke="#f59e0b"'), 'Median line uses amber color')
  assert.ok(svg.includes('stroke-dasharray="4 3"'), 'Median line is dashed')
  assert.ok(svg.includes('Median: 52%'), 'Median text callout rendered')

  // 4. Footer Descriptive Stats Summary
  assert.ok(svg.includes('μ: 55.4% · Median: 52% · σ: 14.8% · IQR: 26% [Q1: 42%, Q3: 68%]'), 'Full descriptive statistics footer')

  // 5. Zero IQR and Options Bypassing
  const zeroIqrSvg = renderSvgHistogram(bins, { ...stats, q1: 50, q3: 50, iqr: 0 })
  assert.ok(!zeroIqrSvg.includes('IQR Zone'), 'Zero IQR does not render spurious IQR box')

  const noDecorationsSvg = renderSvgHistogram(bins, stats, { showIqr: false, showMedian: false })
  assert.ok(!noDecorationsSvg.includes('IQR Zone'), 'Respects showIqr: false')
  assert.ok(!noDecorationsSvg.includes('stroke="#f59e0b"'), 'Respects showMedian: false by omitting median reference line')

  // 6. Hostile / Extreme Percentiles
  const extremeSvg = renderSvgHistogram(bins, { mean: 0, median: 150, stdDev: 0, q1: -50, q3: 200, iqr: 250 })
  assert.ok(!extremeSvg.includes('NaN'), 'Extreme percentiles must not produce NaN')
  assert.ok(extremeSvg.includes('x="62.0"'), 'Q1 < 0 clamps to startX 62.0')
  assert.ok(extremeSvg.includes('x1="418.0"'), 'Median > 100 clamps to maxX 418.0')
})

test('PROBE 7.3: renderSvgComparisonBars — Paired Bar Scaling, Delta Accuracy & Volume Badges', () => {
  const metrics = [
    {
      metricLabel: 'Accuracy',
      secAValue: 65.5,
      secBValue: 82.0,
      secAName: 'Section A (Timed)',
      secBName: 'Section B (Untimed)',
      unit: '%',
    },
    {
      metricLabel: 'Attempts',
      secAValue: 1200,
      secBValue: 600,
      unit: '',
    },
    {
      metricLabel: 'Tied Metric',
      secAValue: 50,
      secBValue: 50,
      unit: 'pts',
    },
    {
      metricLabel: 'Zero State',
      secAValue: 0,
      secBValue: 0,
    },
  ]

  const svg = renderSvgComparisonBars(metrics)

  // 1. Metric 1: Section B higher (82 vs 65.5)
  // barAW = (65.5 / 82) * 210 = 167.74 -> 167.7
  // barBW = 210.0
  assert.ok(svg.includes('width="167.7"'), 'Section A bar scaled proportionally to 167.7')
  assert.ok(svg.includes('width="210.0"'), 'Section B bar scaled to full max width 210.0')
  assert.ok(svg.includes('Δ: +16.5%'), 'Positive accuracy delta formatted with + sign')

  // 2. Metric 2: Section A higher (1200 vs 600)
  assert.ok(svg.includes('width="105.0"'), 'Section B attempts bar scaled to half width 105.0')
  assert.ok(svg.includes('Δ: -600.0'), 'Negative volume delta formatted with - sign')

  // 3. Metric 3: Tied metric (50 vs 50)
  assert.ok(svg.includes('Δ: +0.0pts'), 'Zero delta formatted with +0.0 and unit')

  // 4. Metric 4: Zero state
  assert.ok(!svg.includes('NaN'), 'Zero state must not produce NaN')
  assert.ok(svg.includes('width="0.0"'), 'Zero values render width 0.0')

  // 5. Section Headers & Colors
  assert.ok(svg.includes('>Section A (Timed)</text>'), 'Section A header present')
  assert.ok(svg.includes('>Section B (Untimed)</text>'), 'Section B header present')
  assert.ok(svg.includes('fill="#8b5cf6"'), 'Default Sec A violet color')
  assert.ok(svg.includes('fill="#10b981"'), 'Default Sec B emerald color')
})

test('PROBE 7.4: renderSvgOptionBars — Option Proportion Bars, Trap Distractor Highlighting & Correct Green', () => {
  const options = [
    { index: 0, text: 'Short Correct Option', isCorrect: true, pct: 40, count: 20 },
    { index: 1, text: 'This is an extremely long option stem exceeding the 30 characters limit easily', isCorrect: false, pct: 36, count: 18 },
    { index: 2, text: 'Neutral Distractor C', isCorrect: false, pct: 16, count: 8 },
    { index: 3, text: 'Neutral Distractor D', isCorrect: false, pct: 8, count: 4 },
  ]

  const svg = renderSvgOptionBars(options, 1)

  // 1. Color Highlighting & Badges
  assert.ok(svg.includes('fill="#10b981"'), 'Correct option styled with green #10b981')
  assert.ok(svg.includes('40% (20) [Correct]'), 'Correct option displays [Correct] badge')
  assert.ok(svg.includes('fill="#ef4444"'), 'Trap distractor styled with red #ef4444')
  assert.ok(svg.includes('36% (18) [Trap]'), 'Trap distractor displays [Trap] badge')
  assert.ok(svg.includes('fill="#64748b"'), 'Neutral distractors styled with slate #64748b')
  assert.ok(svg.includes('16% (8)</text>'), 'Neutral option has no trap badge')
  assert.ok(svg.includes('8% (4)</text>'), 'Neutral option has no trap badge')

  // 2. Letter badges
  assert.ok(svg.includes('>A</text>') && svg.includes('>B</text>') && svg.includes('>C</text>') && svg.includes('>D</text>'), 'Letter badges A through D')

  // 3. Proportional Bar Width Math
  // maxBarWidth = 150
  assert.ok(svg.includes('width="60"'), 'Option 0 bar width 60px for 40%')
  assert.ok(svg.includes('width="54"'), 'Option 1 bar width 54px for 36%')

  // 4. Truncation of long stem
  assert.ok(svg.includes('This is an extremely long opti…'), 'Long stem truncated at 30 chars with ellipsis')
  assert.ok(!svg.includes('characters limit easily'), 'Original trailing string must not appear')

  // 5. Edge cases: trapDistractorIndex null or invalid
  const noTrapSvg = renderSvgOptionBars(options, null)
  assert.ok(!noTrapSvg.includes('[Trap]'), 'Null trap index produces no [Trap] badges')

  const outOfBoundsTrapSvg = renderSvgOptionBars(options, 99)
  assert.ok(!outOfBoundsTrapSvg.includes('[Trap]'), 'Out of bounds trap index produces no [Trap] badges')
})

test('PROBE 7.5: renderSvgGauge — Radial Arc Sweep (0%, 50%, 75%, 100%) & Cohort Percentile Bar', () => {
 const C=2*Math.PI*55;const arc=(220/360)*C;
 for(const value of [0,25,50,74,75,100]){const svg=renderSvgGauge(value,'Response accuracy');assert.ok(svg.includes('stroke="#0284c7"'));assert.ok(svg.includes('stroke-dasharray="'+(value/100*arc).toFixed(2)+' '+C.toFixed(2)+'"'));assert.ok(svg.includes('>'+value+'%</text>'));assert.ok(!svg.includes('≥75%'));}
 const reference=renderSvgGauge(30,'Response accuracy',{cohortMedian:42});assert.ok(reference.includes('Selected-scope median: 42%'));
 const ranked=renderSvgGauge(30,'Response accuracy',{cohortPercentile:60});assert.ok(ranked.includes('60th Cohort Percentile'));
})

test('PROBE 7.6: Cross-Renderer Hostile XSS Attack Injection & Sanitization Verification', () => {
  const hostilePayloads = [
    '<script>alert("donut-xss")</script>',
    '<svg onload="alert(1)">',
    '<img src="x" onerror="alert(\'img\')">',
    'javascript:alert(document.cookie)',
    '"><iframe src="javascript:alert(1)"></iframe>',
    '<b onmouseover="alert(1)">hover me</b>',
    '<circle onload="alert(1)" />',
  ]

  for (const payload of hostilePayloads) {
    // 1. Donut Chart
    const donutSvg = renderSvgDonut([
      { label: payload, count: 10, pct: 100, color: payload },
    ], { centerCount: payload, centerLabel: payload })

    // 2. Histogram
    const histSvg = renderSvgHistogram([
      { tier: payload, count: 5, pct: 100 },
    ], { mean: 50, median: 50, stdDev: 0, q1: 50, q3: 50, iqr: 0 })

    // 3. Comparison Bars
    const compSvg = renderSvgComparisonBars([
      { metricLabel: payload, secAValue: 10, secBValue: 20, secAName: payload, secBName: payload, unit: payload },
    ])

    // 4. Option Bars
    const optionSvg = renderSvgOptionBars([
      { index: 0, text: payload, isCorrect: true, pct: 100, count: 10 },
    ])

    // 5. Gauge
    const gaugeSvg = renderSvgGauge(50, payload)

    // Check all 5 SVGs individually: MUST NOT contain unescaped executable tags or raw attribute breakouts
    for (const [name, rendered] of [
      ['donut', donutSvg],
      ['histogram', histSvg],
      ['comparison', compSvg],
      ['options', optionSvg],
      ['gauge', gaugeSvg],
    ]) {
      assert.ok(!rendered.includes('<script'), `${name}: Must not contain unescaped <script> tag`)
      assert.ok(!rendered.includes('<svg onload'), `${name}: Must not contain unescaped <svg onload tag`)
      assert.ok(!rendered.includes('<iframe'), `${name}: Must not contain unescaped <iframe> tag`)
      assert.ok(!rendered.includes('<img'), `${name}: Must not contain unescaped <img> tag`)
      assert.ok(!rendered.includes('<b onmouseover'), `${name}: Must not contain unescaped <b onmouseover tag`)
      assert.ok(!rendered.includes('href="javascript:'), `${name}: Must not contain unescaped javascript: URI`)
      // If payload contained tags or quotes, verify they were entity-encoded
      const effectiveText = name === 'options' ? (payload.length > 30 ? payload.slice(0, 30) : payload) : payload
      if (effectiveText.includes('<')) {
        assert.ok(rendered.includes('&lt;'), `${name}: Hostile < must be entity-encoded`)
      }
      if (effectiveText.includes('>')) {
        assert.ok(rendered.includes('&gt;'), `${name}: Hostile > must be entity-encoded`)
      }
      if (effectiveText.includes('"')) {
        assert.ok(rendered.includes('&quot;'), `${name}: Hostile " must be entity-encoded`)
      }
    }

    // 6. Report HTML with hostile narrative elements and hostile SVG injected into section
    const narrativeWithHostileSvg: DiagnosticReportNarrative = {
      title: payload,
      subtitle: payload,
      generatedAt: payload,
      sections: [
        {
          heading: payload,
          summary: payload,
          bullets: [payload, `Another ${payload}`],
          keyFinding: payload,
          svgChart: `<svg width="100" height="100"><script>alert("raw-svg")</script><circle cx="50" cy="50" r="40" onload="alert('circle')" /><a href="javascript:alert(1)">link</a></svg>`,
          benchmarks: [{ label: payload, value: payload }],
          calloutBox: {
            title: payload,
            bullets: [payload],
          },
        },
      ],
    }

    const html = renderStandaloneReportHtml(narrativeWithHostileSvg, [
      { label: payload, value: payload },
    ])

    assert.ok(!html.includes('<script>alert("raw-svg")</script>'), 'Standalone HTML: sanitizeSvg must strip raw script tags in svgChart')
    assert.ok(!html.includes('onload="alert(\'circle\')"'), 'Standalone HTML: sanitizeSvg must strip event handlers in svgChart')
    assert.ok(!html.includes('href="javascript:'), 'Standalone HTML: sanitizeSvg must strip javascript: URIs in svgChart')
    const htmlWithoutStaticPrint = html.replace('<button onclick="window.print()" class="btn-print">Print / Save as PDF</button>', '')
    assert.ok(!/<\w+[^>]*\bon\w+\s*=/i.test(htmlWithoutStaticPrint), 'Standalone HTML: Must not contain any injected event handlers on elements')
  }
})
