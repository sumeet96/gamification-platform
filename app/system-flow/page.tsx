'use client';

import React, { useState, useMemo } from 'react';
import {
  ReactFlow,
  MiniMap,
  Controls,
  Background,
  useNodesState,
  useEdgesState,
  Node,
  Edge,
  MarkerType,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import Link from 'next/link';
import {
  BookOpen,
  UploadCloud,
  Cpu,
  CheckCircle2,
  Send,
  Users,
  UserCheck,
  Timer,
  LayoutDashboard,
  Gamepad2,
  Trophy,
  Database,
  ExternalLink,
  X,
  ChevronRight,
  Sparkles,
  ShieldCheck,
  Layers,
  FileText,
  Activity,
  DollarSign,
  ArrowRight,
  Flame,
} from 'lucide-react';

interface StepDetail {
  id: string;
  stepNumber: number;
  title: string;
  subtitle: string;
  category: 'instructor' | 'pipeline' | 'student' | 'research';
  route?: string;
  routeLabel?: string;
  executiveSummary: string;
  technicalDetails: string[];
  costEconomics?: string;
  researchSafeguards: string[];
}

const STEP_DETAILS: Record<string, StepDetail> = {
  inst_auth: {
    id: 'inst_auth',
    stepNumber: 1,
    title: 'Instructor Authentication & Security',
    subtitle: 'Invite-gated professor access with secure stateless JWT',
    category: 'instructor',
    route: '/login',
    routeLabel: 'Open Login Page',
    executiveSummary:
      'Professors access the management platform via dedicated instructor credentials protected by PROFESSOR_INVITE_SECRET. Once authenticated, a signed HTTP-only session cookie is issued, granting full authority to create courses, manage materials, and publish content releases.',
    technicalDetails: [
      'Gated route: /login and /signup with role="instructor" check',
      'Stateless signed cookie sessions with 24-hour TTL (no server-side session table needed)',
      'Invite secret verification prevents unauthorized student escalation to instructor role',
      'Deny-by-default routing proxy in proxy.ts restricts all /instructor routes to verified instructors',
    ],
    researchSafeguards: [
      'Separation of concerns: instructors manage pedagogy and course configuration but cannot alter student event logs',
      'Immutable audit trail for who uploaded and approved each course release',
    ],
  },
  inst_upload: {
    id: 'inst_upload',
    stepNumber: 2,
    title: 'Course Material Upload (PDF)',
    subtitle: 'Direct lecture deck registration into cloud object storage',
    category: 'instructor',
    route: '/instructor',
    routeLabel: 'Open Instructor Courses',
    executiveSummary:
      'The instructor uploads raw lecture slide PDF decks directly through the web UI. Decks are preserved in lecture storage and indexed in Postgres with metadata tracking deck title, page count, and upload timestamp.',
    technicalDetails: [
      'Endpoint: POST /api/instructor/courses/[id]/sources/upload',
      'Files stored securely in S3/Neon object storage under lectures/[join_code]/[filename]',
      'Postgres sources table tracks upload state, file hash, and slide counts',
      'Supports standard classroom presentation PDFs (e.g. PowerPoint / Keynote exported to PDF)',
    ],
    costEconomics: 'S3/Neon object storage costs are negligible (<$0.001 per deck per month).',
    researchSafeguards: [
      'Provenance tracking: every generated question records the exact source deck and slide page number it came from',
      'No student-derived data ever enters object storage',
    ],
  },
  ai_compute: {
    id: 'ai_compute',
    stepNumber: 3,
    title: 'Neon Serverless AI Pipeline',
    subtitle: 'Long-running compute deployed next to PostgreSQL',
    category: 'pipeline',
    executiveSummary:
      'When the instructor initiates a release generation, a dedicated Neon Serverless HTTP Compute Function runs in parallel next to the database. This eliminates Vercel serverless timeout limits (10s) and handles PDF text extraction, semantic chunking, and LLM prompt orchestration.',
    technicalDetails: [
      'Function: neon-functions/content-processor.ts deployed on Neon Compute branch main',
      'Trigger: POST /releases/generate authenticated via service bearer secret',
      'Uses pdf-parse to extract slide-by-slide text while maintaining page boundaries',
      'Parallelized LLM prompt pipelines for MCQs, definitions, and board clustering',
    ],
    costEconomics:
      'Runs within free Neon serverless compute tier; zero continuous server cost when idle.',
    researchSafeguards: [
      'Function deployed strictly BEFORE app updates to guarantee schema alignment',
      'Complete isolation between generation runs and active classroom serving',
    ],
  },
  content_gen: {
    id: 'content_gen',
    stepNumber: 4,
    title: 'Multi-Game Content Generation',
    subtitle: 'Extraction of MCQs, Vocabulary, Connections, and Crosswords',
    category: 'pipeline',
    executiveSummary:
      'The pipeline calls the Google Gemini API using rigorously calibrated prompt templates. It extracts 25–30 multiple-choice questions with Bloom cognitive tags, 30 terms with precise definitions, pre-authored Connections boards (4 semantic clusters of 4 terms), and dense Crossword grids.',
    technicalDetails: [
      'API: Google Gemini API (configurable via GEMINI_MODEL; defaults to gemini-flash-latest)',
      'MCQs: Generates stem, 4 options, 1 correct index, explanation, and Blooms level',
      'Connections: Clusters 16 terms into 4 thematic groups with cross-category distractor checks',
      'Crossword: Combinatorial grid layout solver (18x22) placing intersecting terms into Across/Down coordinates',
      'Choose the Right Word / Match: Mints 1-to-1 terms and definitions with dynamic distractors',
    ],
    costEconomics:
      'Windowed multimodal pipeline (89 iterations of 3 pages across 267 slides) costs ~₹10–12 INR (~$0.12–$0.15 USD) per deck. Complete 10-deck course generation costs ~₹100–120 INR (~₹60–70 with caching).',
    researchSafeguards: [
      'Blooms Taxonomy tagging (remember, understand, apply, analyze) ensures cognitive breadth',
      'Data Sovereignty: course PDFs use cheap open models/Gemini; student data is NEVER sent to LLM endpoints',
    ],
  },
  inst_review: {
    id: 'inst_review',
    stepNumber: 5,
    title: 'Human Approval & Review Gate',
    subtitle: 'Zero AI hallucinations served directly to students',
    category: 'instructor',
    route: '/instructor',
    routeLabel: 'Open Review Table',
    executiveSummary:
      'A fundamental design science research rule: AI generates candidates, but ONLY human-reviewed and approved items can be served to students. The instructor reviews questions on a clean dashboard, viewing the slide provenance, distractor options, and explanations, approving or rejecting with one click.',
    technicalDetails: [
      'Candidate items stored in content_items with reviewed_at = null',
      'Review UI filters by game type, slide number, and cognitive difficulty',
      'Approved items get reviewed_at = now() and reviewer instructor ID stamped',
      'Serving APIs strictly filter: where reviewed_at is not null and retired_at is null',
    ],
    researchSafeguards: [
      'Eliminates hallucinated facts from classroom research',
      'Pedagogical verification: instructors can edit wording or reject ambiguous distractors before students see them',
    ],
  },
  release_publish: {
    id: 'release_publish',
    stepNumber: 6,
    title: 'Release Publication & Integrity Freeze',
    subtitle: 'Atomic pointer swap to active published course release',
    category: 'instructor',
    executiveSummary:
      'Once candidate items and boards are reviewed, the instructor clicks "Publish Release". The database atomically updates courses.active_content_release_id. The release manifest becomes permanently immutable, guaranteeing that all students within a study cohort receive identical, consistent content.',
    technicalDetails: [
      'DB Function: publish_content_release(course_id, release_id)',
      'Atomically freezes content_releases status to "published"',
      'Student serving endpoints immediately cut over to the new active release',
      'Zero downtime or cache incoherence during the swap',
    ],
    researchSafeguards: [
      'Additive-only migrations: items are retired, never deleted, preserving FK consistency in research logs',
      'Guarantees cohort comparability across semester timeline',
    ],
  },
  roster_setup: {
    id: 'roster_setup',
    stepNumber: 7,
    title: 'Student Roster Configuration',
    subtitle: 'Authorized roll numbers and section balancing setup',
    category: 'instructor',
    route: '/instructor',
    routeLabel: 'Open Course Roster',
    executiveSummary:
      'The instructor imports the official course roster containing student roll numbers, full names, and sections (Section A, Section B). This pre-populates course_roster and serves as the strict authorization gate for student enrollment.',
    technicalDetails: [
      'Table: course_roster (course_id, roll_number, full_name, section, claimed_by)',
      'Supports batch CSV paste directly from university enrollment registers',
      'Case-insensitive normalized roll number indexing',
      'Section tagging enables balanced stratified randomization of experimental arms',
    ],
    researchSafeguards: [
      'Closes the plus-addressing multi-account vulnerability',
      'A student cannot register without claiming an authorized university roll number',
    ],
  },
  student_signup: {
    id: 'student_signup',
    stepNumber: 8,
    title: 'Student Signup & Roll Claim',
    subtitle: 'One-shot atomic enrollment and roll number binding',
    category: 'student',
    route: '/signup',
    routeLabel: 'Open Signup Page',
    executiveSummary:
      'A student signs up using their university roll number, course join code (e.g. DT-2026), email, password, DOB, and gender. In a single atomic database statement, the system verifies their identity against course_roster, claims the roll number, creates the student account, and assigns their experimental condition.',
    technicalDetails: [
      'Endpoint: POST /api/auth/signup',
      'Atomic statement claims roster row (claimed_by = student_id, claimed_at = now())',
      'Second registration attempt on the same roll number is rejected with 409 Conflict',
      'Mandatory DOB and gender validation for demographic covariates in research paper',
    ],
    researchSafeguards: [
      'Point of No Return: condition is drawn once and permanently locked at signup',
      'Zero phantom or duplicate accounts in research sample',
    ],
  },
  timer_arm: {
    id: 'timer_arm',
    stepNumber: 9,
    title: '2-Arm Experimental Randomization',
    subtitle: 'Balanced within-section assignment (time-tight vs time-off)',
    category: 'research',
    executiveSummary:
      'Approved supervisor research protocol (22 Sept 2026): students are randomly assigned to either time-tight (countdown timer pressure: 20s/MCQ) or time-off (untimed practice). The draw is balanced strictly within roster section (~55 students per arm per section), preventing section-level confounding.',
    technicalDetails: [
      'Function: drawTimerTieBit in lib/game/experimental-arm.server.ts',
      'Balanced within section: if Section A has 10 time-tight and 9 time-off, next student gets time-off',
      'Arms: time-tight (timer enabled, constant 20s) vs time-off (timer disabled)',
      'Condition is resolved server-side from session cookie, never supplied by client',
    ],
    researchSafeguards: [
      'Section is never the treatment: both sections experience both arms balanced 50/50',
      'Student UI never allows choosing or toggling their timer arm',
    ],
  },
  student_dash: {
    id: 'student_dash',
    stepNumber: 10,
    title: 'Unified Student Dashboard Spine',
    subtitle: 'Clean 5-game portal with gross, net, and activity stats',
    category: 'student',
    route: '/dashboard',
    routeLabel: 'Open Student Dashboard',
    executiveSummary:
      'The student lands on a gamified dashboard presenting 5 enabled learning games: The Quiz, Match the Following, Choose the Right Word, Connections, and Crossword. The dashboard displays gross points, net points (reflecting negative marking penalties), accuracy percentage, and recent activity.',
    technicalDetails: [
      'Page: app/dashboard/page.tsx powered by GAME_REGISTRY',
      'Shows 5 distinct learning tiles with dynamic activity blurbs (e.g. "12 answered · 83% correct")',
      'Course switcher allows students enrolled in multiple courses to toggle seamlessly',
      'Server-side rendering (RSC) ensures immediate render with zero client waterfall delay',
    ],
    researchSafeguards: [
      'Transparent economy: students see gross vs net points to understand penalty mechanisms',
      'Single entry point per game eliminates confusing multiple tiles',
    ],
  },
  practice_setup: {
    id: 'practice_setup',
    stepNumber: 11,
    title: 'Practice Length Configuration',
    subtitle: 'Student autonomy over round length (Full vs Quick Practice)',
    category: 'student',
    route: '/game-setup',
    routeLabel: 'Open Quiz Setup',
    executiveSummary:
      'Clicking a game tile takes the student to the setup screen. For Quiz and Choose the Right Word, students choose their session length: Full Practice (20 items, comprehensive) or Quick Practice (10 items, fast review). Match the Following clearly displays its fixed 3-board / 18-pair structure.',
    technicalDetails: [
      'Routes: /game-setup (Quiz), /games/word (Word), /games/match (Match)',
      'Interactive selector replaces old developer jargon ("Logged as the rapid arm")',
      'Displays active challenge condition (e.g. "Time Pressure: Fixed countdown 20 seconds")',
      'Nominal length bound by servable pool: min(nominal, servablePool)',
    ],
    researchSafeguards: [
      'Student choice is strictly confined to round length (10 vs 20 items)',
      'The experimental arm (timed vs untimed) remains locked and immutable',
    ],
  },
  gameplay_loop: {
    id: 'gameplay_loop',
    stepNumber: 12,
    title: 'Interactive 5-Game Play Loop',
    subtitle: 'Sub-second question serving with recovery and pagehide telemetry',
    category: 'student',
    executiveSummary:
      'Students engage in rapid gameplay. MCQ questions and word clues serve dynamically in sub-second responses. Connections presents 16 interactive tiles with a 4-mistake budget. Crossword renders an interactive grid with soft (mask) and hard (correct) check budgets. Abandoned boards are automatically captured on tab-close.',
    technicalDetails: [
      'MCQ / Word: Server-anchored tokens prevent question tampering and enforce server deadlines',
      'Connections: Client submits 4-tile sets; server scores groups atomically',
      'Crossword: Soft checks highlight mistakes without penalty; hard checks auto-correct with point cost',
      'Abandonment: useAbandonOnPagehide and cron sweep capture mid-round dropouts',
    ],
    researchSafeguards: [
      'Zero Answer Keys in Client: client bundles NEVER receive solutions or answer keys',
      'Time limits committed atomically against server timestamps on Postgres',
    ],
  },
  server_scoring: {
    id: 'server_scoring',
    stepNumber: 13,
    title: 'Server-Side Scoring & Anti-Farming',
    subtitle: 'Atomic database verification with single-solve credit',
    category: 'research',
    executiveSummary:
      'All scoring is 100% server-side off PostgreSQL. To eliminate point farming and repeated play exploits, leaderboard standings credit ONLY the first unique solve or answer of each board or question per student. Students can replay for practice, but leaderboard points do not duplicate.',
    technicalDetails: [
      'Scoring engine: lib/leaderboard/score.ts',
      'Deduplication: firstSolve tracking per (student_id, content_item_id) or (student_id, board_id)',
      'Completed boards automatically trigger re-serving of alternate candidate boards',
      'Negative marking applied server-side: wrong answers cost net points but never potential',
    ],
    researchSafeguards: [
      'Adversarially hardened: fabricated client scores or replay attacks are rejected with 400/409',
      'Equalizes opportunity: high leaderboard standing reflects mastery, not brute-force time spent',
    ],
  },
  leaderboard_cadence: {
    id: 'leaderboard_cadence',
    stepNumber: 14,
    title: 'Even-Hour Leaderboard Standings',
    subtitle: '2-hour snapshot cadence (08:00 - 22:00 IST) with quiet overnight',
    category: 'student',
    route: '/dashboard',
    routeLabel: 'View Leaderboard',
    executiveSummary:
      'Leaderboards refresh every 2 hours on even hours: 08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, and 22:00 IST. An overnight quiet window (22:00 to 08:00 IST) prevents midnight dopamine loops and promotes healthy study habits. Students only see rankings within their own experimental arm.',
    technicalDetails: [
      'Schedule: REFRESH_HOURS = [8, 10, 12, 14, 16, 18, 20, 22] in Asia/Kolkata timezone',
      'UI displays exact countdown: "Next update at 10:00 am IST" or "8:00 am IST tomorrow"',
      'Standings use materialized snapshots (leaderboard_snapshots) computed server-side',
      'Arm-partitioned: time-tight students see only time-tight peers; time-off see time-off',
    ],
    researchSafeguards: [
      'Removes social comparison confound between timed and untimed students',
      'Even-hour updates dampen hyper-competitive gaming behavior',
    ],
  },
  research_dataset: {
    id: 'research_dataset',
    stepNumber: 15,
    title: 'Immutable Research Event Log',
    subtitle: 'Per-question telemetry dataset — the primary research deliverable',
    category: 'research',
    executiveSummary:
      'Every student action generates an immutable event row in the events table: question served, answer chosen, response latency (ms), correctness, points delta, timer condition, cognitive difficulty, and session ID. This fine-grained dataset is the core empirical deliverable for Prof. Singhs Design Science Research paper.',
    technicalDetails: [
      'Table: events (student_id, course_id, content_item_id, event_type, points_delta, created_at, ...)',
      'FK constraints link to courses and students for relational integrity',
      'Zero DELETE statements: data is never deleted, only soft-anonymized if needed',
      'Exportable to CSV/R/Stata for hierarchical regression, survival analysis, and learning curves',
    ],
    researchSafeguards: [
      'High statistical power: ~110 students x 5 games x multi-round play = >30,000 granular observations',
      'Full compliance with university institutional review board (IRB) ethics standards',
    ],
  },
};

const CATEGORY_COLORS = {
  instructor: {
    border: 'border-indigo-500',
    bg: 'bg-indigo-950/40',
    badge: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40',
    iconBg: 'bg-indigo-500/20 text-indigo-400',
    line: '#6366f1',
  },
  pipeline: {
    border: 'border-sky-500',
    bg: 'bg-sky-950/40',
    badge: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    iconBg: 'bg-sky-500/20 text-sky-400',
    line: '#0ea5e9',
  },
  student: {
    border: 'border-emerald-500',
    bg: 'bg-emerald-950/40',
    badge: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    iconBg: 'bg-emerald-500/20 text-emerald-400',
    line: '#10b981',
  },
  research: {
    border: 'border-fuchsia-500',
    bg: 'bg-fuchsia-950/40',
    badge: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40',
    iconBg: 'bg-fuchsia-500/20 text-fuchsia-400',
    line: '#d946ef',
  },
};

export default function SystemFlowPage() {
  const [selectedStepId, setSelectedStepId] = useState<string | null>('inst_upload');
  const [activeFilter, setActiveFilter] = useState<'all' | 'instructor' | 'student' | 'research'>('all');

  const selectedStep = selectedStepId ? STEP_DETAILS[selectedStepId] : null;

  const initialNodes: Node[] = useMemo(
    () => [
      // Track 1: Instructor & Ingestion Pipeline (y: 60 - 240)
      {
        id: 'inst_auth',
        position: { x: 40, y: 60 },
        data: {
          step: 1,
          title: '1. Instructor Login',
          subtitle: 'Invite-secret verification',
          category: 'instructor',
          icon: 'BookOpen',
          route: '/login',
        },
        style: { width: 230 },
      },
      {
        id: 'inst_upload',
        position: { x: 330, y: 60 },
        data: {
          step: 2,
          title: '2. Upload Lecture PDF',
          subtitle: 'Direct S3/Neon object storage',
          category: 'instructor',
          icon: 'UploadCloud',
          route: '/instructor',
        },
        style: { width: 240 },
      },
      {
        id: 'ai_compute',
        position: { x: 630, y: 60 },
        data: {
          step: 3,
          title: '3. Neon Compute Worker',
          subtitle: 'Serverless PDF text chunker',
          category: 'pipeline',
          icon: 'Cpu',
        },
        style: { width: 240 },
      },
      {
        id: 'content_gen',
        position: { x: 930, y: 60 },
        data: {
          step: 4,
          title: '4. AI Multi-Game Minter',
          subtitle: 'Gemini API: MCQs & Boards',
          category: 'pipeline',
          icon: 'Sparkles',
        },
        style: { width: 250 },
      },
      {
        id: 'inst_review',
        position: { x: 930, y: 220 },
        data: {
          step: 5,
          title: '5. Human Review Gate',
          subtitle: 'Approve questions & blooms',
          category: 'instructor',
          icon: 'CheckCircle2',
          route: '/instructor',
        },
        style: { width: 250 },
      },
      {
        id: 'release_publish',
        position: { x: 630, y: 220 },
        data: {
          step: 6,
          title: '6. Publish Release',
          subtitle: 'Atomic pointer swap & freeze',
          category: 'instructor',
          icon: 'Send',
        },
        style: { width: 240 },
      },
      {
        id: 'roster_setup',
        position: { x: 330, y: 220 },
        data: {
          step: 7,
          title: '7. Roster Setup',
          subtitle: 'Roll numbers & sections',
          category: 'instructor',
          icon: 'Users',
          route: '/instructor',
        },
        style: { width: 240 },
      },

      // Track 2: Student Experience & Research Loop (y: 420 - 600)
      {
        id: 'student_signup',
        position: { x: 40, y: 420 },
        data: {
          step: 8,
          title: '8. Student Signup',
          subtitle: 'Roll number claim & DOB/gender',
          category: 'student',
          icon: 'UserCheck',
          route: '/signup',
        },
        style: { width: 240 },
      },
      {
        id: 'timer_arm',
        position: { x: 340, y: 420 },
        data: {
          step: 9,
          title: '9. 2-Arm Randomization',
          subtitle: 'time-tight vs time-off draw',
          category: 'research',
          icon: 'Timer',
        },
        style: { width: 240 },
      },
      {
        id: 'student_dash',
        position: { x: 640, y: 420 },
        data: {
          step: 10,
          title: '10. Student Dashboard',
          subtitle: '5-game spine & gross/net stats',
          category: 'student',
          icon: 'LayoutDashboard',
          route: '/dashboard',
        },
        style: { width: 240 },
      },
      {
        id: 'practice_setup',
        position: { x: 940, y: 420 },
        data: {
          step: 11,
          title: '11. Practice Config',
          subtitle: 'Full (20) vs Quick (10)',
          category: 'student',
          icon: 'Gamepad2',
          route: '/game-setup',
        },
        style: { width: 240 },
      },
      {
        id: 'gameplay_loop',
        position: { x: 940, y: 580 },
        data: {
          step: 12,
          title: '12. 5-Game Play Loop',
          subtitle: 'Quiz, Match, Word, Conn, Cross',
          category: 'student',
          icon: 'Layers',
          route: '/quiz',
        },
        style: { width: 240 },
      },
      {
        id: 'server_scoring',
        position: { x: 640, y: 580 },
        data: {
          step: 13,
          title: '13. Server-Side Scoring',
          subtitle: 'Anti-farming: 1st solve credit',
          category: 'research',
          icon: 'ShieldCheck',
        },
        style: { width: 240 },
      },
      {
        id: 'leaderboard_cadence',
        position: { x: 340, y: 580 },
        data: {
          step: 14,
          title: '14. Leaderboard Cadence',
          subtitle: 'Every 2h (08-22 IST) arm-scoped',
          category: 'student',
          icon: 'Trophy',
          route: '/dashboard',
        },
        style: { width: 240 },
      },
      {
        id: 'research_dataset',
        position: { x: 40, y: 580 },
        data: {
          step: 15,
          title: '15. Research Event Log',
          subtitle: 'Per-question events dataset',
          category: 'research',
          icon: 'Database',
        },
        style: { width: 240 },
      },
    ],
    []
  );

  const initialEdges: Edge[] = useMemo(
    () => [
      // Instructor Sequence
      { id: 'e1', source: 'inst_auth', target: 'inst_upload', animated: true, style: { stroke: '#6366f1', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#6366f1' } },
      { id: 'e2', source: 'inst_upload', target: 'ai_compute', animated: true, style: { stroke: '#0ea5e9', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#0ea5e9' } },
      { id: 'e3', source: 'ai_compute', target: 'content_gen', animated: true, style: { stroke: '#0ea5e9', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#0ea5e9' } },
      { id: 'e4', source: 'content_gen', target: 'inst_review', animated: true, style: { stroke: '#f59e0b', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b' } },
      { id: 'e5', source: 'inst_review', target: 'release_publish', animated: true, style: { stroke: '#6366f1', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#6366f1' } },
      { id: 'e6', source: 'release_publish', target: 'roster_setup', animated: true, style: { stroke: '#6366f1', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#6366f1' } },

      // Cross-Track Bridge (Roster gates student signup; Published release gates student serving)
      { id: 'bridge_roster', source: 'roster_setup', target: 'student_signup', label: 'Validates Roll Number', animated: true, style: { stroke: '#3b82f6', strokeWidth: 2, strokeDasharray: '5,5' }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3b82f6' } },
      { id: 'bridge_release', source: 'release_publish', target: 'student_dash', label: 'Gates Active Content', animated: true, style: { stroke: '#10b981', strokeWidth: 2, strokeDasharray: '5,5' }, markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' } },

      // Student Sequence
      { id: 's1', source: 'student_signup', target: 'timer_arm', animated: true, style: { stroke: '#10b981', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' } },
      { id: 's2', source: 'timer_arm', target: 'student_dash', animated: true, style: { stroke: '#10b981', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' } },
      { id: 's3', source: 'student_dash', target: 'practice_setup', animated: true, style: { stroke: '#10b981', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' } },
      { id: 's4', source: 'practice_setup', target: 'gameplay_loop', animated: true, style: { stroke: '#10b981', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' } },
      { id: 's5', source: 'gameplay_loop', target: 'server_scoring', animated: true, style: { stroke: '#d946ef', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#d946ef' } },
      { id: 's6', source: 'server_scoring', target: 'leaderboard_cadence', animated: true, style: { stroke: '#d946ef', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#d946ef' } },
      { id: 's7', source: 'server_scoring', target: 'research_dataset', label: 'Logs Per-Answer Events', animated: true, style: { stroke: '#a855f7', strokeWidth: 2 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#a855f7' } },
    ],
    []
  );

  const [nodes, , onNodesChange] = useNodesState(initialNodes);
  const [edges, , onEdgesChange] = useEdgesState(initialEdges);

  // Render Custom Node Elements
  const styledNodes = useMemo(() => {
    return nodes.map((node) => {
      const data = node.data as {
        step: number;
        title: string;
        subtitle: string;
        category: 'instructor' | 'pipeline' | 'student' | 'research';
        icon: string;
        route?: string;
      };
      const colors = CATEGORY_COLORS[data.category] || CATEGORY_COLORS.instructor;
      const isSelected = selectedStepId === node.id;
      const isDimmed = activeFilter !== 'all' && activeFilter !== data.category;

      return {
        ...node,
        style: {
          ...node.style,
          cursor: 'pointer',
          opacity: isDimmed ? 0.35 : 1,
          transition: 'all 0.25s ease',
        },
        data: {
          ...node.data,
          label: (
            <div
              onClick={() => setSelectedStepId(node.id)}
              className={`rounded-xl p-3 border-2 ${colors.bg} ${
                isSelected ? 'ring-2 ring-white shadow-xl scale-105' : colors.border
              } transition-all duration-200 select-none text-left`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className={`text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full border ${colors.badge}`}>
                  Step {data.step}
                </span>
                <span className="text-[10px] text-slate-400 capitalize">{data.category}</span>
              </div>
              <p className="text-white font-bold text-sm leading-tight mb-0.5">{data.title}</p>
              <p className="text-slate-300/80 text-xs leading-snug line-clamp-1">{data.subtitle}</p>
              {data.route && (
                <div className="mt-2 pt-1.5 border-t border-slate-700/60 flex items-center justify-between text-[11px] text-indigo-300">
                  <span>{data.route}</span>
                  <ExternalLink className="w-3 h-3 ml-1" />
                </div>
              )}
            </div>
          ),
        },
      };
    });
  }, [nodes, selectedStepId, activeFilter]);

  return (
    <div className="flex flex-col h-screen w-full bg-slate-950 text-slate-100 overflow-hidden font-sans">
      {/* Top Header */}
      <header className="px-6 py-4 bg-slate-900 border-b border-slate-800 flex items-center justify-between z-20 flex-shrink-0">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-indigo-600/30 text-indigo-400 border border-indigo-500/40">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-black text-white tracking-tight flex items-center gap-2">
                Gamification Research Platform Architecture
                <span className="text-xs bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-full font-mono">
                  Pilot Ready
                </span>
              </h1>
              <p className="text-slate-400 text-xs mt-0.5">
                End-to-End Instructor Pipeline & Student Experience Flow (Prepared for Prof. Singh)
              </p>
            </div>
          </div>
        </div>

        {/* Quick Stat Badges */}
        <div className="hidden lg:flex items-center gap-4 text-xs">
          <div className="px-3 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
            <span className="text-slate-400">AI Cost:</span> <strong className="text-emerald-400">~₹10–12 / deck</strong>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
            <span className="text-slate-400">Randomization:</span> <strong className="text-sky-400">2-arm balanced</strong>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
            <span className="text-slate-400">Content Gate:</span> <strong className="text-amber-400">100% human approved</strong>
          </div>
          <div className="px-3 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/70">
            <span className="text-slate-400">Built Games:</span> <strong className="text-purple-400">5 active modes</strong>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/flow"
            className="px-3.5 py-1.5 bg-indigo-950/80 hover:bg-indigo-900/80 text-indigo-300 border border-indigo-500/40 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5"
          >
            <Sparkles className="w-3.5 h-3.5" /> User Journeys (/flow)
          </Link>
          <Link
            href="/dashboard"
            className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5"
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

      {/* Filter / Category Selector Bar */}
      <div className="px-6 py-2 bg-slate-900/60 border-b border-slate-800/80 flex items-center justify-between text-xs z-10 flex-shrink-0">
        <div className="flex items-center gap-2">
          <span className="text-slate-400 font-semibold uppercase text-[11px] mr-1">Highlight Track:</span>
          {(['all', 'instructor', 'student', 'research'] as const).map((filter) => (
            <button
              key={filter}
              onClick={() => setActiveFilter(filter)}
              className={`px-2.5 py-1 rounded-md font-medium capitalize transition-all ${
                activeFilter === filter
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-800/60 text-slate-400 hover:text-slate-200'
              }`}
            >
              {filter === 'all' ? 'All Journeys' : `${filter} Track`}
            </button>
          ))}
        </div>
        <p className="text-slate-400 text-xs">
          💡 Click any node on the canvas to inspect its technical specifications, cost, and live links.
        </p>
      </div>

      {/* Main Flow Canvas with Detail Drawer */}
      <div className="flex-1 w-full h-full relative overflow-hidden flex">
        {/* ReactFlow Canvas */}
        <div className="flex-1 h-full relative">
          <ReactFlow
            nodes={styledNodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            fitView
            attributionPosition="bottom-left"
          >
            <MiniMap
              nodeStrokeColor="#475569"
              nodeColor="#1e293b"
              maskColor="rgba(15, 23, 42, 0.7)"
              className="bg-slate-900 border border-slate-800 rounded-lg overflow-hidden"
            />
            <Controls className="bg-slate-900 border border-slate-800 text-white fill-white rounded-lg overflow-hidden" />
            <Background color="#334155" gap={20} size={1} />
          </ReactFlow>
        </div>

        {/* Slide-over Detail Drawer */}
        {selectedStep && (
          <aside className="w-96 md:w-[480px] bg-slate-900 border-l border-slate-800 h-full overflow-y-auto p-6 z-20 shadow-2xl flex flex-col justify-between animate-in slide-in-from-right duration-200">
            <div>
              {/* Drawer Header */}
              <div className="flex items-start justify-between pb-4 border-b border-slate-800 mb-5">
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <span
                      className={`text-xs uppercase font-black tracking-wider px-2.5 py-0.5 rounded-full border ${
                        CATEGORY_COLORS[selectedStep.category]?.badge
                      }`}
                    >
                      Step {selectedStep.stepNumber} · {selectedStep.category}
                    </span>
                  </div>
                  <h2 className="text-xl font-black text-white">{selectedStep.title}</h2>
                  <p className="text-slate-400 text-xs mt-0.5">{selectedStep.subtitle}</p>
                </div>
                <button
                  onClick={() => setSelectedStepId(null)}
                  className="p-1.5 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Direct Route Action Button */}
              {selectedStep.route && (
                <div className="mb-5">
                  <Link
                    href={selectedStep.route}
                    target="_blank"
                    className="w-full flex items-center justify-between px-4 py-2.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs rounded-xl shadow-md transition-all group"
                  >
                    <span className="flex items-center gap-2">
                      <ExternalLink className="w-4 h-4 text-indigo-200" />
                      {selectedStep.routeLabel || `Open Route: ${selectedStep.route}`}
                    </span>
                    <ChevronRight className="w-4 h-4 group-hover:translate-x-0.5 transition-transform" />
                  </Link>
                </div>
              )}

              {/* Executive Plain-English Summary */}
              <div className="mb-6 bg-slate-800/50 rounded-xl p-4 border border-slate-700/60">
                <h3 className="text-xs uppercase font-bold text-indigo-400 mb-2 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5" /> Executive Overview
                </h3>
                <p className="text-slate-200 text-sm leading-relaxed">{selectedStep.executiveSummary}</p>
              </div>

              {/* Technical Specifications */}
              <div className="mb-6">
                <h3 className="text-xs uppercase font-bold text-sky-400 mb-3 flex items-center gap-1.5">
                  <Cpu className="w-3.5 h-3.5" /> Technical Architecture & APIs
                </h3>
                <ul className="space-y-2 text-xs text-slate-300">
                  {selectedStep.technicalDetails.map((detail, idx) => (
                    <li key={idx} className="flex items-start gap-2 bg-slate-800/30 p-2 rounded-lg border border-slate-800">
                      <span className="text-sky-400 font-mono mt-0.5">•</span>
                      <span>{detail}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Cost Economics (If applicable) */}
              {selectedStep.costEconomics && (
                <div className="mb-6 bg-emerald-950/20 border border-emerald-500/30 rounded-xl p-4">
                  <h3 className="text-xs uppercase font-bold text-emerald-400 mb-1.5 flex items-center gap-1.5">
                    <DollarSign className="w-3.5 h-3.5" /> Cost & Economics
                  </h3>
                  <p className="text-emerald-200 text-xs leading-relaxed">{selectedStep.costEconomics}</p>
                </div>
              )}

              {/* Research Safeguards & Pedagogical Invariants */}
              <div className="mb-6">
                <h3 className="text-xs uppercase font-bold text-fuchsia-400 mb-3 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" /> Research Invariants & Quality Gates
                </h3>
                <ul className="space-y-2 text-xs text-slate-300">
                  {selectedStep.researchSafeguards.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2 bg-slate-800/30 p-2 rounded-lg border border-slate-800">
                      <span className="text-fuchsia-400 font-bold mt-0.5">✓</span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>

            {/* Drawer Footer */}
            <div className="pt-4 border-t border-slate-800 text-[11px] text-slate-500 flex items-center justify-between">
              <span>Artifact Node: {selectedStep.id}</span>
              <span>Gamification DSR Artifact v2</span>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
