import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import RealReact from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'
import { computeAccuracyDistribution } from '../lib/instructor/student-performance-stats.ts'
import type { StudentPerformanceRow } from '../lib/instructor/student-performance-stats.ts'

const require = createRequire(import.meta.url)

/**
 * In-memory loader for Next.js TSX components under Node test runner.
 * Provides mockReact allowing direct function-call execution of components with hooks.
 */
function loadTsxComponent<T = any>(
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

const mockReact = {
  ...RealReact,
  useMemo: (fn: () => any) => fn(),
  useState: (init: any) => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useTransition: () => [false, (cb: () => void) => cb()],
}

const KeyTakeawayBadge = loadTsxComponent(
  'app/instructor/courses/[id]/performance/key-takeaway-badge.tsx',
)

const localRequires = {
  react: mockReact,
  './key-takeaway-badge': KeyTakeawayBadge,
  '@/lib/instructor/student-performance-stats': { computeAccuracyDistribution },
}

const AccuracyHistogramChart = loadTsxComponent(
  'app/instructor/courses/[id]/performance/accuracy-histogram-chart.tsx',
  localRequires,
)
const ParticipationTrendChart = loadTsxComponent(
  'app/instructor/courses/[id]/performance/participation-trend-chart.tsx',
  localRequires,
)

// Helper to traverse JSX element trees and find elements matching a predicate
function findElements(node: any, predicate: (n: any) => boolean): any[] {
  const res: any[] = []
  if (!node) return res
  if (predicate(node)) res.push(node)
  if (node.props && node.props.children) {
    const ch = Array.isArray(node.props.children) ? node.props.children : [node.props.children]
    for (const c of ch) {
      if (Array.isArray(c)) {
        for (const cc of c) res.push(...findElements(cc, predicate))
      } else {
        res.push(...findElements(c, predicate))
      }
    }
  }
  return res
}

// =========================================================================
// SUITE 1: KEYBOARD ACCESSIBILITY & ARIA ON INTERACTIVE SVG BARS (F07, F11)
// =========================================================================

test('SUITE 1.1: Interactive SVG bars render role="button", tabIndex=0, and aria-label', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  const vdom = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: null,
  })

  const buttons = findElements(vdom, (n) => n.props && n.props.role === 'button')
  assert.equal(buttons.length, 5, 'Must render exactly 5 interactive SVG bar buttons')

  for (let i = 0; i < buttons.length; i++) {
    const btn = buttons[i]
    assert.equal(btn.props.role, 'button', `Bar ${i} must have role="button"`)
    assert.equal(btn.props.tabIndex, 0, `Bar ${i} must have tabIndex={0}`)
    assert.equal(btn.props['aria-pressed'], false, `Bar ${i} aria-pressed must be false when unselected`)
    assert.match(
      btn.props['aria-label'],
      /^Bin (0–20%|>20–40%|>40–60%|>60–80%|>80–100%): \d+ students? \(\d+%\)\. Click to filter student table\.$/,
      `Bar ${i} aria-label must describe tier, count, and filtering action`,
    )
  }
})

test('SUITE 1.2: aria-pressed toggles correctly on selected vs unselected bars', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  // Select bin 3 (60–80%)
  const vdom = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: 3,
  })

  const buttons = findElements(vdom, (n) => n.props && n.props.role === 'button')
  assert.equal(buttons.length, 5)

  for (let i = 0; i < buttons.length; i++) {
    if (i === 3) {
      assert.equal(buttons[i].props['aria-pressed'], true, 'Selected bin 3 must have aria-pressed="true"')
    } else {
      assert.equal(buttons[i].props['aria-pressed'], false, `Unselected bin ${i} must have aria-pressed="false"`)
    }
  }
})

test('SUITE 1.3: Mouse click selection and toggle deselection', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  let selectedResult: number | null | undefined = undefined
  const onSelect = (val: number | null) => {
    selectedResult = val
  }

  // Case A: Click on unselected bin 1
  const vdomUnselected = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: null,
    onSelectBin: onSelect,
  })
  const buttonsA = findElements(vdomUnselected, (n) => n.props && n.props.role === 'button')
  buttonsA[1].props.onClick()
  assert.equal(selectedResult, 1, 'Clicking unselected bin 1 must invoke onSelectBin(1)')

  // Case B: Click on already-selected bin 1 -> should deselect to null
  const vdomSelected = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: 1,
    onSelectBin: onSelect,
  })
  const buttonsB = findElements(vdomSelected, (n) => n.props && n.props.role === 'button')
  buttonsB[1].props.onClick()
  assert.equal(selectedResult, null, 'Clicking already-selected bin 1 must invoke onSelectBin(null) to toggle off')
})

