'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  BookOpen,
  UploadCloud,
  Sparkles,
  CheckCircle2,
  Users,
  UserCheck,
  Timer,
  LayoutDashboard,
  Gamepad2,
  Trophy,
  Database,
  ExternalLink,
  ChevronRight,
  ShieldCheck,
  Layers,
  ArrowRight,
  Send,
  Zap,
} from 'lucide-react';

type JourneyFilter = 'all' | 'instructor' | 'student';

interface JourneyStep {
  id: string;
  stepNumber: number;
  track: 'instructor' | 'student';
  title: string;
  subtitle: string;
  icon: React.ElementType;
  route?: string;
  routeLabel?: string;
  badge?: string;
  badgeColor?: string;
  points: string[];
  costPill?: string;
}

const INSTRUCTOR_STEPS: JourneyStep[] = [
  {
    id: 'inst_auth',
    stepNumber: 1,
    track: 'instructor',
    title: 'Instructor Authentication',
    subtitle: 'Invite-gated professor access',
    icon: BookOpen,
    route: '/login',
    routeLabel: 'Open Login',
    badge: 'Security Gate',
    badgeColor: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
    points: [
      'Dedicated instructor credentials protected by professor invite verification',
      'Stateless 24-hour signed session cookie with zero server-side storage overhead',
      'Deny-by-default route proxy guarantees student access cannot reach instructor views',
    ],
  },
  {
    id: 'inst_upload',
    stepNumber: 2,
    track: 'instructor',
    title: 'Lecture Slide Upload',
    subtitle: 'Direct PDF registration into cloud storage',
    icon: UploadCloud,
    route: '/instructor',
    routeLabel: 'Open Courses',
    badge: 'Cloud Ingestion',
    badgeColor: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
    points: [
      'Instructors upload standard classroom slide decks (PPTX exported to PDF)',
      'Files securely stored in object storage with slide count and hash tracking',
      'Provenance tracking stamps the exact deck and slide page onto every future question',
    ],
  },
  {
    id: 'ai_mint',
    stepNumber: 3,
    track: 'instructor',
    title: 'AI Multi-Game Generation',
    subtitle: 'Google Gemini API pipeline',
    icon: Sparkles,
    badge: 'Calibrated Economics',
    badgeColor: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    costPill: '₹10–12 / deck (₹100–120 for 10-deck course across 267 slides)',
    points: [
      'Powered by Google Gemini API (configured via GEMINI_MODEL; defaults to gemini-flash-latest) via native document vision',
      'Executes 3-page windowed passes (~89 iterations across 267 course slides)',
      '3-stage quality cycle: Concept Discovery → Question Authoring → Blind Cold-Reader Verification',
      'Extracts MCQs with Blooms Taxonomy tags, vocabulary definitions, Connections clusters, and Crosswords',
    ],
  },
  {
    id: 'inst_review',
    stepNumber: 4,
    track: 'instructor',
    title: 'Human Review & Approval Gate',
    subtitle: 'Zero AI hallucinations reach students',
    icon: CheckCircle2,
    route: '/instructor',
    routeLabel: 'Open Review Table',
    badge: 'Research Quality Gate',
    badgeColor: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    points: [
      'Instructors review candidate questions alongside original slide numbers and rationales',
      'One-click approval or rejection: only approved items can ever be served to a student',
      'Instructors can edit wording, alter distractors, or calibrate difficulty on the fly',
    ],
  },
  {
    id: 'roster_setup',
    stepNumber: 5,
    track: 'instructor',
    title: 'Course Roster & Section Setup',
    subtitle: 'Authorized university roll numbers',
    icon: Users,
    route: '/instructor',
    routeLabel: 'Open Course Roster',
    badge: 'Authorization Gate',
    badgeColor: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
    points: [
      'Batch paste university roll numbers with Section A and Section B assignments',
      'Prevents phantom registrations and closes the plus-addressing multi-account vulnerability',
      'Section tags enable balanced stratified randomization of experimental study arms',
    ],
  },
  {
    id: 'release_publish',
    stepNumber: 6,
    track: 'instructor',
    title: 'Publish Release Freeze',
    subtitle: 'Atomic activation of course content',
    icon: Send,
    badge: 'Cohort Freeze',
    badgeColor: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-300',
    points: [
      'Atomic database pointer swap switches active release with zero downtime',
      'Published content is permanently frozen and immutable across the cohort semester',
      'Additive-only database structure preserves relational integrity for all research events',
    ],
  },
];

