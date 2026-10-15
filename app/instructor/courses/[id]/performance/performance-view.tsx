'use client'

import { useState, useTransition, useMemo, useEffect, useRef } from 'react'
import { useRouter, usePathname, useSearchParams } from 'next/navigation'
import {
  ArrowDownToLine,
  ArrowUpDown,
  BarChart3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  FileText,
  Filter,
  Loader2,
  Search,
  Sparkles,
  Users,
  X,
  HelpCircle,
} from 'lucide-react'
import GlassPanel from '@/components/GlassPanel'
import type {
  CoursePerformanceData,
  StudentPerformanceRow,
} from '@/lib/instructor/student-performance-stats'
import {
  type ReportingScope,
  formatScopeLabel,
  buildScopeQueryString,
  formatIstDateTime,
} from '@/lib/instructor/reporting-scope'
import {
  saveReviewedReportAction,
  prepareStudentReportAction,
} from './report-actions'
import ParticipationCompositionBars from './participation-composition-bars'
import AccuracyHistogramChart from './accuracy-histogram-chart'
import QuestionReviewList from './question-review-list'
import GameBreakdownPanel from './game-breakdown-panel'
import SectionComparisonBarChart from './section-comparison-bar-chart'
import ParticipationTrendChart from './participation-trend-chart'
import ReportPreviewPanel from './report-preview-panel'

interface Props {
  data: CoursePerformanceData
  initialScope?: ReportingScope
  reportPreview: {token:string;html:string}
}

type ViewTab = 'overview' | 'questions' | 'report'

type SortField =
  | 'rollNumber'
  | 'name'
  | 'section'
  | 'claimed'
  | 'questionsAttempted'
  | 'uniqueQuestionsSeen'
  | 'accuracyPct'
  | 'firstAttemptAccuracyPct'
  | 'netPoints'
  | 'lastActiveAt'

type SortDirection = 'asc' | 'desc'

function toIstDateOnly(isoOrDate: string | null | undefined, isExclusiveUpperBound = false): string {
  if (!isoOrDate) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) return isoOrDate
  const d = new Date(isoOrDate)
  if (Number.isNaN(d.getTime())) return ''
  const targetDate = isExclusiveUpperBound ? new Date(d.getTime() - 1000) : d
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(targetDate)
}

function getTodayIstString(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
}

function getDaysAgoIstString(daysAgo: number): string {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d)
}

type PeriodPreset = 'all' | 'today' | 'last7' | 'custom'

function detectPeriodPreset(fromIso: string | null | undefined, toIso: string | null | undefined): PeriodPreset {
  if (!fromIso && !toIso) return 'all'
  const todayStr = getTodayIstString()
  const fromYmd = toIstDateOnly(fromIso)
  const toYmd = toIstDateOnly(toIso, true)

  if (fromYmd === todayStr && toYmd === todayStr) return 'today'

  const last7Str = getDaysAgoIstString(6)
  if (fromYmd === last7Str && toYmd === todayStr) return 'last7'

  return 'custom'
}