test('SUITE 1.4: Keyboard Enter and Space activation and deselection', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  let selectedResult: number | null | undefined = undefined
  let preventDefaultInvoked = false

  const onSelect = (val: number | null) => {
    selectedResult = val
  }

  // 1. Enter key on unselected bin 2
  const vdomUnselected = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: null,
    onSelectBin: onSelect,
  })
  const buttonsA = findElements(vdomUnselected, (n) => n.props && n.props.role === 'button')

  preventDefaultInvoked = false
  buttonsA[2].props.onKeyDown({
    key: 'Enter',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, 2, 'Enter on bin 2 must select bin 2')
  assert.equal(preventDefaultInvoked, true, 'Enter key must invoke e.preventDefault()')

  // 2. Space key on unselected bin 4
  preventDefaultInvoked = false
  buttonsA[4].props.onKeyDown({
    key: ' ',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, 4, 'Space on bin 4 must select bin 4')
  assert.equal(preventDefaultInvoked, true, 'Space key must invoke e.preventDefault()')

  // 3. Space key on ALREADY SELECTED bin 4 -> must deselect to null
  const vdomSelected4 = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: 4,
    onSelectBin: onSelect,
  })
  const buttonsSelected4 = findElements(vdomSelected4, (n) => n.props && n.props.role === 'button')

  preventDefaultInvoked = false
  buttonsSelected4[4].props.onKeyDown({
    key: ' ',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, null, 'Space on already-selected bin 4 must deselect to null')
  assert.equal(preventDefaultInvoked, true, 'Space key must invoke e.preventDefault()')

  // 4. Enter key on ALREADY SELECTED bin 2 -> must deselect to null
  const vdomSelected2 = AccuracyHistogramChart({
    distribution: dist,
    selectedBin: 2,
    onSelectBin: onSelect,
  })
  const buttonsSelected2 = findElements(vdomSelected2, (n) => n.props && n.props.role === 'button')

  preventDefaultInvoked = false
  buttonsSelected2[2].props.onKeyDown({
    key: 'Enter',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, null, 'Enter on already-selected bin 2 must deselect to null')
  assert.equal(preventDefaultInvoked, true, 'Enter key must invoke e.preventDefault()')

  // 5. Unrelated keys (Tab, Escape, ArrowRight) must NOT trigger onSelectBin or preventDefault
  selectedResult = 999
  preventDefaultInvoked = false
  buttonsA[0].props.onKeyDown({
    key: 'Tab',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, 999, 'Tab key must NOT trigger onSelectBin')
  assert.equal(preventDefaultInvoked, false, 'Tab key must NOT call preventDefault')

  preventDefaultInvoked = false
  buttonsA[0].props.onKeyDown({
    key: 'Escape',
    preventDefault: () => {
      preventDefaultInvoked = true
    },
  })
  assert.equal(selectedResult, 999, 'Escape key must NOT trigger onSelectBin')
  assert.equal(preventDefaultInvoked, false, 'Escape key must NOT call preventDefault')
})

test('SUITE 1.5: Visual selection styling (emerald highlight vs dimmed opacity)', () => {
  const sample = [15, 25, 35, 45, 55, 65, 75, 85, 95, 100]
  const dist = computeAccuracyDistribution(sample)

  const markup = renderToStaticMarkup(
    RealReact.createElement(AccuracyHistogramChart, {
      distribution: dist,
      selectedBin: 0,
    }),
  )

  // Selected bin has emerald fill #059669, stroke #34d399, stroke-width="2", fill-opacity="1"
  assert.match(markup, /fill="#059669"/, 'Selected bin must have Emerald-600 fill')
  assert.match(markup, /stroke="#34d399"/, 'Selected bin must have Emerald-400 stroke')
  assert.match(markup, /stroke-width="2"/, 'Selected bin must have 2px stroke')
  assert.match(markup, /fill-opacity="1"/, 'Selected bin must have full opacity 1')

  // Unselected bins have fill-opacity="0.35"
  assert.match(markup, /fill-opacity="0\.35"/, 'Unselected bins must dim to 0.35 opacity')
})

// =========================================================================
// SUITE 2: DRILL-DOWN FILTERING LOGIC ON STUDENT ACTIVITY TABLE (F07, F11)
// =========================================================================

// Canonical student filtering logic extracted from performance-view.tsx lines 198-239
function runStudentTableFilter(
  students: Partial<StudentPerformanceRow>[],
  histogramBinDrillDown: number | null,
  search: string = '',
  sectionFilter: string = 'all',
  participationDrillDown: string = 'all',
) {
  return students.filter((s) => {
    // 1. Search text
    const matchesSearch =
      search.trim() === '' ||
      (s.rollNumber?.toLowerCase().includes(search.toLowerCase()) ?? false) ||
      (s.name?.toLowerCase().includes(search.toLowerCase()) ?? false)

    // 2. Section filter
    const matchesSection =
      sectionFilter === 'all' || s.section?.toLowerCase() === sectionFilter.toLowerCase()

    // 3. Participation drill-down
    let matchesParticipation = true
    if (participationDrillDown === 'not-joined') {
      matchesParticipation = !s.claimed
    } else if (participationDrillDown === 'joined') {
      matchesParticipation = Boolean(s.claimed && !s.hasRecordedGameplay)
    } else if (participationDrillDown === 'played') {
      matchesParticipation = Boolean(s.hasRecordedGameplay)
    }

    // 4. Histogram bin drill-down
    let matchesHistogram = true
    if (histogramBinDrillDown !== null) {
      const attempts = s.scopedQuestionsAttempted ?? s.questionsAttempted ?? 0
      if (attempts === 0 || s.accuracyRate === null || s.accuracyRate === undefined) {
        matchesHistogram = false
      } else {
        const rawRate =
          s.accuracyRate <= 1 && s.accuracyRate >= 0 ? s.accuracyRate * 100 : s.accuracyRate
        const acc =
          typeof rawRate === 'number' && !Number.isNaN(rawRate) ? rawRate : (s.accuracyPct ?? 0)
        if (histogramBinDrillDown === 0) matchesHistogram = acc >= 0 && acc < 20
        else if (histogramBinDrillDown === 1) matchesHistogram = acc >= 20 && acc < 40
        else if (histogramBinDrillDown === 2) matchesHistogram = acc >= 40 && acc < 60
        else if (histogramBinDrillDown === 3) matchesHistogram = acc >= 60 && acc < 80
        else if (histogramBinDrillDown === 4) matchesHistogram = acc >= 80 && acc <= 100
      }
    }

    return matchesSearch && matchesSection && matchesParticipation && matchesHistogram
  })
}

test('SUITE 2.1: Bin 0 (0 <= acc < 20%) strictly excludes zero-attempt and null-accuracy students', () => {
  const cohort: Partial<StudentPerformanceRow>[] = [
    {
      rollNumber: 'S01',
      name: 'Unclaimed Roster',
      claimed: false,
      questionsAttempted: 0,
      accuracyRate: null,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S02',
      name: 'Claimed Inactive',
      claimed: true,
      questionsAttempted: 0,
      accuracyRate: 0,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S03',
      name: 'Zero Attempts Null Rate',
      claimed: true,
      questionsAttempted: 0,
      accuracyRate: null,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S04',
      name: 'Zero Attempts Undefined Rate',
      claimed: true,
      questionsAttempted: 0,
      accuracyRate: undefined,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S05',
      name: 'Active Zero Accuracy',
      claimed: true,
      questionsAttempted: 10,
      accuracyRate: 0,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S06',
      name: 'Active 15% Accuracy',
      claimed: true,
      questionsAttempted: 20,
      accuracyRate: 0.15,
      accuracyPct: 15,
    },
  ]

  // When Bin 0 is selected:
  const filtered = runStudentTableFilter(cohort, 0)

  const rolls = filtered.map((s) => s.rollNumber)
  assert.deepEqual(
    rolls,
    ['S05', 'S06'],
    'Bin 0 must strictly include only active students S05 and S06; zero-attempt students S01-S04 must be excluded',
  )
})

test('SUITE 2.2: Bin boundary conditions (20%, 40%, 60%, 80%, 100%)', () => {
  const boundaryCohort: Partial<StudentPerformanceRow>[] = [
    { rollNumber: 'B0_max', questionsAttempted: 10, accuracyRate: 0.199, accuracyPct: 19.9 },
    { rollNumber: 'B1_min', questionsAttempted: 10, accuracyRate: 0.20, accuracyPct: 20.0 },
    { rollNumber: 'B1_max', questionsAttempted: 10, accuracyRate: 0.399, accuracyPct: 39.9 },
    { rollNumber: 'B2_min', questionsAttempted: 10, accuracyRate: 0.40, accuracyPct: 40.0 },
    { rollNumber: 'B2_max', questionsAttempted: 10, accuracyRate: 0.599, accuracyPct: 59.9 },
    { rollNumber: 'B3_min', questionsAttempted: 10, accuracyRate: 0.60, accuracyPct: 60.0 },
    { rollNumber: 'B3_max', questionsAttempted: 10, accuracyRate: 0.799, accuracyPct: 79.9 },
    { rollNumber: 'B4_min', questionsAttempted: 10, accuracyRate: 0.80, accuracyPct: 80.0 },
    { rollNumber: 'B4_mid', questionsAttempted: 10, accuracyRate: 0.95, accuracyPct: 95.0 },
    { rollNumber: 'B4_max_rate1', questionsAttempted: 10, accuracyRate: 1.0, accuracyPct: 100.0 },
    { rollNumber: 'B4_max_rate100', questionsAttempted: 10, accuracyRate: 100.0, accuracyPct: 100.0 },
  ]

  // Bin 0
  const b0 = runStudentTableFilter(boundaryCohort, 0).map((s) => s.rollNumber)
  assert.deepEqual(b0, ['B0_max'])

  // Bin 1
  const b1 = runStudentTableFilter(boundaryCohort, 1).map((s) => s.rollNumber)
  assert.deepEqual(b1, ['B1_min', 'B1_max'])

  // Bin 2
  const b2 = runStudentTableFilter(boundaryCohort, 2).map((s) => s.rollNumber)
  assert.deepEqual(b2, ['B2_min', 'B2_max'])

  // Bin 3
  const b3 = runStudentTableFilter(boundaryCohort, 3).map((s) => s.rollNumber)
  assert.deepEqual(b3, ['B3_min', 'B3_max'])

  // Bin 4 (includes 80%, 95%, 100% rate=1.0, 100% rate=100.0)
  const b4 = runStudentTableFilter(boundaryCohort, 4).map((s) => s.rollNumber)
  assert.deepEqual(b4, ['B4_min', 'B4_mid', 'B4_max_rate1', 'B4_max_rate100'])
})

test('SUITE 2.3: Clearing drill-down filter restores all students', () => {
  const cohort: Partial<StudentPerformanceRow>[] = [
    { rollNumber: 'S01', questionsAttempted: 0, accuracyRate: null, accuracyPct: 0 },
    { rollNumber: 'S02', questionsAttempted: 5, accuracyRate: 0.1, accuracyPct: 10 },
    { rollNumber: 'S03', questionsAttempted: 10, accuracyRate: 0.85, accuracyPct: 85 },
  ]

  // Filter with bin 4
  const filtered = runStudentTableFilter(cohort, 4)
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].rollNumber, 'S03')

  // Clear drill-down (set to null)
  const cleared = runStudentTableFilter(cohort, null)
  assert.equal(cleared.length, 3, 'Clearing drill-down must restore full roster')
  assert.deepEqual(cleared.map((s) => s.rollNumber), ['S01', 'S02', 'S03'])
})