const STUDENT_STEPS: JourneyStep[] = [
  {
    id: 'student_signup',
    stepNumber: 7,
    track: 'student',
    title: 'Student Signup & Roll Claim',
    subtitle: 'One-shot atomic enrollment',
    icon: UserCheck,
    route: '/signup',
    routeLabel: 'Open Signup',
    badge: 'Atomic Binding',
    badgeColor: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    points: [
      'Students sign up with roll number, join code, email, DOB, and gender',
      'Single atomic transaction claims the authorized roster row and binds enrollment',
      'Duplicate signups on the same roll number are strictly rejected',
    ],
  },
  {
    id: 'randomization',
    stepNumber: 8,
    track: 'student',
    title: '2-Arm Balanced Randomization',
    subtitle: 'Fixed experimental condition assignment',
    icon: Timer,
    badge: 'Research Design',
    badgeColor: 'border-sky-500/40 bg-sky-500/10 text-sky-300',
    points: [
      'Students are assigned to time-tight (20s countdown) or time-off (untimed practice)',
      'Balanced within roster section (~55 students per arm per section) to eliminate section bias',
      'Assignment is locked for the term: students cannot toggle or alter their timer condition',
    ],
  },
  {
    id: 'dashboard',
    stepNumber: 9,
    track: 'student',
    title: 'Unified 5-Game Dashboard',
    subtitle: 'Clean learning spine with live stats',
    icon: LayoutDashboard,
    route: '/dashboard',
    routeLabel: 'Open Dashboard',
    badge: 'Learning Spine',
    badgeColor: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    points: [
      'Presents 5 active learning tiles: The Quiz, Match, Word, Connections, Crossword',
      'Shows gross points, net points (reflecting negative marking), and accuracy percentage',
      'Server-side rendering ensures sub-second initial load with zero client layout shift',
    ],
  },
  {
    id: 'practice_config',
    stepNumber: 10,
    track: 'student',
    title: 'Practice Mode Selection',
    subtitle: 'Full Practice vs Quick Review',
    icon: Gamepad2,
    route: '/game-setup',
    routeLabel: 'Open Quiz Setup',
    badge: 'Student Autonomy',
    badgeColor: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    points: [
      'Students choose round depth: Full Practice (20 items) or Quick Practice (10 items)',
      'Match the Following clearly shows its fixed 3-board / 18-pair practice structure',
      'Clear, friendly student language replaces internal engineering labels',
    ],
  },
  {
    id: 'gameplay',
    stepNumber: 11,
    track: 'student',
    title: 'Interactive 5-Game Play Loop',
    subtitle: 'Fast, secure gameplay with recovery',
    icon: Layers,
    route: '/quiz',
    routeLabel: 'Open Quiz Game',
    badge: 'Core Gameplay',
    badgeColor: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    points: [
      'Sub-second serving: answer choices shuffle deterministically to prevent position bias',
      'Zero answer keys in the client bundle: all answers verified securely off the database',
      'Automatic pagehide tracking records completed and abandoned boards on tab close',
    ],
  },
  {
    id: 'scoring_standings',
    stepNumber: 12,
    track: 'student',
    title: 'Anti-Farming Standings Cadence',
    subtitle: 'Even-hour updates with quiet overnight',
    icon: Trophy,
    route: '/dashboard',
    routeLabel: 'View Standings',
    badge: 'Fair Competition',
    badgeColor: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    points: [
      'Anti-farming rule: leaderboard credits only the first unique solve of each question/board',
      'Leaderboards refresh every 2 hours on even hours (08:00 to 22:00 IST)',
      'Quiet overnight window (22:00 to 08:00 IST) discourages late-night compulsive gaming',
    ],
  },
  {
    id: 'research_log',
    stepNumber: 13,
    track: 'student',
    title: 'Granular Event Telemetry',
    subtitle: 'The primary empirical research deliverable',
    icon: Database,
    badge: 'Paper Deliverable',
    badgeColor: 'border-fuchsia-500/40 bg-fuchsia-500/10 text-fuchsia-300',
    points: [
      'Every answer emits an immutable event: response latency (ms), choice, correctness, points',
      'Data flows into structured tables ready for hierarchical regression and learning curves',
      'Full compliance: student privacy protected, zero student data sent to external AI APIs',
    ],
  },
];

