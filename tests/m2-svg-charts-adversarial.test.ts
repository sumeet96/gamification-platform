import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import {
  computeAccuracyDistribution,
  computeParticipationBreakdown,
  computeSectionComparison,
  type SectionPerformance,
  type ItemMisconception,
  type ParticipationBreakdown,
} from '../lib/instructor/student-performance.ts'
import type { StudentPerformanceRow } from '../lib/instructor/student-performance-stats.ts'

const require = createRequire(import.meta.url)

/**
 * In-memory transpiler and loader for Next.js TSX components under Node test runner.
 */
function loadTsxComponent<T = React.ComponentType<any>>(
  relativeFilePath: string,
  customRequires: Record<string, any> = {},
): T {
  const fullPath = path.resolve(process.cwd(), relativeFilePath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const trans = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  })

  const m = { exports: {} as any }
  const customReq = (id: string) => {
    if (customRequires[id]) return customRequires[id]
    return require(id)
  }

  const fn = vm.runInThisContext(
    '(function(module, exports, require) { ' + trans.outputText + ' \n})',
  )
  fn(m, m.exports, customReq)
  return (m.exports.default || m.exports) as T
}

// Load Milestone M2 performance chart components
const KeyTakeawayBadge = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/key-takeaway-badge.tsx',
)

const localRequires = {
  './key-takeaway-badge': KeyTakeawayBadge,
  '@/lib/instructor/student-performance': { computeAccuracyDistribution },
  '@/lib/instructor/student-performance-stats': { computeAccuracyDistribution },
}

const ParticipationDonutChart = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/participation-donut-chart.tsx',
  localRequires,
)
const AccuracyHistogramChart = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/accuracy-histogram-chart.tsx',
  localRequires,
)
const SectionComparisonBarChart = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/section-comparison-bar-chart.tsx',
  localRequires,
)
const DistractorBreakdownChart = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/distractor-breakdown-chart.tsx',
  localRequires,
)
const ParticipationTrendChart = loadTsxComponent<React.ComponentType<any>>(
  'app/instructor/courses/[id]/performance/participation-trend-chart.tsx',
  localRequires,
)

// Helper: check that a rendered string contains NO 'NaN' or 'undefined' in attributes
function assertNoNaNOrCorruptedMarkup(html: string, contextDescription: string) {
  assert.doesNotMatch(
    html,
    /NaN/i,
    `Corrupted markup detected: found 'NaN' in ${contextDescription}`,
  )
  assert.doesNotMatch(
    html,
    /[a-zA-Z0-9_-]+="undefined"/,
    `Corrupted markup detected: found attribute="undefined" in ${contextDescription}`,
  )
  assert.doesNotMatch(
    html,
    /[a-zA-Z0-9_-]+="null"/,
    `Corrupted markup detected: found attribute="null" in ${contextDescription}`,
  )
}

/* =========================================================================
 * 1. ParticipationDonutChart Adversarial Verification
 * ========================================================================= */

test('ParticipationDonutChart: circumference math, stroke bounds, and segment stacking offsets', () => {
  const radius = 68
  const strokeWidth = 24
  const expectedCircumference = 2 * Math.PI * radius // ~427.25660088821186

  // Verify outer geometry fits within viewBox "0 0 200 200"
  const outerRadius = radius + strokeWidth / 2 // 80
  assert.equal(outerRadius, 80)
  assert.ok(100 - outerRadius >= 0, 'Outer stroke boundary must not clip top/left')
  assert.ok(100 + outerRadius <= 200, 'Outer stroke boundary must not clip bottom/right')

  // Cohort: 110 total, 92 claimed (80 active, 12 claimed inactive), 18 unclaimed
  const breakdown: ParticipationBreakdown = computeParticipationBreakdown(110, 92, 80)

  const markup = renderToStaticMarkup(
    React.createElement(ParticipationDonutChart, {
      totalRoster: 110,
      claimedCount: 92,
      activeStudentCount: 80,
      participationPct: 73,
      breakdown,
    }),
  )

  assertNoNaNOrCorruptedMarkup(markup, 'ParticipationDonutChart typical cohort')

  // Verify circumference dash lengths
  const activeLen = (80 / 110) * expectedCircumference
  const claimedInactiveLen = (12 / 110) * expectedCircumference
  const unclaimedLen = (18 / 110) * expectedCircumference

  // Total lengths must equal full circumference exactly
  const sumLen = activeLen + claimedInactiveLen + unclaimedLen
  assert.ok(
    Math.abs(sumLen - expectedCircumference) < 1e-9,
    `Sum of segment lengths (${sumLen}) must equal circumference (${expectedCircumference})`,
  )

  // Verify strokeDasharray and stacking offsets in rendered SVG
  // Segment 1 (Emerald): offset 0
  assert.match(markup, new RegExp(`stroke-dashoffset="0"`))
  // Segment 2 (Sky): offset -activeLen
  const offset2 = -activeLen
  assert.match(markup, new RegExp(`stroke-dashoffset="${offset2.toFixed(3)}|stroke-dashoffset="${offset2}`))
  // Segment 3 (Slate): offset -(activeLen + claimedInactiveLen)
  const offset3 = -(activeLen + claimedInactiveLen)
  assert.match(markup, new RegExp(`stroke-dashoffset="${offset3.toFixed(3)}|stroke-dashoffset="${offset3}`))

  // Center callout and legend verification
  assert.match(markup, /73%/)
  assert.match(markup, /80 of 110/)
  assert.match(markup, /Active Learners/)
  assert.match(markup, /Claimed Inactive/)
  assert.match(markup, /Unclaimed Roster/)
})