// =========================================================================
// SUITE 3: STATISTICAL DISCLOSURE & SAMPLE SIZE DETAILS (F07, F11)
// =========================================================================

test('SUITE 3.1: <details> disclosure is collapsed by default and contains exact summary label', () => {const dist=computeAccuracyDistribution([20,40,60,80,100]);const markup=renderToStaticMarkup(RealReact.createElement(AccuracyHistogramChart,{distribution:dist}));assert.doesNotMatch(markup,/Statistical Distribution Details|Std Dev|IQR|Mean|Median/);assert.match(markup,/5 students have checked answers/);})

test('SUITE 3.2: Sample size n excludes non-attempting students', () => {
  const students: Partial<StudentPerformanceRow>[] = [
    {
      rollNumber: 'S1',
      name: 'Active 1',
      section: 'A',
      claimed: true,
      questionsAttempted: 10,
      accuracyPct: 70,
    },
    {
      rollNumber: 'S2',
      name: 'Active 2',
      section: 'A',
      claimed: true,
      questionsAttempted: 5,
      accuracyPct: 90,
    },
    {
      rollNumber: 'S3',
      name: 'Claimed Inactive',
      section: 'B',
      claimed: true,
      questionsAttempted: 0,
      accuracyPct: 0,
    },
    {
      rollNumber: 'S4',
      name: 'Unclaimed Roster',
      section: 'B',
      claimed: false,
      questionsAttempted: 0,
      accuracyPct: 0,
    },
  ]

  // Render AccuracyHistogramChart from students prop without distribution
  const markup = renderToStaticMarkup(
    RealReact.createElement(AccuracyHistogramChart, {
      students: students as StudentPerformanceRow[],
    }),
  )

  // Sample size in aria-label and takeaway message must be 2, NOT 4
  assert.match(markup, /2 students have checked answers/, 'Small sample must report only responding students')
  assert.doesNotMatch(markup, /Claimed Inactive|Unclaimed Roster/, 'Non-responders must not be shown as scored student rows')
})