export default function PerformanceView({ data, initialScope, reportPreview }: Props) {
  const router = useRouter()
  const pathname = usePathname()

  const [activeTab, setActiveTab] = useState<ViewTab>('overview')
  const [studentReportPreview,setStudentReportPreview] = useState<{token:string;html:string}|null>(null)

  // Search
  const [search, setSearch] = useState('')

  // Active Scope derived from server data.scope
  const activeSection = data.scope?.section ?? 'all'
  const activeBasis = data.scope?.attemptBasis ?? 'first'
  const activeGameType = data.scope?.gameType ?? 'all'
  const isBoardOnlyScope = activeGameType === 'connections' || activeGameType === 'crossword'
  const hasQuizReviewScope = !data.scope?.gameType || ['quiz', 'quiz-normal', 'quiz-rapid'].includes(data.scope.gameType)
  const boardOutcomes = useMemo(
    () => (data.gameOutcomes ?? []).filter((game) => game.gameType === activeGameType),
    [data.gameOutcomes, activeGameType],
  )
  const boardSummary = useMemo(
    () => boardOutcomes.reduce(
      (summary, game) => ({
        started: summary.started + game.startedCount,
        ended: summary.ended + game.solvedCount + game.unsolvedCount + game.expiredCount,
        solved: summary.solved + game.solvedCount,
        open: summary.open + (game.openCount ?? 0),
      }),
      { started: 0, ended: 0, solved: 0, open: 0 },
    ),
    [boardOutcomes],
  )
  const reviewItemsWithMisses = useMemo(
    () => data.challengingItems.filter((item) => (
      item.correctResponseCount === undefined
        ? item.firstAttemptAccuracyPct < 100
        : item.correctResponseCount < item.firstAttemptCount
    )),
    [data.challengingItems],
  )

  const initialPreset = useMemo(() => {
    return detectPeriodPreset(data.scope?.from, data.scope?.to)
  }, [data.scope?.from, data.scope?.to])

  // Pending filter state (controls UI before explicit Apply click)
  const [pendingSection, setPendingSection] = useState<string>(activeSection)
  const [pendingBasis, setPendingBasis] = useState<'first' | 'repeat' | 'all'>(activeBasis)
  const [pendingGameType, setPendingGameType] = useState<string>(activeGameType)
  const [pendingRelease,setPendingRelease] = useState<string>(data.scope?.releaseId ?? 'all')
  const [pendingPeriod, setPendingPeriod] = useState<PeriodPreset>(initialPreset)
  const [pendingFrom, setPendingFrom] = useState<string>(() => toIstDateOnly(data.scope?.from))
  const [pendingTo, setPendingTo] = useState<string>(() => toIstDateOnly(data.scope?.to, true))
  const [dateError, setDateError] = useState<string | null>(null)

  // Interactive Chart Drill-Down State (R10, R11, R17)
  const [participationDrillDown, setParticipationDrillDown] = useState<'all' | 'not-joined' | 'joined' | 'played'>('all')
  const [histogramBinDrillDown, setHistogramBinDrillDown] = useState<number | null>(null)

  // Keep pending controls in sync when data.scope updates from URL
  useEffect(() => {
    setPendingSection(data.scope?.section ?? 'all')
    setPendingBasis(data.scope?.attemptBasis ?? 'first')
    setPendingGameType(data.scope?.gameType ?? 'all')
    setPendingRelease(data.scope?.releaseId ?? 'all')
    const nextPreset = detectPeriodPreset(data.scope?.from, data.scope?.to)
    setPendingPeriod(nextPreset)
    setPendingFrom(toIstDateOnly(data.scope?.from))
    setPendingTo(toIstDateOnly(data.scope?.to, true))
    setDateError(null)
  }, [data.scope])

  useEffect(() => {
    if (!hasQuizReviewScope && activeTab === 'questions') setActiveTab('overview')
  }, [hasQuizReviewScope, activeTab])

  // Track if pending controls differ from active server scope
  const hasPendingChanges = useMemo(() => {
    const activeFromStr = toIstDateOnly(data.scope?.from)
    const activeToStr = toIstDateOnly(data.scope?.to, true)
    return (
      pendingSection !== activeSection ||
      pendingBasis !== activeBasis ||
      pendingGameType !== activeGameType ||
      pendingRelease !== (data.scope?.releaseId ?? 'all') ||
      pendingPeriod !== initialPreset ||
      (pendingPeriod === 'custom' && (pendingFrom !== activeFromStr || pendingTo !== activeToStr))
    )
  }, [pendingSection, pendingBasis, pendingGameType, pendingRelease, pendingPeriod, pendingFrom, pendingTo, activeSection, activeBasis, activeGameType, initialPreset, data.scope])

  // Table Sorting & Pagination
  const [sortField, setSortField] = useState<SortField>('rollNumber')
  const [sortDir, setSortDir] = useState<SortDirection>('asc')
  const [currentPage, setCurrentPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<number>(25)

  // Slide-over Drawer for individual student details
  const [selectedStudent, setSelectedStudent] = useState<StudentPerformanceRow | null>(null)
  const studentDialog = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!selectedStudent) return
    const previous = document.activeElement as HTMLElement | null
    studentDialog.current?.focus()
    const onKey = (event:KeyboardEvent) => {
      if (event.key === 'Escape') {event.preventDefault();setSelectedStudent(null)}
      if (event.key !== 'Tab') return
      const controls = [...(studentDialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, select, [tabindex="0"]') ?? [])]
      const first = controls[0], last = controls[controls.length-1]
      if (!first) {event.preventDefault();return}
      if (event.shiftKey && (document.activeElement === first || document.activeElement === studentDialog.current)) {event.preventDefault();last.focus()}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();first.focus()}
    }
    document.addEventListener('keydown',onKey)
    return () => {document.removeEventListener('keydown',onKey);if (previous?.isConnected) previous.focus()}
  },[selectedStudent])
  useEffect(()=>{setStudentReportPreview(null);setCohortReportResult(null)},[reportPreview.token])

  // Report Generation State
  const [isGeneratingCohort, startCohortTransition] = useTransition()
  const [cohortReportResult, setCohortReportResult] = useState<{ success: boolean; reportId?: string; error?: string } | null>(null)
  const [activeStudentReportLoading, setActiveStudentReportLoading] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Scope query string for export
  const exportQueryString = useMemo(() => {
    return buildScopeQueryString({
      section: data.scope?.section ?? null,
      attemptBasis: data.scope?.attemptBasis ?? 'first',
      from: data.scope?.from ?? null,
      to: data.scope?.to ?? null,
      gameType: data.scope?.gameType ?? null,
      releaseId: data.scope?.releaseId ?? null,
      asOf: data.asOf ?? data.scope?.asOf,
      metricVersion: data.metricVersion ?? data.scope?.metricVersion,
    })
  }, [data.scope, data.asOf, data.metricVersion])

  // Handle updating global scope via URL
  const handleScopeUpdate = (updates: {
    section?: string | null
    attemptBasis?: 'first' | 'repeat' | 'all'
    from?: string | null
    to?: string | null
    gameType?: string | null
    releaseId?: string | null
  }) => {
    const nextSection = updates.section !== undefined ? updates.section : (data.scope?.section ?? null)
    const nextBasis = updates.attemptBasis !== undefined ? updates.attemptBasis : (data.scope?.attemptBasis ?? 'first')
    const nextFrom = updates.from !== undefined ? updates.from : (data.scope?.from ?? null)
    const nextTo = updates.to !== undefined ? updates.to : (data.scope?.to ?? null)
    const nextGameType = updates.gameType !== undefined ? updates.gameType : (data.scope?.gameType ?? null)
    const nextReleaseId = updates.releaseId !== undefined ? updates.releaseId : (data.scope?.releaseId ?? null)

    const qs = buildScopeQueryString({
      section: nextSection,
      attemptBasis: nextBasis,
      from: nextFrom,
      to: nextTo,
      gameType: nextGameType,
      releaseId: nextReleaseId,
      asOf: data.asOf ?? data.scope?.asOf,
      metricVersion: data.metricVersion ?? data.scope?.metricVersion,
    })
    router.push(`${pathname}${qs ? `?${qs}` : ''}`)
  }

  // Explicit Apply Filters handler
  const handleApplyFilters = () => {
    let fromVal: string | null = null
    let toVal: string | null = null

    if (pendingPeriod === 'today') {
      const todayStr = getTodayIstString()
      fromVal = todayStr
      toVal = todayStr
    } else if (pendingPeriod === 'last7') {
      fromVal = getDaysAgoIstString(6) // 7 days including today (days 0..6)
      toVal = getTodayIstString()
    } else if (pendingPeriod === 'custom') {
      if (!pendingFrom || !pendingTo) {
        setDateError('Please enter both start and end dates.')
        return
      }
      if (pendingFrom > pendingTo) {
        setDateError('Start date must be on or before end date.')
        return
      }
      fromVal = pendingFrom
      toVal = pendingTo
    }

    setDateError(null)
    handleScopeUpdate({
      section: pendingSection === 'all' ? null : pendingSection,
      attemptBasis: pendingBasis,
      from: fromVal,
      to: toVal,
      gameType: pendingGameType === 'all' ? null : pendingGameType,
      releaseId: pendingRelease === 'all' ? null : pendingRelease,
    })
  }

  // Reset Filters handler
  const handleResetFilters = () => {
    setPendingSection('all')
    setPendingBasis('first')
    setPendingPeriod('all')
    setPendingFrom('')
    setPendingTo('')
    setPendingGameType('all')
    setPendingRelease('all')
    setDateError(null)
    handleScopeUpdate({
      section: null,
      attemptBasis: 'first',
      from: null,
      to: null,
      gameType: null,
      releaseId: null,
    })
  }

  // Filter students based on search, section, and interactive chart drill-downs
  const filteredStudents = useMemo(() => {
    return data.students.filter((s) => {
      // 1. Search text
      const matchesSearch =
        search.trim() === '' ||
        s.rollNumber.toLowerCase().includes(search.toLowerCase()) ||
        s.name.toLowerCase().includes(search.toLowerCase())

      // 2. Section filter
      const matchesSection =
        activeSection === 'all' || s.section.toLowerCase() === activeSection.toLowerCase()

      // 3. Participation drill-down (F05)
      let matchesParticipation = true
      if (participationDrillDown === 'not-joined') {
        matchesParticipation = !s.claimed
      } else if (participationDrillDown === 'joined') {
        matchesParticipation = s.claimed && !s.hasRecordedGameplay
      } else if (participationDrillDown === 'played') {
        matchesParticipation = Boolean(s.hasRecordedGameplay)
      }

      // 4. Histogram bin drill-down (F07, F11)
      let matchesHistogram = true
      if (histogramBinDrillDown !== null) {
        const attempts = s.scopedQuestionsAttempted ?? s.questionsAttempted
        if (attempts === 0 || s.accuracyRate === null || s.accuracyRate === undefined) {
          matchesHistogram = false
        } else {
          const acc = typeof s.accuracyRate === 'number' && !Number.isNaN(s.accuracyRate) ? s.accuracyRate : s.accuracyPct
          if (acc === null) {
            matchesHistogram = false
          } else {
            if (histogramBinDrillDown === 0) matchesHistogram = acc >= 0 && acc <= 20
            else if (histogramBinDrillDown === 1) matchesHistogram = acc > 20 && acc <= 40
            else if (histogramBinDrillDown === 2) matchesHistogram = acc > 40 && acc <= 60
            else if (histogramBinDrillDown === 3) matchesHistogram = acc > 60 && acc <= 80
            else if (histogramBinDrillDown === 4) matchesHistogram = acc > 80 && acc <= 100
          }
        }
      }

      return matchesSearch && matchesSection && matchesParticipation && matchesHistogram
    })
  }, [data.students, search, activeSection, participationDrillDown, histogramBinDrillDown])

  // Sort students
  const sortedStudents = useMemo(() => {
    return [...filteredStudents].sort((a, b) => {
      let cmp = 0
      switch (sortField) {
        case 'rollNumber':
          cmp = a.rollNumber.localeCompare(b.rollNumber)
          break
        case 'name':
          cmp = a.name.localeCompare(b.name)
          break
        case 'section':
          cmp = a.section.localeCompare(b.section)
          break
        case 'claimed':
          cmp = Number(a.claimed) - Number(b.claimed)
          break
        case 'questionsAttempted':
          cmp = (a.scopedQuestionsAttempted ?? 0) - (b.scopedQuestionsAttempted ?? 0)
          break
        case 'uniqueQuestionsSeen':
          cmp = a.uniqueQuestionsSeen - b.uniqueQuestionsSeen
          break
        case 'accuracyPct':
          cmp = (a.accuracyPct ?? -1) - (b.accuracyPct ?? -1)
          break
        case 'firstAttemptAccuracyPct':
          cmp = (a.firstAttemptAccuracyPct ?? -1) - (b.firstAttemptAccuracyPct ?? -1)
          break
        case 'netPoints':
          cmp = a.netPoints - b.netPoints
          break
        case 'lastActiveAt':
          cmp = new Date(a.lastActiveAt ?? 0).getTime() - new Date(b.lastActiveAt ?? 0).getTime()
          break
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [filteredStudents, sortField, sortDir])

  const totalPages = Math.max(1, Math.ceil(sortedStudents.length / pageSize))
  const paginatedStudents = useMemo(() => {
    const start = (currentPage - 1) * pageSize
    return sortedStudents.slice(start, start + pageSize)
  }, [sortedStudents, currentPage, pageSize])

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortDir(
        field === 'rollNumber' || field === 'name' || field === 'section' ? 'asc' : 'desc',
      )
    }
    setCurrentPage(1)
  }

  const handleClearDrillDown = () => {
    setParticipationDrillDown('all')
    setHistogramBinDrillDown(null)
    setCurrentPage(1)
  }

  const handleGenerateCohortReport = () => {
    setNotice(null)
    startCohortTransition(async () => {
      const res = await saveReviewedReportAction(data.courseId,(studentReportPreview ?? reportPreview).token)
      setCohortReportResult(res)
      if (!res.success) setNotice(res.error ?? 'Unable to save reviewed report')
    })
  }

  const handleGenerateStudentReport = async (rollNumber: string) => {
    setActiveStudentReportLoading(rollNumber)
    try {
      const res = await prepareStudentReportAction(data.courseId,rollNumber,exportQueryString)
      if (res.success && res.token && res.html) {
        setStudentReportPreview({token:res.token,html:res.html})
        setCohortReportResult(null)
        setSelectedStudent(null)
        setActiveTab('report')
      } else setNotice(res.error ?? 'Unable to preview this student report')
    } finally {setActiveStudentReportLoading(null)}
  }

  const scopeLabel = data.scope ? formatScopeLabel(data.scope) : 'All recorded activity'
  const isDrillDownActive = participationDrillDown !== 'all' || histogramBinDrillDown !== null

  return (
    <div className="space-y-6">
      {notice && (
        <div className="flex items-center justify-between p-4 rounded-lg bg-rose-950/60 border border-rose-800 text-rose-200 text-xs">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="cursor-pointer">
            <X className="w-4 h-4 text-rose-400" />
          </button>
        </div>
      )}

      {/* Scope Header Banner & Primary Action Controls (R09) */}
      <GlassPanel className="p-4 space-y-4">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400" />
              <span className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                Active Observation Scope
              </span>
            </div>
            <p className="text-sm font-medium text-white">{scopeLabel}</p>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => {setStudentReportPreview(null);setCohortReportResult(null);setActiveTab('report')}}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-emerald-400" />
              Preview report for this view
            </button>

            <a
              href={`/instructor/courses/${data.courseId}/performance/export?${exportQueryString}`}
              download
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
            >
              <ArrowDownToLine className="w-3.5 h-3.5" />
              Export activity data (CSV)
            </a>
          </div>
        </div>

        {/* Global Scope Filter Selectors Bar (F07) */}
        <div className="flex items-center gap-3.5 flex-wrap pt-3 border-t border-slate-800/80 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Section:</span>
            <select
              value={pendingSection}
              aria-label="Section"
              onChange={(e) => setPendingSection(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="all">All sections</option>
              {(data.availableSections ?? data.sections.map(s=>s.section)).map((section) => (
                <option key={section} value={section}>
                  {section}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Attempt basis:</span>
            <select
              value={pendingBasis}
              aria-label="Response basis"
              onChange={(e) => setPendingBasis(e.target.value as 'first' | 'repeat' | 'all')}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="first">First response only (deterministic)</option>
              <option value="repeat">Repeat responses only</option>
              <option value="all">All attempts (including retries)</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Period:</span>
            <select
              value={pendingPeriod}
              aria-label="Period"
              onChange={(e) => {
                const val = e.target.value as PeriodPreset
                setPendingPeriod(val)
                setDateError(null)
                if (val === 'all') {
                  setPendingFrom('')
                  setPendingTo('')
                } else if (val === 'today') {
                  const todayStr = getTodayIstString()
                  setPendingFrom(todayStr)
                  setPendingTo(todayStr)
                } else if (val === 'last7') {
                  setPendingFrom(getDaysAgoIstString(6))
                  setPendingTo(getTodayIstString())
                } else if (val === 'custom') {
                  const todayStr = getTodayIstString()
                  if (!pendingFrom) setPendingFrom(todayStr)
                  if (!pendingTo) setPendingTo(todayStr)
                }
              }}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="all">All recorded activity</option>
              <option value="today">Today (IST)</option>
              <option value="last7">Last 7 days</option>
              <option value="custom">Custom range...</option>
            </select>
          </div>

          {pendingPeriod === 'custom' && (
            <div className="flex items-center gap-2 flex-wrap bg-slate-900/90 border border-slate-700/80 px-2.5 py-1 rounded">
              <span className="text-slate-400">From:</span>
              <input
                type="date"
                value={pendingFrom}
                aria-label="From date (IST)"
                onChange={(e) => {
                  setPendingFrom(e.target.value)
                  setDateError(null)
                }}
                className="bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
              />
              <span className="text-slate-400">To:</span>
              <input
                type="date"
                value={pendingTo}
                aria-label="Through date (IST)"
                onChange={(e) => {
                  setPendingTo(e.target.value)
                  setDateError(null)
                }}
                className="bg-slate-950 border border-slate-700 rounded px-2 py-0.5 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400 font-medium">Game format:</span>
            <select
              value={pendingGameType}
              aria-label="Game format"
              onChange={(e) => setPendingGameType(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-emerald-500"
            >
              <option value="all">All game formats (Quiz primary)</option>
              <option value="quiz">Quiz</option>
              <option value="quiz-normal">Quiz — normal mode</option>
              <option value="quiz-rapid">Quiz — rapid mode</option>
              <option value="match">Match</option>
              <option value="choose-word">Choose Word</option>
              <option value="connections">Connections</option>
              <option value="crossword">Crossword</option>
            </select>
          </div>

          <div className="flex items-center gap-2 flex-wrap max-w-full">
          <label className="flex items-center gap-2 text-slate-400">Release:
            <select aria-label="Release" value={pendingRelease} onChange={e=>setPendingRelease(e.target.value)} className="max-w-[12rem] truncate rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-200">
              <option value="all">All represented releases</option>
              {(data.availableReleases ?? []).map(release=><option key={release.id} value={release.id}>{release.label}</option>)}
            </select>
          </label>
          <button
              type="button"
              onClick={handleApplyFilters}
              className={`flex items-center gap-1.5 px-3 py-1 rounded font-semibold text-xs cursor-pointer transition-all ${
                hasPendingChanges
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold shadow-sm shadow-emerald-500/30 ring-1 ring-emerald-300'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              Apply Filter
              {hasPendingChanges && <span className="w-1.5 h-1.5 rounded-full bg-slate-950 animate-pulse" />}
            </button>

            <button
              type="button"
              onClick={handleResetFilters}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-medium cursor-pointer transition-colors border border-slate-700"
            >
              Reset
            </button>
          </div>

          {dateError && (
            <span className="text-rose-400 text-[11px] font-medium w-full">{dateError}</span>
          )}

          <span className="text-slate-500 text-[11px] ml-auto">
            Telemetry as-of: {data.asOf ? `${formatIstDateTime(data.asOf)} IST` : 'Current'}
          </span>
        </div>
      </GlassPanel>

      {/* View Navigation Tabs */}
      <div className="flex items-center gap-6 border-b border-slate-800 text-sm font-medium">
        <button
          type="button"
          onClick={() => setActiveTab('overview')}
          className={`pb-3 px-1 transition-colors cursor-pointer border-b-2 ${
            activeTab === 'overview'
              ? 'border-emerald-400 text-white font-semibold'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          Overview
        </button>

        {hasQuizReviewScope && (
          <button
            type="button"
            onClick={() => setActiveTab('questions')}
            className={`pb-3 px-1 transition-colors cursor-pointer border-b-2 flex items-center gap-1.5 ${
              activeTab === 'questions'
                ? 'border-emerald-400 text-white font-semibold'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>Question review</span>
            <span className="text-xs px-1.5 py-0.2 rounded-full bg-slate-800 text-slate-300">
              {reviewItemsWithMisses.length}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {setStudentReportPreview(null);setCohortReportResult(null);setActiveTab('report')}}
          className={`pb-3 px-1 transition-colors cursor-pointer border-b-2 flex items-center gap-1.5 ${
            activeTab === 'report'
              ? 'border-emerald-400 text-white font-semibold'
              : 'border-transparent text-slate-400 hover:text-slate-200'
          }`}
        >
          <FileText className="w-3.5 h-3.5 text-slate-400" />
          <span>Report preview</span>
        </button>
      </div>

      {/* VIEW: QUESTION REVIEW TAB */}
      {activeTab === 'questions' && hasQuizReviewScope && (
        <QuestionReviewList items={reviewItemsWithMisses} />
      )}

      {/* VIEW: REPORT PREVIEW TAB */}
      {activeTab === 'report' && (
        <ReportPreviewPanel
          reviewedHtml={(studentReportPreview ?? reportPreview).html}
          data={data}
          onGenerateReport={handleGenerateCohortReport}
          isGenerating={isGeneratingCohort}
          reportResult={cohortReportResult}
        />
      )}

      {/* VIEW: OVERVIEW TAB */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Lead Observation & Scale Strip (R09, course-review.html) */}
          <div className="space-y-3">
            <div className="p-4 rounded-lg bg-slate-900/60 border border-slate-800/80">
              <h2 className="text-lg font-bold text-white">
                Practice overview
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                {data.totalRoster - data.claimedCount} have not linked an account. Another{' '}
                {data.claimedCount - data.activeStudentCount} have joined but have not practised for these filters.
              </p>
              <details className="text-xs text-slate-400 mt-2"><summary className="cursor-pointer">Data details</summary><p className="mt-2">
                Participation follows the selected dates, section, release and format across all response bases.
                Roster linkage and timer configuration show current context; they are not reconstructed historical states.
              </p>
              {isBoardOnlyScope ? (
                <p className="text-xs text-slate-400 mt-2">
                  Board starts use their opening time; endings use their terminal time. Open boards are starts in this period that remain open as-of.
                  {' '}{data.excludedEventCount ?? 0} event records cannot be linked to the current roster;
                  {' '}{data.unknownReleaseEventCount ?? 0} have unknown release attribution.
                </p>
              ) : (
                <p className="text-xs text-slate-400 mt-2">
                  Accuracy excludes {data.scopedUnscoredAnswers ?? 0} unscored responses.
                  {' '}{data.missingItemResponseCount ?? 0} answers have unavailable content provenance;
                  {' '}{data.unsubmittedMatchPairCount ?? 0} unsubmitted Match pair records are excluded.
                  {' '}{data.excludedEventCount ?? 0} event records cannot be linked to the current roster;
                  {' '}{data.unknownReleaseEventCount ?? 0} have unknown release attribution.
                </p>
              )}
              </details>
            </div>

            {/* Compact Scale Counts Strip */}
            <div className={`grid grid-cols-1 sm:grid-cols-2 ${isBoardOnlyScope ? 'xl:grid-cols-5' : 'sm:grid-cols-3'} gap-3`}>
              <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                <span className="text-xs text-slate-400 block">Students who practised</span>
                <span className="text-2xl font-bold text-white tabular-nums">
                  {data.activeStudentCount} / {data.totalRoster}
                </span>
                <span className="text-xs text-slate-500 block mt-0.5">
                  {data.participationPct}% of the roster
                </span>
              </div>

              {isBoardOnlyScope ? (
                <>
                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">Boards started</span>
                    <span className="text-2xl font-bold text-white tabular-nums">{boardSummary.started}</span>
                    <span className="text-xs text-slate-500 block mt-0.5">Opened in the selected period</span>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">Boards ended</span>
                    <span className="text-2xl font-bold text-white tabular-nums">{boardSummary.ended}</span>
                    <span className="text-xs text-slate-500 block mt-0.5">Solved, unsolved or expired in this period</span>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">Boards solved</span>
                    <span className="text-2xl font-bold text-emerald-400 tabular-nums">{boardSummary.solved}</span>
                    <span className="text-xs text-slate-500 block mt-0.5">Successful board endings</span>
                  </div>
                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">Open boards</span>
                    <span className="text-2xl font-bold text-white tabular-nums">{boardSummary.open}</span>
                    <span className="text-xs text-slate-500 block mt-0.5">Started in this period and still open</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">
                      {data.scope?.gameType && data.scope.gameType !== 'all'
                        ? `${data.scope.gameType} answers checked`
                        : 'Quiz answers checked'}
                    </span>
                    <span className="text-2xl font-bold text-white tabular-nums">
                      {data.totalQuestionsAnswered}
                    </span>
                    <span className="text-xs text-slate-500 block mt-0.5">
                      {data.scope?.attemptBasis === 'repeat'
                        ? 'Repeat answers'
                        : data.scope?.attemptBasis === 'all'
                          ? 'All answers'
                          : 'First answers'}
                      {' · '}
                      {data.overallAccuracyPct !== null ? `${data.overallAccuracyPct}% correct` : 'No checked answers'}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-lg bg-slate-900/80 border border-slate-800">
                    <span className="text-xs text-slate-400 block">Students with checked answers</span>
                    <span className="text-2xl font-bold text-white tabular-nums">
                      {data.accuracyDistribution?.sampleSize ?? data.students.filter(student=>(student.scopedQuestionsAttempted ?? 0)>0).length}
                    </span>
                    <span className="text-xs text-slate-500 block mt-0.5">
                      Students contributing to answer accuracy
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Primary Visual Grid: Participation Composition + Histogram (R10, R11, R12) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <GlassPanel className="p-5">
              <ParticipationCompositionBars
                totalRoster={data.totalRoster}
                claimedCount={data.claimedCount}
                activeStudentCount={data.activeStudentCount}
                selectedFilter={participationDrillDown}
                onSelectFilter={(f) => {
                  setParticipationDrillDown(f)
                  setCurrentPage(1)
                }}
              />
            </GlassPanel>

            {isBoardOnlyScope ? (
              <GlassPanel className="p-5">
                <div className="space-y-3">
                  <div>
                    <h2 className="text-base font-semibold text-white">Board outcomes</h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Endings are counted separately from starts; an open board has no terminal outcome as-of.
                    </p>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
                      <span className="block text-slate-400">Solved</span>
                      <span className="text-lg font-bold text-emerald-400 tabular-nums">{boardSummary.solved}</span>
                    </div>
                    <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
                      <span className="block text-slate-400">Other endings</span>
                      <span className="text-lg font-bold text-white tabular-nums">{boardSummary.ended - boardSummary.solved}</span>
                    </div>
                    <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
                      <span className="block text-slate-400">Still open</span>
                      <span className="text-lg font-bold text-white tabular-nums">{boardSummary.open}</span>
                    </div>
                    <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3">
                      <span className="block text-slate-400">Participating students</span>
                      <span className="text-lg font-bold text-white tabular-nums">{data.activeStudentCount} / {data.totalRoster}</span>
                    </div>
                  </div>
                </div>
              </GlassPanel>
            ) : (
              <GlassPanel className="p-5">
                <div className="space-y-3">
                  <div className="flex items-baseline justify-between">
                    <div>
                      <h2 className="text-base font-semibold text-white">Student results</h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Correct answers per student · {data.accuracyDistribution?.sampleSize ?? 0} students answered
                      </p>
                    </div>
                  </div>

                  <AccuracyHistogramChart
                    excludedCount={data.noLearningEvidenceCount}
                    distribution={data.accuracyDistribution}
                    students={data.students}
                    onSelectStudent={setSelectedStudent}
                    selectedBin={histogramBinDrillDown}
                    onSelectBin={(binIndex) => {
                      setHistogramBinDrillDown(binIndex)
                      setCurrentPage(1)
                    }}
                  />
                </div>
              </GlassPanel>
            )}
          </div>

          {/* Questions to Review Preview Card */}
          {hasQuizReviewScope && reviewItemsWithMisses.length > 0 && (
            <div className="p-4 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-between gap-4 flex-wrap">
              <div className="space-y-1">
                <span className="text-xs font-semibold text-amber-400 uppercase tracking-wider">
                  Question Review Highlight
                </span>
                <p className="text-sm font-medium text-white line-clamp-1">
                  #{1} {reviewItemsWithMisses[0].sourceTitle}: {reviewItemsWithMisses[0].stem}
                </p>
                <p className="text-xs text-slate-400">
                  {reviewItemsWithMisses[0].firstAttemptAccuracyPct}% accuracy across {reviewItemsWithMisses[0].firstAttemptCount} responses.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('questions')}
                className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white transition-colors cursor-pointer"
              >
                Inspect question and choices →
              </button>
            </div>
          )}

          <details className="rounded-lg border border-slate-800 p-4"><summary className="cursor-pointer text-sm font-semibold text-slate-300">More activity details</summary><div className="mt-4 space-y-6">
          {/* What happened across games? (R15) */}
          <GameBreakdownPanel gameOutcomes={data.gameOutcomes} />

          {/* Section Summary (R18) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-6">
              <GlassPanel className="p-5 h-full">
                <h3 className="text-sm font-semibold text-white mb-1">Sections</h3>
                <SectionComparisonBarChart
                  sections={data.sections}
                  comparison={data.sectionComparison}
                />
              </GlassPanel>
            </div>

            <div className="lg:col-span-6">
              <GlassPanel className="p-5 h-full">
                <ParticipationTrendChart
                  trend={data.dailyActivityTrend}
                  from={data.scope?.from}
                  to={data.scope?.to}
                />
              </GlassPanel>
            </div>
          </div>

          </div></details>
          {/* Student Activity Table (R16, R17) */}
          <GlassPanel className="p-6 space-y-4">
            <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div>
                <h3 className="text-lg font-bold text-white">Student activity</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Rostered student account and gameplay records ({sortedStudents.length} of {data.students.length} matching)
                </p>
              </div>

              {/* Active Drill-Down Filter Badge */}
              {isDrillDownActive && (
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-950/80 border border-emerald-800 text-xs text-emerald-300">
                  <span>
                    Filtered by:{' '}
                    {participationDrillDown !== 'all' ? `Participation (${participationDrillDown})` : ''}
                    {participationDrillDown !== 'all' && histogramBinDrillDown !== null ? ' · ' : ''}
                    {histogramBinDrillDown !== null
                      ? `Accuracy Tier ${data.accuracyDistribution?.bins[histogramBinDrillDown]?.tier ?? ['0–20%', '>20–40%', '>40–60%', '>60–80%', '>80–100%'][histogramBinDrillDown] ?? `#${histogramBinDrillDown + 1}`}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    onClick={handleClearDrillDown}
                    className="flex items-center gap-1 hover:bg-emerald-900/80 px-1.5 py-0.5 rounded text-[11px] font-medium text-emerald-200 cursor-pointer"
                    title="Clear drill-down"
                    aria-label="Clear drill-down filter"
                  >
                    <span>Clear drill-down</span>
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}
            </div>

            {/* Table Search & Controls */}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder="Search by roll number or name..."
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value)
                    setCurrentPage(1)
                  }}
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-9 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value))
                  setCurrentPage(1)
                }}
                className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-slate-300"
              >
                <option value={25}>25 per page</option>
                <option value={50}>50 per page</option>
                <option value={100}>100 per page</option>
              </select>
            </div>

            {/* Table */}
            <div className="overflow-x-auto rounded-lg border border-slate-800">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-900/90 text-slate-400 font-semibold uppercase text-[10px] tracking-wider border-b border-slate-800">
                  <tr>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('rollNumber')}>Roll Number</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('name')}>Name</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('section')}>Section</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('claimed')}>Account</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('questionsAttempted')}>Evaluated</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('accuracyPct')}>Accuracy</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('firstAttemptAccuracyPct')}>1st Attempt</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('netPoints')}>Game Points</button></th>
                    <th scope="col" className="py-3 px-3 cursor-pointer hover:text-white"
                      ><button type="button" onClick={() => handleSort('lastActiveAt')}>Last Active (IST)</button></th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60 bg-slate-950/40">
                  {paginatedStudents.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-slate-500">
                        No students match the selected filter criteria.
                      </td>
                    </tr>
                  ) : (
                    paginatedStudents.map((student) => (
                      <tr
                        key={student.rollNumber}
                        className="hover:bg-slate-900/50 transition-colors cursor-pointer"
                        onClick={() => setSelectedStudent(student)}
                      >
                        <td className="py-2.5 px-3 font-mono font-medium text-slate-200">
                          {student.rollNumber}
                        </td>
                        <td className="py-2.5 px-3 text-slate-200">{student.name}</td>
                        <td className="py-2.5 px-3 text-slate-400">{student.section}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              student.claimed
                                ? 'bg-emerald-950/80 text-emerald-300 border border-emerald-800/60'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {student.claimed ? 'Claimed' : 'Unclaimed'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-300">
                          {student.scopedQuestionsAttempted ?? 0}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums font-semibold text-slate-200">
                          {student.accuracyPct !== null && student.accuracyPct !== undefined ? `${student.accuracyPct}%` : '—'}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-400">
                          {student.firstAttemptAccuracyPct !== null && student.firstAttemptAccuracyPct !== undefined ? `${student.firstAttemptAccuracyPct}%` : '—'}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-300">
                          {student.netPoints}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-400 whitespace-nowrap">
                          {student.lastActiveAt
                            ? new Date(student.lastActiveAt).toLocaleString('en-IN', {
                                timeZone: 'Asia/Kolkata',
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : 'Never'}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setSelectedStudent(student)
                            }}
                            className="text-xs text-emerald-400 hover:text-emerald-300 underline font-medium cursor-pointer"
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
                <span>
                  Showing {(currentPage - 1) * pageSize + 1} to{' '}
                  {Math.min(currentPage * pageSize, sortedStudents.length)} of {sortedStudents.length}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={currentPage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="p-1.5 rounded bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="font-semibold text-slate-200">
                    {currentPage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={currentPage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="p-1.5 rounded bg-slate-900 border border-slate-800 hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </GlassPanel>
        </div>
      )}

      {/* Individual Student Slide-Over Drawer */}
      {selectedStudent && (
        <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex justify-end" role="presentation">
          <div ref={studentDialog} role="dialog" aria-modal="true" aria-labelledby="student-profile-title" tabIndex={-1} className="w-full max-w-md bg-slate-900 border-l border-slate-800 p-6 space-y-6 overflow-y-auto h-full">
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <span className="text-xs uppercase tracking-wider font-semibold text-emerald-400">
                  Student Activity Profile
                </span>
                <h3 id="student-profile-title" className="text-xl font-bold text-white mt-1">{selectedStudent.name}</h3>
                <p className="text-xs text-slate-400 font-mono mt-0.5">
                  Roll: {selectedStudent.rollNumber} · {selectedStudent.section}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStudent(null)}
                aria-label="Close student profile"
                className="p-1.5 rounded-lg bg-slate-800 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded bg-slate-950/60 border border-slate-800/80">
                <span className="text-slate-400 block">Gameplay answer events (all bases)</span>
                <strong className="text-base font-bold text-white tabular-nums">
                  {selectedStudent.questionsAttempted}
                </strong>
              </div>
              <div className="p-3 rounded bg-slate-950/60 border border-slate-800/80">
                <span className="text-slate-400 block">Unique Items</span>
                <strong className="text-base font-bold text-white tabular-nums">
                  {selectedStudent.uniqueQuestionsSeen}
                </strong>
              </div>
              <div className="p-3 rounded bg-slate-950/60 border border-slate-800/80">
                <span className="text-slate-400 block">Accuracy Rate</span>
                <strong className="text-base font-bold text-white tabular-nums">
                  {selectedStudent.accuracyPct !== null ? `${selectedStudent.accuracyPct}%` : 'No eligible responses'}
                </strong>
              </div>
              <div className="p-3 rounded bg-slate-950/60 border border-slate-800/80">
                <span className="text-slate-400 block">1st Attempt Accuracy</span>
                <strong className="text-base font-bold text-white tabular-nums">
                  {selectedStudent.firstAttemptAccuracyPct !== null ? `${selectedStudent.firstAttemptAccuracyPct}%` : 'No eligible first responses'}
                </strong>
              </div>
            </div>

            <div className="p-4 rounded-lg bg-slate-950/40 border border-slate-800/80 space-y-2 text-xs">
              <span className="text-slate-400 block font-semibold">Observation Facts</span>
              <p className="text-slate-300">
                Account Status: {selectedStudent.claimed ? 'Claimed' : 'Unclaimed'}
              </p>
              <p className="text-slate-300">
                Current timer configuration: {selectedStudent.timerArm}
              </p>
              <p className="text-slate-300">
                Last Gameplay:{' '}
                {selectedStudent.lastActiveAt
                  ? new Date(selectedStudent.lastActiveAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
                  : 'No gameplay recorded'}
              </p>
            </div>

            <div className="pt-2">
              <button
                type="button"
                disabled={activeStudentReportLoading === selectedStudent.rollNumber}
                onClick={() => handleGenerateStudentReport(selectedStudent.rollNumber)}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors disabled:opacity-50 cursor-pointer"
              >
                {activeStudentReportLoading === selectedStudent.rollNumber ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Generating Student Report Card...</span>
                  </>
                ) : (
                  <>
                    <FileText className="w-3.5 h-3.5" />
                    <span>Preview student evidence report</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