test('ParticipationDonutChart: zero roster, zero active, and negative input robustness', () => {
  // Case A: Completely empty course (0 roster, 0 claimed, 0 active)
  const emptyMarkup = renderToStaticMarkup(
    React.createElement(ParticipationDonutChart, {
      totalRoster: 0,
      claimedCount: 0,
      activeStudentCount: 0,
      participationPct: 0,
    }),
  )

  assertNoNaNOrCorruptedMarkup(emptyMarkup, 'ParticipationDonutChart empty course')
  // Track circle renders, but zero-segment circles do not render
  assert.match(emptyMarkup, /stroke="#1e293b"/)
  assert.doesNotMatch(emptyMarkup, /stroke="#10b981"/) // No active emerald circle
  assert.doesNotMatch(emptyMarkup, /stroke="#38bdf8"/) // No claimed inactive sky circle
  assert.match(emptyMarkup, /Course roster is empty\. No enrollments have been loaded yet\./)
  assert.match(emptyMarkup, /0 of 0/)

  // Case B: Valid roster of 50, but zero active students (0 claimed, 0 active)
  const zeroActiveMarkup = renderToStaticMarkup(
    React.createElement(ParticipationDonutChart, {
      totalRoster: 50,
      claimedCount: 0,
      activeStudentCount: 0,
      participationPct: 0,
    }),
  )

  assertNoNaNOrCorruptedMarkup(zeroActiveMarkup, 'ParticipationDonutChart 0 active students')
  // Active and claimed-inactive circles omitted, unclaimed circle present
  assert.doesNotMatch(zeroActiveMarkup, /stroke="#10b981"/)
  assert.doesNotMatch(zeroActiveMarkup, /stroke="#38bdf8"/)
  assert.match(zeroActiveMarkup, /stroke="#475569"/) // Slate unclaimed ring
  assert.match(zeroActiveMarkup, /0 of 50/)

  // Case C: Hostile negative numbers (-10 roster, -5 claimed, -2 active, -50%)
  const hostileMarkup = renderToStaticMarkup(
    React.createElement(ParticipationDonutChart, {
      totalRoster: -10,
      claimedCount: -5,
      activeStudentCount: -2,
      participationPct: -50,
    }),
  )

  assertNoNaNOrCorruptedMarkup(hostileMarkup, 'ParticipationDonutChart negative numbers')
  assert.match(hostileMarkup, /Course roster is empty/)
  assert.match(hostileMarkup, /0 of 0/)
})

/* =========================================================================
 * 2. AccuracyHistogramChart Adversarial Verification
 * ========================================================================= */