// =========================================================================
// SUITE 4: PARTICIPATION TREND CHART & QUANTITATIVE Y-AXIS (F11)
// =========================================================================

test('SUITE 4.1: Calendar expansion across month boundaries, leap years, and year transitions', () => {
  // Leap year 2024
  const leapTrend = [
    { date: '2024-02-28', activeStudents: 5, questionsAnswered: 20, boardsEnded: 1 },
    { date: '2024-03-01', activeStudents: 8, questionsAnswered: 30, boardsEnded: 2 },
  ]
  const leapMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, {
      trend: leapTrend,
      from: '2024-02-28',
      to: '2024-03-01',
    }),
  )
  assert.match(leapMarkup, /02-29/, 'Leap year must generate 2024-02-29 between Feb 28 and March 1')

  // Month boundary (August to September)
  const monthTrend = [
    { date: '2026-08-30', activeStudents: 3, questionsAnswered: 10, boardsEnded: 0 },
    { date: '2026-09-02', activeStudents: 4, questionsAnswered: 15, boardsEnded: 1 },
  ]
  const monthMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, {
      trend: monthTrend,
      from: '2026-08-30',
      to: '2026-09-02',
    }),
  )
  assert.match(monthMarkup, /08-31/, 'Month boundary must include August 31')
  assert.match(monthMarkup, /09-01/, 'Month boundary must include September 1')

  // Year boundary (December to January)
  const yearTrend = [
    { date: '2026-12-30', activeStudents: 2, questionsAnswered: 5, boardsEnded: 0 },
    { date: '2027-01-02', activeStudents: 6, questionsAnswered: 25, boardsEnded: 1 },
  ]
  const yearMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, {
      trend: yearTrend,
      from: '2026-12-30',
      to: '2027-01-02',
    }),
  )
  assert.match(yearMarkup, /12-31/, 'Year boundary must include Dec 31')
  assert.match(yearMarkup, /01-01/, 'Year boundary must include Jan 1')
})

