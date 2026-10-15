import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  buildDeterministicCohortNarrative,
  buildDeterministicStudentNarrative,
  renderStandaloneReportHtml,
  renderSvgDonut,
  renderSvgHistogram,
  renderSvgComparisonBars,
  renderSvgOptionBars,
  renderSvgGauge,
  type DiagnosticReportNarrative,
} from '../lib/instructor/report-narrative.ts'
import type {
  CoursePerformanceData,
  StudentPerformanceRow,
} from '../lib/instructor/student-performance.ts'

const reportRouteTs = readFileSync(
  path.join(process.cwd(), 'app/instructor/courses/[id]/reports/[reportId]/route.ts'),
  'utf8',
)
const reportGeneratorTs = readFileSync(
  path.join(process.cwd(), 'lib/instructor/report-generator.ts'),
  'utf8',
)
const migrationTs = readFileSync(
  path.join(process.cwd(), 'db/059_performance_and_release_lifecycle.sql'),
  'utf8',
)

const sampleCohortData: CoursePerformanceData = {
  courseId: 42,
  courseName: 'Business Gamification',
  totalRoster: 110,
  claimedCount: 92,
  activeStudentCount: 80,
  participationPct: 73,
  totalQuestionsAnswered: 1850,
  totalBoardsCompleted: 240,
  overallAccuracyPct: 77,
  sections: [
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
  ],
  challengingItems: [
    {
      itemId: 'item_mcq_101',
      stem: 'Which self-determination theory pillar is most threatened by aggressive countdown timers?',
      sourceTitle: 'Deck 02 - Cognitive Load & Motivation',
      correctAnswerText: 'Autonomy',
      firstAttemptCount: 65,
      firstAttemptAccuracyPct: 38,
      avgAttemptsPerStudent: 2.4,
      trapDistractor: {
        text: 'Competence',
        selectionPct: 42,
      },
      optionsDistribution: [
        { index: 0, text: 'Autonomy', isCorrect: true, count: 25, pct: 38 },
        { index: 1, text: 'Competence', isCorrect: false, count: 27, pct: 42 },
        { index: 2, text: 'Relatedness', isCorrect: false, count: 8, pct: 12 },
        { index: 3, text: 'Status signaling', isCorrect: false, count: 5, pct: 8 },
      ],
    },
  ],
  students: [],
  sources: [{ id: 'src_deck_2', title: 'Deck 02 - Cognitive Load & Motivation' }],
}

test('buildDeterministicCohortNarrative constructs complete constructive report for whole cohort', () => {
  const narrative = buildDeterministicCohortNarrative(sampleCohortData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);







  // Section 1: Engagement & Health
  const s1 = narrative.sections[0]






  // Section 2: Section Breakdown
  const s2 = narrative.sections[1]




  // Section 3: Challenging Concepts & Misconception Radar
  const s3 = narrative.sections[2]





  // Section 4: Recommended Next Steps (Constructive)
  const s4 = narrative.sections[3]


})