export default function FlowPage() {
  const [filter, setFilter] = useState<JourneyFilter>('all');

  const showInstructor = filter === 'all' || filter === 'instructor';
  const showStudent = filter === 'all' || filter === 'student';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-indigo-500 selection:text-white">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 bg-slate-900/90 backdrop-blur-md border-b border-slate-800 px-6 py-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-xl bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
            <Zap className="w-5 h-5 text-indigo-400" />
          </div>
          <div>
            <h1 className="text-lg md:text-xl font-black text-white tracking-tight flex items-center gap-2">
              Gamification Platform · User Journeys
              <span className="text-[11px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-full font-mono">
                Pilot Walkthrough
              </span>
            </h1>
            <p className="text-xs text-slate-400">
              Clear end-to-end paths for instructors and students (Prepared for Prof. Singh)
            </p>
          </div>
        </div>

        {/* Quick Nav Buttons */}
        <div className="flex items-center gap-2.5">
          <Link
            href="/dashboard"
            className="px-3.5 py-1.5 bg-slate-800/80 hover:bg-slate-700 text-slate-200 border border-slate-700/80 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5"
          >
            <LayoutDashboard className="w-3.5 h-3.5" /> Dashboard
          </Link>
          <Link
            href="/instructor"
            className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shadow-sm shadow-indigo-600/30"
          >
            <BookOpen className="w-3.5 h-3.5" /> Instructor Portal
          </Link>
        </div>
      </header>

      {/* Subheader: Highlight Track & Metrics Bar */}
      <section className="bg-slate-900/40 border-b border-slate-800/80 px-6 py-3 flex flex-wrap items-center justify-between gap-4">
        {/* Track Filter Buttons */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-400 mr-1">Highlight Track:</span>
          <button
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              filter === 'all'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                : 'bg-slate-800/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            All Journeys
          </button>
          <button
            onClick={() => setFilter('instructor')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              filter === 'instructor'
                ? 'bg-indigo-600 text-white shadow-md shadow-indigo-600/20'
                : 'bg-slate-800/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            Instructor Journey
          </button>
          <button
            onClick={() => setFilter('student')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              filter === 'student'
                ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/20'
                : 'bg-slate-800/60 text-slate-400 hover:text-slate-200'
            }`}
          >
            Student Journey
          </button>
        </div>

        {/* Executive Metrics Pills */}
        <div className="hidden lg:flex items-center gap-3 text-xs">
          <div className="px-3 py-1 rounded-lg bg-slate-800/70 border border-slate-700/60">
            <span className="text-slate-400">AI Cost:</span>{' '}
            <strong className="text-emerald-400 font-semibold">~₹10–12 / deck</strong>
          </div>
          <div className="px-3 py-1 rounded-lg bg-slate-800/70 border border-slate-700/60">
            <span className="text-slate-400">Randomization:</span>{' '}
            <strong className="text-sky-400 font-semibold">2-arm balanced</strong>
          </div>
          <div className="px-3 py-1 rounded-lg bg-slate-800/70 border border-slate-700/60">
            <span className="text-slate-400">Review Gate:</span>{' '}
            <strong className="text-amber-400 font-semibold">100% human approved</strong>
          </div>
          <div className="px-3 py-1 rounded-lg bg-slate-800/70 border border-slate-700/60">
            <span className="text-slate-400">Active Modes:</span>{' '}
            <strong className="text-purple-400 font-semibold">5 built games</strong>
          </div>
        </div>
      </section>

      {/* Main Dual-Track Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 md:p-8 space-y-10">
        {/* Track 1: Instructor Journey */}
        {showInstructor && (
          <section className="space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-indigo-500/20">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-lg bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white tracking-tight">Instructor & Course Pipeline Journey</h2>
                  <p className="text-xs text-slate-400">From raw lecture slide PDFs to verified, published student releases</p>
                </div>
              </div>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/30">
                6 Steps
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {INSTRUCTOR_STEPS.map((step) => {
                const IconComponent = step.icon;
                return (
                  <div
                    key={step.id}
                    className="flex flex-col justify-between p-5 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-indigo-500/40 transition-all duration-200 shadow-sm"
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
                            <IconComponent className="w-4 h-4" />
                          </div>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                            Step {step.stepNumber}
                          </span>
                        </div>
                        {step.badge && (
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${step.badgeColor}`}>
                            {step.badge}
                          </span>
                        )}
                      </div>

                      {/* Title & Subtitle */}
                      <h3 className="text-base font-bold text-white mb-0.5">{step.title}</h3>
                      <p className="text-xs text-slate-400 mb-3">{step.subtitle}</p>

                      {/* Cost Pill if present */}
                      {step.costPill && (
                        <div className="mb-3 p-2 rounded-xl bg-emerald-950/30 border border-emerald-500/30 text-[11px] text-emerald-300 flex items-center gap-1.5 font-medium">
                          <span>💰</span>
                          <span>{step.costPill}</span>
                        </div>
                      )}

                      {/* Bullet Points */}
                      <ul className="space-y-1.5 text-xs text-slate-300 mb-4">
                        {step.points.map((pt, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span className="text-indigo-400 font-bold mt-0.5">•</span>
                            <span className="leading-relaxed">{pt}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* Direct Action Link */}
                    {step.route && (
                      <Link
                        href={step.route}
                        className="mt-2 w-full py-2 px-3 bg-slate-800/80 hover:bg-indigo-600/20 hover:border-indigo-500/40 border border-slate-700/60 rounded-xl text-xs font-semibold text-indigo-300 flex items-center justify-between transition-colors group"
                      >
                        <span className="flex items-center gap-1.5">
                          <ExternalLink className="w-3.5 h-3.5 text-indigo-400" />
                          {step.routeLabel || step.route}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Cross-Track Connection Indicator (When All is active) */}
        {filter === 'all' && (
          <div className="my-6 p-4 rounded-2xl bg-gradient-to-r from-indigo-950/40 via-slate-900/60 to-emerald-950/40 border border-slate-800 flex items-center justify-center text-center">
            <div className="flex items-center gap-3 text-xs md:text-sm text-slate-300 font-medium">
              <span className="text-indigo-300 font-bold">Instructor publishes release & registers roster</span>
              <ArrowRight className="w-4 h-4 text-slate-400 animate-pulse hidden sm:block" />
              <span className="text-emerald-300 font-bold">Students claim authorized roll numbers & play live games</span>
            </div>
          </div>
        )}

        {/* Track 2: Student Experience Journey */}
        {showStudent && (
          <section className="space-y-4">
            <div className="flex items-center justify-between pb-2 border-b border-emerald-500/20">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
                  <Gamepad2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-white tracking-tight">Student Experience & Research Loop</h2>
                  <p className="text-xs text-slate-400">From authorized roll claim and 2-arm assignment to gameplay and standings</p>
                </div>
              </div>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">
                7 Steps
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {STUDENT_STEPS.map((step) => {
                const IconComponent = step.icon;
                return (
                  <div
                    key={step.id}
                    className="flex flex-col justify-between p-5 rounded-2xl bg-slate-900/60 border border-slate-800 hover:border-emerald-500/40 transition-all duration-200 shadow-sm"
                  >
                    <div>
                      {/* Card Header */}
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2">
                          <div className="p-2 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400">
                            <IconComponent className="w-4 h-4" />
                          </div>
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                            Step {step.stepNumber}
                          </span>
                        </div>
                        {step.badge && (
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${step.badgeColor}`}>
                            {step.badge}
                          </span>
                        )}
                      </div>

                      {/* Title & Subtitle */}
                      <h3 className="text-base font-bold text-white mb-0.5">{step.title}</h3>
                      <p className="text-xs text-slate-400 mb-3">{step.subtitle}</p>

                      {/* Bullet Points */}
                      <ul className="space-y-1.5 text-xs text-slate-300 mb-4">
                        {step.points.map((pt, idx) => (
                          <li key={idx} className="flex items-start gap-1.5">
                            <span className="text-emerald-400 font-bold mt-0.5">•</span>
                            <span className="leading-relaxed">{pt}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* Direct Action Link */}
                    {step.route && (
                      <Link
                        href={step.route}
                        className="mt-2 w-full py-2 px-3 bg-slate-800/80 hover:bg-emerald-600/20 hover:border-emerald-500/40 border border-slate-700/60 rounded-xl text-xs font-semibold text-emerald-300 flex items-center justify-between transition-colors group"
                      >
                        <span className="flex items-center gap-1.5">
                          <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                          {step.routeLabel || step.route}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="mt-auto border-t border-slate-800/80 px-6 py-4 bg-slate-900/60 text-center text-xs text-slate-500 flex flex-col sm:flex-row items-center justify-between gap-2">
        <span>Business Gamification Adaptive Platform · Design Science Research (DSR) Artifact</span>
        <div className="flex items-center gap-4 text-slate-400">
          <Link href="/system-flow" className="hover:text-slate-200 underline underline-offset-4">
            Technical Architecture (/system-flow)
          </Link>
          <Link href="/about" className="hover:text-slate-200 underline underline-offset-4">
            Research Protocol (/about)
          </Link>
        </div>
      </footer>
    </div>
  );
}