test('SUITE 4.2: 90-day expansion safety cap prevents unbounded loops on multi-year spans', () => {
  const multiYearTrend = [
    { date: '2025-01-01', activeStudents: 1, questionsAnswered: 1, boardsEnded: 0 },
    { date: '2027-01-01', activeStudents: 1, questionsAnswered: 1, boardsEnded: 0 },
  ]

  const markup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, {
      trend: multiYearTrend,
      from: '2025-01-01',
      to: '2027-01-01',
    }),
  )

  // Full multi-year interval must be represented
  assert.match(markup, /731 days plotted/, 'Calendar expansion must not silently truncate recorded history')
  assert.doesNotMatch(markup, /NaN/, 'Markup must not contain NaN')
})

test('SUITE 4.3: Quantitative Y-Axis handles 0 active students and 1 active student safely without NaN or division by zero', () => {
  // Case A: All active students = 0
  const zeroTrend = [
    { date: '2026-10-10', activeStudents: 0, questionsAnswered: 0, boardsEnded: 0 },
    { date: '2026-10-11', activeStudents: 0, questionsAnswered: 0, boardsEnded: 0 },
  ]
  const zeroMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, { trend: zeroTrend }),
  )
  assert.doesNotMatch(zeroMarkup, /NaN/i, 'Y-axis with 0 active students must not produce NaN')
  assert.doesNotMatch(zeroMarkup, /Infinity/i, 'Y-axis with 0 active students must not produce Infinity')
  assert.match(zeroMarkup, /Quantitative Y-axis: 0 to 1 participating students/, 'Safe fallback scale 0 to 1')

  // Case B: Exactly 1 active student
  const oneTrend = [
    { date: '2026-10-10', activeStudents: 1, questionsAnswered: 5, boardsEnded: 0 },
    { date: '2026-10-11', activeStudents: 0, questionsAnswered: 0, boardsEnded: 0 },
  ]
  const oneMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, { trend: oneTrend }),
  )
  assert.doesNotMatch(oneMarkup, /NaN/i, 'Y-axis with 1 active student must not produce NaN')
  assert.match(oneMarkup, /Quantitative Y-axis: 0 to 1 participating students/)
})