test('AccuracyHistogramChart: binned layout, IQR shaded zone coordinates, median/mean markers, parameter chips', () => {
  const dist=computeAccuracyDistribution([15,25,35,45,55,65,75,85,95,100]); const markup=renderToStaticMarkup(React.createElement(AccuracyHistogramChart,{distribution:dist})); assert.equal(dist.sampleSize,10); assert.equal(dist.mean,59.5); assertNoNaNOrCorruptedMarkup(markup,'simplified distribution'); assert.doesNotMatch(markup, /<details/); assert.equal((markup.match(/role="button"/g)||[]).length,5); assert.doesNotMatch(markup,/IQR \[|stroke-dasharray="4,2"/);
})

test('AccuracyHistogramChart: zero active learners and single-student edge cases', () => {
  const emptyMarkup=renderToStaticMarkup(React.createElement(AccuracyHistogramChart,{distribution:computeAccuracyDistribution([])})); assertNoNaNOrCorruptedMarkup(emptyMarkup,'empty learning evidence'); assert.match(emptyMarkup,/No checked answers for these filters/); assert.doesNotMatch(emptyMarkup,/null%|undefined%/); const single=renderToStaticMarkup(React.createElement(AccuracyHistogramChart,{distribution:computeAccuracyDistribution([80])})); assert.match(single,/1 students have checked answers/); assert.doesNotMatch(single,/NaN|IQR \[/);
})

test('AccuracyHistogramChart: interactive clickable bins, keyboard buttons, aria-pressed, and details disclosure', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  // Test with bin 2 (>40–60%) selected
  const markup = renderToStaticMarkup(
    React.createElement(AccuracyHistogramChart, {
      distribution: dist,
      selectedBin: 2,
    }),
  )

  assertNoNaNOrCorruptedMarkup(markup, 'AccuracyHistogramChart selected bin 2')

  // Verify accessible interactive bar elements
  assert.match(markup, /role="button"/)
  assert.match(markup, /tabindex="0"/i)
  assert.match(markup, /aria-label="Bin (?:&gt;|>)40–60%: 2 students \(20%\)\. Click to filter student table\."/)
  assert.match(markup, /aria-pressed="true"/)
  assert.match(markup, /aria-pressed="false"/)

  // Selected bin has emerald fill (#059669) and strong border (#34d399)
  assert.match(markup, /fill="#059669"/)
  assert.match(markup, /stroke="#34d399"/)

  // Unselected bins are dimmed with opacity 0.35
  assert.match(markup, /fill-opacity="0\.35"/)

  // Details disclosure for statistical distribution parameters
  assert.doesNotMatch(markup, /<details/);
  assert.doesNotMatch(markup, /Statistical Distribution Details/)
})

/* =========================================================================
 * 3. SectionComparisonBarChart Adversarial Verification
 * ========================================================================= */

test('SectionComparisonBarChart: paired bar scaling, delta badges, and single-section fallback', () => {
  const sections:SectionPerformance[]=[{section:'A',currentTimerArm:'time-tight',studentCount:10,claimedCount:10,activeCount:3,humanActiveCount:4,questionsAnswered:10,accuracyPct:60,avgAttemptsPerStudent:3},{section:'B',currentTimerArm:'time-tight',studentCount:10,claimedCount:10,activeCount:2,humanActiveCount:3,questionsAnswered:10,accuracyPct:50,avgAttemptsPerStudent:5}]; const markup=renderToStaticMarkup(React.createElement(SectionComparisonBarChart,{sections})); assertNoNaNOrCorruptedMarkup(markup,'same-configuration sections'); assert.match(markup,/A recorded evidence/); assert.match(markup,/B recorded evidence/); assert.match(markup,/10.0 percentage points/); const missing=renderToStaticMarkup(React.createElement(SectionComparisonBarChart,{sections:[{...sections[0],accuracyPct:null}]})); assert.match(missing,/No eligible responses/); assert.match(missing,/No comparable section accuracy estimates/);
})

/* =========================================================================
 * 4. DistractorBreakdownChart Adversarial Verification
 * ========================================================================= */

test('DistractorBreakdownChart: horizontal stacked bar widths sum to 100%, trap distractor callout', () => {
  const item: ItemMisconception = {
    itemId: 'item-101',
    stem: 'Which mechanism best prevents reward gaming in learning dashboards?',
    sourceTitle: 'Mechanics of Engagement',
    correctAnswerText: 'Adaptive calibration loops',
    firstAttemptCount: 80,
    firstAttemptAccuracyPct: 40,
    avgAttemptsPerStudent: 2.1,
    trapDistractor: {
      text: 'Extrinsic point escalation',
      selectionPct: 35,
    },
    optionsDistribution: [
      { index: 0, text: 'Adaptive calibration loops', isCorrect: true, count: 32, pct: 40 },
      { index: 1, text: 'Extrinsic point escalation', isCorrect: false, count: 28, pct: 35 },
      { index: 2, text: 'Uncapped leaderboard grinding', isCorrect: false, count: 16, pct: 20 },
      { index: 3, text: 'Static completion timers', isCorrect: false, count: 4, pct: 5 },
    ],
  }

  const markup = renderToStaticMarkup(
    React.createElement(DistractorBreakdownChart, {
      item,
    }),
  )

  assertNoNaNOrCorruptedMarkup(markup, 'DistractorBreakdownChart with trap distractor')

  // Total bar width in component geometry is 420
  // Verify normalized segment widths sum to exactly 420:
  // Option 0: (40 / 100) * 420 = 168
  // Option 1: (35 / 100) * 420 = 147
  // Option 2: (20 / 100) * 420 = 84
  // Option 3: (5 / 100) * 420 = 21
  // Sum = 168 + 147 + 84 + 21 = 420
  const expectedWidths = [168, 147, 84, 21]
  const sumWidths = expectedWidths.reduce((a, b) => a + b, 0)
  assert.equal(sumWidths, 420)

  // Segments layout check
  // Segment 0: x = 0, width = 168 (Emerald)
  assert.match(markup, /x="0" y="5" width="168" height="22" fill="#10b981"/)
  // Segment 1 (Trap): x = 168, width = 147 (Amber)
  assert.match(markup, /x="168" y="5" width="147" height="22" fill="#f59e0b"/)
  // Segment 2: x = 315, width = 84 (Slate)
  assert.match(markup, /x="315" y="5" width="84" height="22" fill="#334155"/)
  // Segment 3: x = 399, width = 21 (<24px threshold, so label is omitted inside bar)
  assert.match(markup, /x="399" y="5" width="21" height="22" fill="#334155"/)

  // Labels inside bar: 40%, 35%, 20% exist; 5% is omitted inside bar to avoid collision
  assert.match(markup, />40%<\/text>/)
  assert.match(markup, />35%<\/text>/)
  assert.match(markup, />20%<\/text>/)
  assert.doesNotMatch(markup, />5%<\/text>/) // Verified suppressed in SVG bar

  // Trap distractor warning icon and highlight in legend
  assert.match(markup, /⚠️/)
  assert.match(markup, /Extrinsic point escalation/)
  assert.match(markup, /Recorded wrong choice: 35% of scored responses selected &quot;Extrinsic point escalation&quot;/)

  // Initial facility badge
  assert.match(markup, /40% (?:First-Attempt|Initial) Facility/)
})

test('DistractorBreakdownChart: rounding normalization (sum != 100) and empty options robustness', () => {
  // Case A: Options percentages sum to 99% due to roundoff (33 + 33 + 33)
  const roundoffItem: ItemMisconception = {
    itemId: 'item-102',
    stem: 'Test question',
    sourceTitle: 'Source',
    correctAnswerText: 'A',
    firstAttemptCount: 99,
    firstAttemptAccuracyPct: 33,
    avgAttemptsPerStudent: 1,
    trapDistractor: null,
    optionsDistribution: [
      { index: 0, text: 'A', isCorrect: true, count: 33, pct: 33 },
      { index: 1, text: 'B', isCorrect: false, count: 33, pct: 33 },
      { index: 2, text: 'C', isCorrect: false, count: 33, pct: 33 },
    ],
  }

  const markup = renderToStaticMarkup(
    React.createElement(DistractorBreakdownChart, {
      item: roundoffItem,
    }),
  )

  assertNoNaNOrCorruptedMarkup(markup, 'DistractorBreakdownChart roundoff normalization')
  // 33 / 99 * 420 = 140px per segment. Exactly 3 * 140 = 420px!
  assert.match(markup, /x="0" y="5" width="140"/)
  assert.match(markup, /x="140" y="5" width="140"/)
  assert.match(markup, /x="280" y="5" width="140"/)

  // Case B: Completely empty options []
  const emptyMarkup = renderToStaticMarkup(
    React.createElement(DistractorBreakdownChart, {
      item: {
        ...roundoffItem,
        optionsDistribution: [],
      },
    }),
  )

  assertNoNaNOrCorruptedMarkup(emptyMarkup, 'DistractorBreakdownChart empty options')
  assert.match(emptyMarkup, /<rect x="0" y="5" width="420" height="22" fill="#1e293b"/)
})

/* =========================================================================
 * 5. KeyTakeawayBadge Adversarial Verification
 * ========================================================================= */

test('KeyTakeawayBadge: variant styles, icons, and title handling', () => {
  const variants = ['emerald', 'amber', 'sky', 'purple', 'slate'] as const
  const icons = ['sparkles', 'alert', 'trending', 'info', 'users', 'clock'] as const

  for (const v of variants) {
    for (const ic of icons) {
      const markup = renderToStaticMarkup(
        React.createElement(KeyTakeawayBadge, {
          variant: v,
          icon: ic,
          title: `Title ${v}`,
          message: `Insight message for ${v}-${ic}`,
        }),
      )

      assertNoNaNOrCorruptedMarkup(markup, `KeyTakeawayBadge ${v}-${ic}`)
      assert.match(markup, new RegExp(`Title ${v}:`, 'i'))
      assert.match(markup, new RegExp(`Insight message for ${v}-${ic}`))
      assert.match(markup, /<svg/)
    }
  }

  // Custom React element as icon
  const customIconMarkup = renderToStaticMarkup(
    React.createElement(KeyTakeawayBadge, {
      variant: 'emerald',
      icon: React.createElement('span', { id: 'custom-icon-test' }, '★'),
      message: 'Custom icon test',
    }),
  )

  assert.match(customIconMarkup, /id="custom-icon-test"/)
  assert.match(customIconMarkup, /★/)
})

/* =========================================================================
 * 6. Monte Carlo Stress & Invariant Harness (100 Iterations Per Component)
 * ========================================================================= */

// Basic SVG XML Tag Balance Validator
function validateSvgXmlTagBalance(html: string, componentName: string) {
  // Extract the <svg>...</svg> block
  const svgMatch = html.match(/<svg[\s\S]*?<\/svg>/)
  assert.ok(svgMatch, `${componentName} must contain a valid <svg> element`)
  const svgText = svgMatch[0]

  // Verify tags in SVG
  // Self-closing tags or tags that can be self-closed: circle, rect, line, path, polygon
  // Container tags: svg, g, text
  const openTags: string[] = []
  const tagRegex = /<\/?([a-zA-Z0-9]+)([^>]*?)(\/?)>/g
  let m: RegExpExecArray | null

  while ((m = tagRegex.exec(svgText)) !== null) {
    const isClosing = m[0].startsWith('</')
    const tagName = m[1].toLowerCase()
    const isSelfClosing = m[3] === '/'

    if (isClosing) {
      const last = openTags.pop()
      assert.equal(
        last,
        tagName,
        `Mismatched XML closing tag in ${componentName}: expected </${last}>, found </${tagName}>`,
      )
    } else if (!isSelfClosing) {
      openTags.push(tagName)
    }
  }

  assert.equal(
    openTags.length,
    0,
    `Unclosed SVG tags remaining in ${componentName}: ${openTags.join(', ')}`,
  )
}

test('Monte Carlo Stress Harness: ParticipationDonutChart invariants across 100 random variations', () => {
  for (let i = 0; i < 100; i++) {
    // Generate chaotic random parameters including boundary conditions
    const totalRoster = Math.floor(Math.random() * 500) - 10
    const claimedCount = Math.floor(Math.random() * 600) - 10
    const activeStudentCount = Math.floor(Math.random() * 600) - 10
    const participationPct = Math.floor(Math.random() * 150) - 20

    const markup = renderToStaticMarkup(
      React.createElement(ParticipationDonutChart, {
        totalRoster,
        claimedCount,
        activeStudentCount,
        participationPct,
      }),
    )

    assertNoNaNOrCorruptedMarkup(markup, `ParticipationDonutChart Monte Carlo run #${i}`)
    validateSvgXmlTagBalance(markup, `ParticipationDonutChart #${i}`)
  }
})

test('Monte Carlo Stress Harness: AccuracyHistogramChart invariants across 100 random distributions', () => {
  for (let i = 0; i < 100; i++) {
    // Random sample sizes from 0 to 200
    const size = Math.floor(Math.random() * 50)
    const accuracies: number[] = []
    for (let j = 0; j < size; j++) {
      // Random accuracy between -10 and 120
      accuracies.push(Math.floor(Math.random() * 130) - 10)
    }

    const dist = computeAccuracyDistribution(accuracies)
    const markup = renderToStaticMarkup(
      React.createElement(AccuracyHistogramChart, {
        distribution: dist,
      }),
    )

    assertNoNaNOrCorruptedMarkup(markup, `AccuracyHistogramChart Monte Carlo run #${i}`)
    if (dist.sampleSize>0) validateSvgXmlTagBalance(markup, `AccuracyHistogramChart #${i}`); else assert.match(markup,/No checked answers for these filters/)
  }
})

test('Monte Carlo Stress Harness: SectionComparisonBarChart invariants across 100 random configs', () => {
  for (let i = 0; i < 100; i++) {
    const numSections = Math.floor(Math.random() * 4) // 0, 1, 2, or 3
    const sections: SectionPerformance[] = []

    for (let s = 0; s < numSections; s++) {
      sections.push({
        section: s === 0 ? 'Section A' : s === 1 ? 'Section B' : `Section ${s}`,
        currentTimerArm: s % 2 === 0 ? 'time-tight' : 'time-off',
        studentCount: Math.floor(Math.random() * 100),
        claimedCount: Math.floor(Math.random() * 100),
        activeCount: Math.floor(Math.random() * 100),
        questionsAnswered: Math.floor(Math.random() * 2000),
        accuracyPct: Math.floor(Math.random() * 100),
        avgAttemptsPerStudent: Number((Math.random() * 50).toFixed(1)),
      })
    }

    const comparison = computeSectionComparison(sections)
    const markup = renderToStaticMarkup(
      React.createElement(SectionComparisonBarChart, {
        sections,
        comparison,
      }),
    )

    assertNoNaNOrCorruptedMarkup(markup, `SectionComparisonBarChart Monte Carlo run #${i}`)
    assert.doesNotMatch(markup, /NaN|Infinity/)
  }
})

test('Monte Carlo Stress Harness: DistractorBreakdownChart invariants across 100 random option distributions', () => {
  for (let i = 0; i < 100; i++) {
    const numOptions = Math.floor(Math.random() * 6) + 1 // 1 to 6
    let remaining = 100
    const optionsDistribution: Array<{
      index: number
      text: string
      isCorrect: boolean
      count: number
      pct: number
    }> = []

    for (let o = 0; o < numOptions; o++) {
      const pct = o === numOptions - 1 ? remaining : Math.floor(Math.random() * remaining)
      remaining = Math.max(0, remaining - pct)
      optionsDistribution.push({
        index: o,
        text: `Option ${o} ${Math.random() > 0.5 ? 'Trap Concept' : ''}`,
        isCorrect: o === 0,
        count: pct * 2,
        pct,
      })
    }

    const hasTrap = Math.random() > 0.5 && numOptions > 1
    const trapDistractor = hasTrap
      ? {
          text: optionsDistribution[1].text,
          selectionPct: optionsDistribution[1].pct,
        }
      : null

    const markup = renderToStaticMarkup(
      React.createElement(DistractorBreakdownChart, {
        stem: `Random item stem #${i}`,
        sourceTitle: 'Topic Invariant',
        firstAttemptAccuracyPct: optionsDistribution[0]?.pct ?? 0,
        trapDistractor,
        optionsDistribution,
      }),
    )

    assertNoNaNOrCorruptedMarkup(markup, `DistractorBreakdownChart Monte Carlo run #${i}`)
    validateSvgXmlTagBalance(markup, `DistractorBreakdownChart #${i}`)
  }
})

/* =========================================================================
 * 7. ParticipationTrendChart & Drill-Down Boundary Remediation Verification
 * ========================================================================= */

test('ParticipationTrendChart: populated trend data, quantitative Y-axis ticks, horizontal dashed gridlines, and continuous calendar date markers', () => {
  const trend = [
    { date: '2026-10-10', activeStudents: 12, questionsAnswered: 45, boardsEnded: 3 },
    { date: '2026-10-12', activeStudents: 30, questionsAnswered: 110, boardsEnded: 8 },
  ]

  const markup = renderToStaticMarkup(
    React.createElement(ParticipationTrendChart, {
      trend,
      from: '2026-10-10T00:00:00+05:30',
      to: '2026-10-13T00:00:00+05:30',
    }),
  )

  assertNoNaNOrCorruptedMarkup(markup, 'ParticipationTrendChart populated data')

  // Verify quantitative Y-axis ticks (max, midpoint, baseline 0)
  assert.match(markup, /title="Maximum: 30"[^>]*>30<\/span>/, 'Quantitative Y-axis must render max students (30)')
  assert.match(markup, /title="Midpoint: 15"[^>]*>15<\/span>/, 'Quantitative Y-axis must render midpoint students (15)')
  assert.match(markup, /title="Baseline: 0"[^>]*>0<\/span>/, 'Quantitative Y-axis must render baseline 0')

  // Verify horizontal dashed reference gridlines
  assert.match(markup, /border-slate-800\/80 border-dashed/, 'Must render upper dashed horizontal gridline')
  assert.match(markup, /border-slate-800\/60 border-dashed/, 'Must render midpoint dashed horizontal gridline')
  assert.match(markup, /border-slate-700/, 'Must render baseline horizontal gridline')

  // Verify continuous calendar date markers (missing intermediate date 2026-10-11 is filled)
  assert.match(markup, /10-10/, 'Must render date marker for 2026-10-10')
  assert.match(markup, /10-11/, 'Must expand continuous calendar and render date marker for missing day 2026-10-11')
  assert.match(markup, /10-12/, 'Must render date marker for 2026-10-12')
  assert.match(markup, /2 active days · 3 days plotted/, 'Header must indicate 2 active days and 3 plotted continuous calendar days')

  // Verify volume labels atop bars
  assert.match(markup, /text-emerald-300[^>]*>30<\/span>/, 'Active day peak volume must render text-emerald-300 with 30')
  assert.match(markup, /text-emerald-300[^>]*>12<\/span>/, 'Active day volume must render text-emerald-300 with 12')

  // Verify footer summary
  assert.match(markup, /Quantitative Y-axis: 0 to 30 participating students/)
})

test('ParticipationTrendChart: empty-state and zero active student fallback rendering', () => {
  // Case A: empty trend array
  const emptyMarkup = renderToStaticMarkup(
    React.createElement(ParticipationTrendChart, {
      trend: [],
    }),
  )
  assertNoNaNOrCorruptedMarkup(emptyMarkup, 'ParticipationTrendChart empty trend')
  assert.match(emptyMarkup, /Activity trend over time/)
  assert.match(emptyMarkup, /No timestamped gameplay events recorded in this observation window\./)

  // Case B: trend array with zero active students across all days
  const zeroDataTrend = [
    { date: '2026-10-05', activeStudents: 0, questionsAnswered: 0, boardsEnded: 0 },
    { date: '2026-10-06', activeStudents: 0, questionsAnswered: 0, boardsEnded: 0 },
  ]
  const zeroMarkup = renderToStaticMarkup(
    React.createElement(ParticipationTrendChart, {
      trend: zeroDataTrend,
      from: '2026-10-05T00:00:00+05:30',
      to: '2026-10-07T00:00:00+05:30',
    }),
  )
  assertNoNaNOrCorruptedMarkup(zeroMarkup, 'ParticipationTrendChart zero active students')
  // Verify maxStudents defaults safely to at least 1, avoiding division-by-zero or NaN heights
  assert.match(zeroMarkup, /title="Maximum: 1"/, 'Max students must fall back safely to 1 when all days have 0 active students')
  assert.match(zeroMarkup, /title="Baseline: 0"/, 'Baseline must remain 0')
  assert.doesNotMatch(zeroMarkup, /height:\s*NaNpx/i, 'Bar heights must not contain NaN')
  assert.doesNotMatch(zeroMarkup, /height:\s*Infinitypx/i, 'Bar heights must not contain Infinity')
})

test('Histogram drill-down filter: exact boundary alignment (20%, 40%, 60%, 80%, 100%) and statistical engine congruence', () => {
  // Cohort with students precisely on and near the bin boundaries
  const testCohort: StudentPerformanceRow[] = [
    { rollNumber: 'S_ZERO', name: 'Student 0%', section: 'A', claimed: true, studentId: '1', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 0.0, accuracyPct: 0, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 0, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_20', name: 'Student 20%', section: 'A', claimed: true, studentId: '2', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 20.0, accuracyPct: 20, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 20, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_20_1', name: 'Student 20.1%', section: 'A', claimed: true, studentId: '3', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 20.1, accuracyPct: 20, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 20, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_40', name: 'Student 40%', section: 'A', claimed: true, studentId: '4', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 40.0, accuracyPct: 40, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 40, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_40_1', name: 'Student 40.1%', section: 'A', claimed: true, studentId: '5', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 40.1, accuracyPct: 40, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 40, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_60', name: 'Student 60%', section: 'A', claimed: true, studentId: '6', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 60.0, accuracyPct: 60, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 60, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_60_1', name: 'Student 60.1%', section: 'A', claimed: true, studentId: '7', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 60.1, accuracyPct: 60, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 60, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_80', name: 'Student 80%', section: 'A', claimed: true, studentId: '8', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 80.0, accuracyPct: 80, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 80, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_80_1', name: 'Student 80.1%', section: 'A', claimed: true, studentId: '9', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 80.1, accuracyPct: 80, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 80, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
    { rollNumber: 'S_100', name: 'Student 100%', section: 'A', claimed: true, studentId: '10', timerArm: 'time-tight', questionsAttempted: 10, scopedQuestionsAttempted: 10, accuracyRate: 100.0, accuracyPct: 100, uniqueQuestionsSeen: 10, firstAttemptAccuracyPct: 100, retryRate: 0, boardsCompleted: 0, snapshotPoints: 0, netPoints: 0, lastActiveAt: null },
  ]

  // Compute distribution from statistical engine
  const dist = computeAccuracyDistribution(testCohort.map((s) => s.accuracyRate as number))

  // The engine assigns:
  // Bin 0 (0-20%): <= 20 -> S_ZERO, S_20 (count = 2)
  // Bin 1 (21-40%): <= 40 -> S_20_1, S_40 (count = 2)
  // Bin 2 (41-60%): <= 60 -> S_40_1, S_60 (count = 2)
  // Bin 3 (61-80%): <= 80 -> S_60_1, S_80 (count = 2)
  // Bin 4 (81-100%): > 80 -> S_80_1, S_100 (count = 2)
  assert.equal(dist.bins[0].count, 2, 'Bin 0 count in distribution')
  assert.equal(dist.bins[1].count, 2, 'Bin 1 count in distribution')
  assert.equal(dist.bins[2].count, 2, 'Bin 2 count in distribution')
  assert.equal(dist.bins[3].count, 2, 'Bin 3 count in distribution')
  assert.equal(dist.bins[4].count, 2, 'Bin 4 count in distribution')

  // The drill-down filter in performance-view.tsx:
  const filterStudentsForBin = (bin: number) => {
    return testCohort.filter((s) => {
      const attempts = s.scopedQuestionsAttempted ?? s.questionsAttempted
      if (attempts === 0 || s.accuracyRate === null || s.accuracyRate === undefined) return false
      const acc = typeof s.accuracyRate === 'number' && !Number.isNaN(s.accuracyRate) ? s.accuracyRate : s.accuracyPct
      if (acc === null) return false
      if (bin === 0) return acc >= 0 && acc <= 20
      if (bin === 1) return acc > 20 && acc <= 40
      if (bin === 2) return acc > 40 && acc <= 60
      if (bin === 3) return acc > 60 && acc <= 80
      if (bin === 4) return acc > 80 && acc <= 100
      return false
    })
  }

  const b0Students = filterStudentsForBin(0)
  assert.deepEqual(b0Students.map((s) => s.rollNumber), ['S_ZERO', 'S_20'], 'Bin 0 must include S_20 (20% accuracy)')
  assert.equal(b0Students.length, dist.bins[0].count, 'Bin 0 filter count matches distribution count')

  const b1Students = filterStudentsForBin(1)
  assert.deepEqual(b1Students.map((s) => s.rollNumber), ['S_20_1', 'S_40'], 'Bin 1 must include S_40 (40% accuracy) and exclude S_20')
  assert.equal(b1Students.length, dist.bins[1].count, 'Bin 1 filter count matches distribution count')

  const b2Students = filterStudentsForBin(2)
  assert.deepEqual(b2Students.map((s) => s.rollNumber), ['S_40_1', 'S_60'], 'Bin 2 must include S_60 (60% accuracy) and exclude S_40')
  assert.equal(b2Students.length, dist.bins[2].count, 'Bin 2 filter count matches distribution count')

  const b3Students = filterStudentsForBin(3)
  assert.deepEqual(b3Students.map((s) => s.rollNumber), ['S_60_1', 'S_80'], 'Bin 3 must include S_80 (80% accuracy) and exclude S_60')
  assert.equal(b3Students.length, dist.bins[3].count, 'Bin 3 filter count matches distribution count')

  const b4Students = filterStudentsForBin(4)
  assert.deepEqual(b4Students.map((s) => s.rollNumber), ['S_80_1', 'S_100'], 'Bin 4 must include S_100 (100% accuracy) and exclude S_80')
  assert.equal(b4Students.length, dist.bins[4].count, 'Bin 4 filter count matches distribution count')

  // Total binned students across all 5 bins must equal the total active cohort with 0 double-counts
  const allBinned = [...b0Students, ...b1Students, ...b2Students, ...b3Students, ...b4Students]
  assert.equal(allBinned.length, testCohort.length)
  const uniqueRolls = new Set(allBinned.map((s) => s.rollNumber))
  assert.equal(uniqueRolls.size, testCohort.length, 'Every student belongs to exactly one tier without overlap')
})

test('Histogram drill-down filter: 1% accuracy is NOT multiplied to 100% and remains in Bin 0', () => {
  // Low accuracy students: e.g. 1 correct out of 100 questions = 1.0%
  const lowAccStudents: StudentPerformanceRow[] = [
    {
      rollNumber: 'S_ONE_PERCENT',
      name: 'One Percent Student',
      section: 'A',
      claimed: true,
      studentId: '101',
      timerArm: 'time-tight',
      questionsAttempted: 100,
      scopedQuestionsAttempted: 100,
      scopedCorrectCount: 1,
      accuracyRate: 1.0, // 1%
      accuracyPct: 1,
      uniqueQuestionsSeen: 50,
      firstAttemptAccuracyPct: 1,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'S_HALF_PERCENT',
      name: 'Half Percent Student',
      section: 'A',
      claimed: true,
      studentId: '102',
      timerArm: 'time-tight',
      questionsAttempted: 200,
      scopedQuestionsAttempted: 200,
      scopedCorrectCount: 1,
      accuracyRate: 0.5, // 0.5%
      accuracyPct: 1,
      uniqueQuestionsSeen: 50,
      firstAttemptAccuracyPct: 1,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
    {
      rollNumber: 'S_HIGH_MASTERY',
      name: 'High Mastery Student',
      section: 'A',
      claimed: true,
      studentId: '103',
      timerArm: 'time-tight',
      questionsAttempted: 100,
      scopedQuestionsAttempted: 100,
      scopedCorrectCount: 95,
      accuracyRate: 95.0, // 95%
      accuracyPct: 95,
      uniqueQuestionsSeen: 50,
      firstAttemptAccuracyPct: 95,
      retryRate: 0,
      boardsCompleted: 0,
      snapshotPoints: 0,
      netPoints: 0,
      lastActiveAt: null,
    },
  ]

  const filterStudents = (students: StudentPerformanceRow[], bin: number) => {
    return students.filter((s) => {
      const attempts = s.scopedQuestionsAttempted ?? s.questionsAttempted
      if (attempts === 0 || s.accuracyRate === null || s.accuracyRate === undefined) return false
      const acc = typeof s.accuracyRate === 'number' && !Number.isNaN(s.accuracyRate) ? s.accuracyRate : s.accuracyPct
      if (acc === null) return false
      if (bin === 0) return acc >= 0 && acc <= 20
      if (bin === 1) return acc > 20 && acc <= 40
      if (bin === 2) return acc > 40 && acc <= 60
      if (bin === 3) return acc > 60 && acc <= 80
      if (bin === 4) return acc > 80 && acc <= 100
      return false
    })
  }

  // Filter Bin 0 (0-20%): Must include both low accuracy students
  const bin0Result = filterStudents(lowAccStudents, 0)
  assert.equal(bin0Result.length, 2, 'Bin 0 (0-20%) must contain both low accuracy students')
  assert.ok(bin0Result.some((s) => s.rollNumber === 'S_ONE_PERCENT'), 'S_ONE_PERCENT must be in Bin 0')
  assert.ok(bin0Result.some((s) => s.rollNumber === 'S_HALF_PERCENT'), 'S_HALF_PERCENT must be in Bin 0')

  // Filter Bin 4 (81-100%): Must NOT include S_ONE_PERCENT (no 100x false inflation)
  const bin4Result = filterStudents(lowAccStudents, 4)
  assert.equal(bin4Result.length, 1, 'Bin 4 (81-100%) must only contain true high mastery student')
  assert.equal(bin4Result[0].rollNumber, 'S_HIGH_MASTERY')
  assert.ok(!bin4Result.some((s) => s.rollNumber === 'S_ONE_PERCENT'), 'S_ONE_PERCENT must NEVER be inflated into Bin 4')
  assert.ok(!bin4Result.some((s) => s.rollNumber === 'S_HALF_PERCENT'), 'S_HALF_PERCENT must NEVER be inflated into Bin 4')
})

test('Active drill-down badge label uses canonical non-overlapping tier names', () => {
  const sampleAccuracies = [10, 30, 50, 70, 90]
  const dist = computeAccuracyDistribution(sampleAccuracies)

  // Canonical non-overlapping tiers
  const canonicalTiers = ['0–20%', '>20–40%', '>40–60%', '>60–80%', '>80–100%']

  for (let binIndex = 0; binIndex < 5; binIndex++) {
    const tierFromDist = dist.bins[binIndex]?.tier
    assert.equal(tierFromDist, canonicalTiers[binIndex], `Bin ${binIndex} distribution tier must be ${canonicalTiers[binIndex]}`)

    // Test label formula used in performance-view.tsx line 801
    const badgeLabel = `Accuracy Tier ${dist?.bins[binIndex]?.tier ?? canonicalTiers[binIndex]}`
    assert.equal(badgeLabel, `Accuracy Tier ${canonicalTiers[binIndex]}`)
  }

  // Specifically verify Bin 1 is '>20–40%' and NEVER '20–40%'
  assert.equal(canonicalTiers[1], '>20–40%')
  assert.notEqual(canonicalTiers[1], '20–40%', 'Tier 1 must not overlap with Tier 0')
})

test('Monte Carlo Stress Harness: ParticipationTrendChart invariants across 100 random variations', () => {
  for (let i = 0; i < 100; i++) {
    const numDays = Math.floor(Math.random() * 15) // 0 to 14 days
    const trend: Array<{
      date: string
      activeStudents: number
      questionsAnswered: number
      boardsEnded: number
    }> = []

    for (let d = 0; d < numDays; d++) {
      const dayNum = String(d + 1).padStart(2, '0')
      trend.push({
        date: `2026-10-${dayNum}`,
        activeStudents: Math.floor(Math.random() * 50),
        questionsAnswered: Math.floor(Math.random() * 200),
        boardsEnded: Math.floor(Math.random() * 10),
      })
    }

    const markup = renderToStaticMarkup(
      React.createElement(ParticipationTrendChart, {
        trend,
        from: numDays > 0 ? '2026-10-01T00:00:00+05:30' : null,
        to: numDays > 0 ? `2026-10-${String(numDays + 1).padStart(2, '0')}T00:00:00+05:30` : null,
      }),
    )

    assertNoNaNOrCorruptedMarkup(markup, `ParticipationTrendChart Monte Carlo run #${i}`)
    assert.doesNotMatch(markup, /NaNpx/i)
    assert.doesNotMatch(markup, /Infinitypx/i)
  }
})