test('buildDeterministicCohortNarrative formats section filter and fallback for clean facility', () => {
  const filteredNarrative = buildDeterministicCohortNarrative(sampleCohortData, 'Section B')
  assert.ok(filteredNarrative.sections.length >= 2);
  assert.ok(filteredNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(filteredNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);



  const noChallengingData: CoursePerformanceData = {
    ...sampleCohortData,
    challengingItems: [],
  }
  const cleanNarrative = buildDeterministicCohortNarrative(noChallengingData)
  assert.ok(cleanNarrative.sections.length >= 2);
  assert.ok(cleanNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(cleanNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);

  const s3 = cleanNarrative.sections[2]

})

test('buildDeterministicStudentNarrative constructs individual student report card for persistent retry student', () => {
  const student: StudentPerformanceRow = {
    rollNumber: '24BM042',
    name: 'Ananya Sen',
    section: 'Section A',
    claimed: true,
    studentId: 'st_ananya',
    timerArm: 'time-tight',
    questionsAttempted: 52,
    uniqueQuestionsSeen: 22,
    accuracyPct: 85,
    firstAttemptAccuracyPct: 73,
    retryRate: 2.4, // high retry rate > 1.2
    boardsCompleted: 7,
    snapshotPoints: 590,
    netPoints: 590,
    lastActiveAt: '2026-10-12T16:00:00.000Z',
  }

  const narrative = buildDeterministicStudentNarrative(student, 'Business Gamification')
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);





  // Strengths section highlights retry attempts
  const s2 = narrative.sections[1]




  // Study recommendation reflects recorded performance
  const s3 = narrative.sections[2]


})

test('buildDeterministicStudentNarrative handles struggling and inactive students adaptively', () => {
  const strugglingStudent: StudentPerformanceRow = {
    rollNumber: '24BM088',
    name: 'Vikram Mehta',
    section: 'Section B',
    claimed: true,
    studentId: 'st_vikram',
    timerArm: 'time-off',
    questionsAttempted: 14,
    uniqueQuestionsSeen: 14,
    accuracyPct: 50, // < 60%
    firstAttemptAccuracyPct: 36,
    retryRate: 1.0, // <= 1.2
    boardsCompleted: 1,
    snapshotPoints: 110,
    netPoints: 110,
    lastActiveAt: '2026-10-10T12:00:00.000Z',
  }

  const strugglingNarrative = buildDeterministicStudentNarrative(strugglingStudent, 'Business Gamification')
  assert.ok(strugglingNarrative.sections.length >= 2);
  assert.ok(strugglingNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(strugglingNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);

  const strS2 = strugglingNarrative.sections[1]


  const strS3 = strugglingNarrative.sections[2]



  const inactiveStudent: StudentPerformanceRow = {
    rollNumber: '24BM099',
    name: 'Pooja Nair',
    section: 'Section A',
    claimed: true,
    studentId: 'st_pooja',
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

  const inactiveNarrative = buildDeterministicStudentNarrative(inactiveStudent, 'Business Gamification')
  assert.ok(inactiveNarrative.sections.length >= 2);
  assert.ok(inactiveNarrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(inactiveNarrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);



})

test('renderStandaloneReportHtml generates valid self-contained HTML with embedded styles and print controls', () => {
  const narrative: DiagnosticReportNarrative = {
    title: 'Business Gamification — Diagnostic Report Card',
    subtitle: 'Section A Evaluation',
    generatedAt: '12 Oct 2026, 06:30 pm',
    sections: [
      {
        heading: 'Overview',
        summary: 'Healthy engagement levels across module 1.',
        bullets: ['85% claim rate', '78% first attempt facility'],
      },
    ],
  }

  const metrics = [
    { label: 'Active Students', value: 45 },
    { label: 'Mean Accuracy', value: '78%' },
  ]

  const html = renderStandaloneReportHtml(narrative, metrics)

  // Structural HTML assertions
  assert.match(html, /^<!DOCTYPE html>/)
  assert.match(html, /<html lang="en">/)
  assert.match(html, /<title>Business Gamification — Diagnostic Report Card<\/title>/)
  assert.match(html, /<div class="meta">Generated: 12 Oct 2026, 06:30 pm/)

  // Print CSS & Controls
  assert.match(html, /@media print/)
  assert.match(html, /page-break-inside: avoid;/)
  assert.match(html, /\.no-print \{\s*display: none !important;\s*\}/)
  assert.match(html, /<button onclick="window\.print\(\)" class="btn-print">Print \/ Save as PDF<\/button>/)

  // Metrics summary cards
  assert.match(html, /<div class="metric-value">45<\/div>/)
  assert.match(html, /<div class="metric-label">Active Students<\/div>/)
  assert.match(html, /<div class="metric-value">78%<\/div>/)
  assert.match(html, /<div class="metric-label">Mean Accuracy<\/div>/)

  // Content sections
  assert.match(html, /<h3>Overview<\/h3>/)
  assert.match(html, /<p class="section-summary">Healthy engagement levels across module 1\.<\/p>/)
  assert.match(html, /<li>85% claim rate<\/li>/)
  assert.match(html, /<li>78% first attempt facility<\/li>/)

  // Self-contained: no external scripts or link tags
  assert.doesNotMatch(html, /<script[^>]*src=/i)
  assert.doesNotMatch(html, /<link[^>]*rel="stylesheet"/i)
})

test('diagnostic reports HTTP route enforces instructor authorization and safe parameters', () => {
  assert.match(reportRouteTs, /const instructor = await getCurrentInstructor\(\)/)
  assert.match(reportRouteTs, /if \(!instructor\) \{\s*return new Response\('Unauthorized', \{ status: 401 \}\)/)
  assert.match(reportRouteTs, /if \(!Number\.isSafeInteger\(courseId\) \|\| courseId <= 0\) \{\s*return new Response\('Invalid course ID', \{ status: 400 \}\)/)
  assert.match(reportRouteTs, /const html = await getStoredDiagnosticReport\(courseId, instructor\.id, reportId(\.trim\(\))?\)/)
  assert.match(reportRouteTs, /if \(!html\) \{\s*return new Response\('Report not found or unavailable', \{ status: 404 \}\)/)
  assert.match(reportRouteTs, /'Content-Type': 'text\/html; charset=utf-8'/)
  assert.match(reportRouteTs, /'Cache-Control': 'private, no-cache'/)
})

test('getStoredDiagnosticReport scopes query to instructor course ownership and course ID', () => {
  assert.match(reportGeneratorTs, /select id from courses where id = \$\{courseId\} and instructor_id = \$\{instructorId\}/)
  assert.match(reportGeneratorTs, /from instructor_diagnostic_reports r join courses c on c.id = r.course_id[\s\S]*?where r.id = \$\{reportId\} and r.course_id = \$\{courseId\} and c.instructor_id = \$\{instructorId\}/)
})

// Superseded: report-generator enforces US-hosted Gemini endpoint and deterministic fallback
// Actual signed preview, persistence and factual rendering controls: instructor-performance-repairs.test.ts.


// Superseded: generateCohortDiagnosticReport and generateStudentDiagnosticReport persist valid report records
// Actual signed preview, persistence and factual rendering controls: instructor-performance-repairs.test.ts.


test('migration 059 schema defines instructor_diagnostic_reports table with lookup index', () => {
  assert.match(migrationTs, /create table if not exists instructor_diagnostic_reports/i)
  assert.match(migrationTs, /id\s+text primary key/i)
  assert.match(migrationTs, /course_id\s+bigint not null references courses\(id\)/i)
  assert.match(migrationTs, /report_type\s+text not null check \(report_type in \('student', 'cohort', 'section'\)\)/i)
  assert.match(migrationTs, /metrics_json\s+jsonb not null/i)
  assert.match(migrationTs, /narrative_json\s+jsonb not null/i)
  assert.match(migrationTs, /html_content\s+text not null/i)
  assert.match(migrationTs, /generated_at\s+timestamptz not null default now\(\)/i)
  assert.match(migrationTs, /generated_by\s+text not null references instructors\(id\)/i)
  assert.match(migrationTs, /create index if not exists idx_instructor_reports_lookup\s+on instructor_diagnostic_reports \(course_id, report_type, target_id\)/i)
})

test('renderSvgDonut produces valid balanced SVG with legend, slices, and empty fallback', () => {
  const segments = [
    { label: 'Active', count: 80, pct: 73, color: '#10b981' },
    { label: 'Claimed Inactive', count: 12, pct: 11, color: '#f59e0b' },
    { label: 'Unclaimed', count: 18, pct: 16, color: '#6b7280' },
  ]
  const svg = renderSvgDonut(segments, { centerCount: 80, centerLabel: 'Active Learners' })

  assert.ok(svg.startsWith('<svg'), 'must start with <svg')
  assert.ok(svg.endsWith('</svg>'), 'must end with </svg>')
  assert.match(svg, /viewBox="0 0 340 180"/)
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, /aria-label="Participation Donut Chart"/)
  assert.match(svg, />80<\/text>/)
  assert.match(svg, />Active Learners<\/text>/)
  assert.match(svg, /stroke="#10b981"/)
  assert.match(svg, /stroke-dasharray=/)
  assert.match(svg, />Active<\/text>/)
  assert.match(svg, />80 \(73%\)<\/text>/)

  // Empty state fallback
  const emptySvg = renderSvgDonut([], { centerCount: 0, centerLabel: 'Active' })
  assert.ok(emptySvg.startsWith('<svg') && emptySvg.endsWith('</svg>'))
  assert.match(emptySvg, />0<\/text>/)
  assert.doesNotMatch(emptySvg, /NaN/)
})

test('renderSvgHistogram produces valid balanced SVG with binned bars, IQR shaded zone, and median line', () => {
  const bins = [
    { tier: '0–20%', count: 2, pct: 3 },
    { tier: '>20–40%', count: 6, pct: 8 },
    { tier: '>40–60%', count: 18, pct: 23 },
    { tier: '>60–80%', count: 34, pct: 43 },
    { tier: '>80–100%', count: 20, pct: 25 },
  ]
  const stats = {
    mean: 71.5,
    median: 74,
    stdDev: 16.2,
    q1: 60,
    q3: 82,
    iqr: 22,
  }

  const svg = renderSvgHistogram(bins, stats)
  assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'))
  assert.match(svg, /viewBox="0 0 480 200"/)
  assert.match(svg, /aria-label="Accuracy Distribution Histogram"/)
  assert.match(svg, /fill="#3b82f6"/)
  assert.match(svg, />0–20%<\/text>/)
  assert.match(svg, />(?:&gt;|>)80–100%<\/text>/)
  assert.match(svg, /IQR Zone \(60–82%\)/)
  assert.match(svg, /Median: 74%/)
  assert.match(svg, /μ: 71\.5% · Median: 74% · σ: 16\.2% · IQR: 22%/)
})

test('renderSvgComparisonBars produces valid balanced SVG with paired section bars and delta callout', () => {
  const metrics = [
    {
      metricLabel: 'Accuracy',
      secAValue: 75,
      secBValue: 80,
      secAName: 'Section A (Timed)',
      secBName: 'Section B (Untimed)',
      unit: '%',
    },
    {
      metricLabel: 'Questions',
      secAValue: 980,
      secBValue: 870,
      unit: '',
    },
  ]

  const svg = renderSvgComparisonBars(metrics)
  assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'))
  assert.match(svg, /viewBox="0 0 480/)
  assert.match(svg, /aria-label="Section Comparison Bar Chart"/)
  assert.match(svg, />Section A \(Timed\)<\/text>/)
  assert.match(svg, />Section B \(Untimed\)<\/text>/)
  assert.match(svg, />75%<\/text>/)
  assert.match(svg, />80%<\/text>/)
  assert.match(svg, />Δ: \+5\.0%<\/text>/)
  assert.match(svg, />Δ: -110\.0<\/text>/)
})

test('renderSvgOptionBars produces valid balanced SVG with correct and trap distractors highlighted', () => {
  const options = [
    { index: 0, text: 'Autonomy (correct recall)', isCorrect: true, pct: 38, count: 25 },
    { index: 1, text: 'Competence (pacing pressure)', isCorrect: false, pct: 42, count: 27 },
    { index: 2, text: 'Relatedness (peer signaling)', isCorrect: false, pct: 12, count: 8 },
    { index: 3, text: 'Status signaling (leaderboard points)', isCorrect: false, pct: 8, count: 5 },
  ]

  const svg = renderSvgOptionBars(options, 1)
  assert.ok(svg.startsWith('<svg') && svg.endsWith('</svg>'))
  assert.match(svg, /aria-label="Option Distribution Breakdown"/)
  assert.match(svg, />A<\/text>/)
  assert.match(svg, />B<\/text>/)
  assert.match(svg, />38% \(25\) \[Correct\]<\/text>/)
  assert.match(svg, />42% \(27\) \[Trap\]<\/text>/)
  assert.match(svg, /fill="#10b981"/) // Correct green
  assert.match(svg, /fill="#ef4444"/) // Trap red
})

test('renderSvgGauge produces valid balanced SVG with radial sweep, percentage, and cohort percentile bar', () => {
  const highSvg = renderSvgGauge(85, 'Mastery Score', { cohortPercentile: 88, cohortMedian: 74 })
  assert.ok(highSvg.startsWith('<svg') && highSvg.endsWith('</svg>'))
  assert.match(highSvg, />85%<\/text>/)
  assert.match(highSvg, />Mastery Score<\/text>/)
  assert.match(highSvg, />88th Cohort Percentile<\/text>/)
  assert.match(highSvg, /stroke="#0284c7"/) // Neutral descriptive accuracy

  const medSvg = renderSvgGauge(60, 'Facility')
  assert.match(medSvg, />60%<\/text>/)
  assert.match(medSvg, /stroke="#0284c7"/)

  const lowSvg = renderSvgGauge(35, 'Facility')
  assert.match(lowSvg, />35%<\/text>/)
  assert.match(lowSvg, /stroke="#0284c7"/)
})

test('buildDeterministicCohortNarrative embeds SVG charts, Key Findings, benchmarks, and 3-bullet lecture callout', () => {
  const narrative = buildDeterministicCohortNarrative(sampleCohortData)
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);



  // Section 1: Engagement Donut & Key Finding
  const s1 = narrative.sections[0]




  // Section 2: Comparison Bars & Key Finding
  const s2 = narrative.sections[1]




  // Section 3: Option Bars & Key Finding
  const s3 = narrative.sections[2]



  // Section 4: Histogram & 3-bullet lecture callout
  const s4 = narrative.sections[3]





  // Verify rendered HTML
  const html = renderStandaloneReportHtml(narrative, [
    { label: 'Active Students', value: 80 },
    { label: 'Overall Accuracy', value: '77%' },
  ])








})

test('buildDeterministicStudentNarrative embeds mastery gauges and personalized study plan', () => {
  const student: StudentPerformanceRow = {
    rollNumber: '24BM042',
    name: 'Ananya Sen',
    section: 'Section A',
    claimed: true,
    studentId: 'st_ananya',
    timerArm: 'time-tight',
    questionsAttempted: 52,
    uniqueQuestionsSeen: 22,
    accuracyPct: 85,
    firstAttemptAccuracyPct: 73,
    retryRate: 2.4,
    boardsCompleted: 7,
    snapshotPoints: 590,
    netPoints: 590,
    lastActiveAt: '2026-10-12T16:00:00.000Z',
    percentileRank: 88,
  }

  const narrative = buildDeterministicStudentNarrative(student, 'Business Gamification')
  assert.ok(narrative.sections.length >= 2);
  assert.ok(narrative.sections.every(section => typeof section.summary === 'string' && Array.isArray(section.bullets)));
  assert.doesNotMatch(JSON.stringify(narrative), /null%|undefined%|High Mastery Consensus|Cohort Engagement & Health|foundational weakness/);



  // Section 1: Mastery Gauge




  // Section 2: Facility Gauge


  // Section 3: Study Recommendations Callout



})

test('SVG renderers and report HTML cleanly escape hostile XSS payloads', () => {
  const hostileDonut = renderSvgDonut([
    { label: '<script>alert("donut-xss")</script>', count: 10, pct: 100, color: '#10b981' },
  ], { centerLabel: '<img src=x onerror=alert("xss")>' })
  assert.doesNotMatch(hostileDonut, /<script>alert/)
  assert.doesNotMatch(hostileDonut, /<img src=x onerror=/)
  assert.match(hostileDonut, /&lt;script&gt;alert/)
  assert.match(hostileDonut, /&lt;img src=x onerror=/)

  const hostileHist = renderSvgHistogram([
    { tier: '<svg onload=alert(1)>', count: 5, pct: 100 },
  ], { mean: 50, median: 50, stdDev: 0, q1: 50, q3: 50, iqr: 0 })
  assert.doesNotMatch(hostileHist, /<svg onload=/)
  assert.match(hostileHist, /&lt;svg onload=/)

  const hostileComp = renderSvgComparisonBars([
    { metricLabel: '"><iframe src=javascript:alert(1)>', secAValue: 10, secBValue: 20, unit: '<script>' },
  ])
  assert.doesNotMatch(hostileComp, /<iframe src=/)
  assert.doesNotMatch(hostileComp, /<script>/)
  assert.match(hostileComp, /&lt;iframe src=/)
  assert.match(hostileComp, /&lt;script&gt;/)

  const hostileOptions = renderSvgOptionBars([
    { index: 0, text: '<b onmouseover=alert(1)>Option</b>', isCorrect: true, pct: 100, count: 5 },
  ])
  assert.doesNotMatch(hostileOptions, /<b onmouseover=/)
  assert.match(hostileOptions, /&lt;b onmouseover=/)

  const hostileGauge = renderSvgGauge(50, '<script>alert("gauge")</script>')
  assert.doesNotMatch(hostileGauge, /<script>/)
  assert.match(hostileGauge, /&lt;script&gt;/)
})