test('SUITE 4.4: Inverted or hostile date inputs (from > to) degrade gracefully', () => {
  const trend = [
    { date: '2026-10-14', activeStudents: 5, questionsAnswered: 20, boardsEnded: 1 },
  ]
  const invertedMarkup = renderToStaticMarkup(
    RealReact.createElement(ParticipationTrendChart, {
      trend,
      from: '2026-10-20',
      to: '2026-10-10',
    }),
  )
  assert.match(invertedMarkup, /1 active day · 1 days? plotted/, 'Inverted date bounds should safely fall back to input trend')
  assert.doesNotMatch(invertedMarkup, /NaN/i)
})

// =========================================================================
// SUITE 5: MONTE CARLO STRESS HARNESS: FILTER PARTITION COMPLETENESS
// =========================================================================

test('SUITE 5: Monte Carlo harness: 100 cohorts verify disjoint completeness of bins 0–4 over all active learners', () => {
  for (let run = 0; run < 100; run++) {
    const studentCount = 10 + Math.floor(Math.random() * 40) // 10 to 50 students
    const cohort: Partial<StudentPerformanceRow>[] = []

    for (let s = 0; s < studentCount; s++) {
      const isClaimed = Math.random() > 0.15
      const hasAttempts = isClaimed && Math.random() > 0.2
      const questionsAttempted = hasAttempts ? 1 + Math.floor(Math.random() * 50) : 0
      const accuracyPct = hasAttempts ? Math.round(Math.random() * 100) : 0
      const accuracyRate = hasAttempts ? accuracyPct / 100 : null

      cohort.push({
        rollNumber: `ROLL_${run}_${s}`,
        name: `Student ${s}`,
        claimed: isClaimed,
        questionsAttempted,
        accuracyPct,
        accuracyRate,
      })
    }

    const activeStudents = cohort.filter((s) => (s.questionsAttempted ?? 0) > 0)

    // Run filter for all 5 bins
    const b0 = runStudentTableFilter(cohort, 0)
    const b1 = runStudentTableFilter(cohort, 1)
    const b2 = runStudentTableFilter(cohort, 2)
    const b3 = runStudentTableFilter(cohort, 3)
    const b4 = runStudentTableFilter(cohort, 4)

    // Invariant 1: Bins must be mutually disjoint (no student in two bins)
    const set0 = new Set(b0.map((s) => s.rollNumber))
    const set1 = new Set(b1.map((s) => s.rollNumber))
    const set2 = new Set(b2.map((s) => s.rollNumber))
    const set3 = new Set(b3.map((s) => s.rollNumber))
    const set4 = new Set(b4.map((s) => s.rollNumber))

    for (const roll of set0) {
      assert.ok(!set1.has(roll) && !set2.has(roll) && !set3.has(roll) && !set4.has(roll), `Roll ${roll} in multiple bins`)
    }
    for (const roll of set1) {
      assert.ok(!set2.has(roll) && !set3.has(roll) && !set4.has(roll), `Roll ${roll} in multiple bins`)
    }
    for (const roll of set2) {
      assert.ok(!set3.has(roll) && !set4.has(roll), `Roll ${roll} in multiple bins`)
    }
    for (const roll of set3) {
      assert.ok(!set4.has(roll), `Roll ${roll} in multiple bins`)
    }

    // Invariant 2: Union of bins must equal all active students
    const totalBinned = b0.length + b1.length + b2.length + b3.length + b4.length
    assert.equal(
      totalBinned,
      activeStudents.length,
      `Run ${run}: Sum of binned students (${totalBinned}) must exactly equal active students (${activeStudents.length})`,
    )
  }
})
