# Instructor dashboard redesign — execution handoff

Prepared 13 October 2026 for execution from the Gamification working directory by the user's chosen Claude, Gemini, or other CLI agent. Status: **proposed local implementation package; no application changes made by this handoff**.

## Objective and user direction

Build an instructor course-review dashboard that a technically comfortable professor can interpret quickly **after class**, then use for student follow-up and reports. Charts lead the overview. Plain-language labels, counts and short annotations explain them. Tables and full item text support inspection.

The user explicitly selected **“After class: review progress and reports.”** Their subsequent correction was **“but you have completely bypassed the clarity one gets from visual graphs, charts etc. how would you include that?”** Treat this correction as a design requirement; do not execute the earlier text-heavy exploration as the final design.

Most recent user instruction, preserved verbatim:

> Within the instructor dashboard design or redesign, log all the changes you would possibly be making when we start designing this. I would take that design, whatever you propose, and give it to Claude or Gemini to work on it so that I can get the work done much faster. Log it somewhere and tell me the prompt I'll give to CLI, like Claude CLI or anti-gravity CLI, that has gamification as the working directory so as to pick up those files and execute what those files tell it to.

Original request, preserved verbatim:

> so, here is a dashboard that I built using gemini 3.8 flash at high. It planned and gave me this visual first design for the stats in the dashboard meant for a professor who is himself fairly tech savvy, but somehwere I feel like, the headings, and what exactly is shown in the visuals might not pop right at him in the first glance - in terms of getting a good understanding of course and student health sometimes. I want you to act as a devil's advocate on the whole build and help me build a dashboard that is most suitable in this case. You may look and scour the internet to find the best practices and examples that might fit here

## Read in this order

1. Root `AGENTS.md`, `docs/CURRENT_STATE.md`, and `docs/architecture/agent-handoff-contract.md` in full. Read `docs/architecture/agent-orchestration.md` fully before delegation. User selection of an external implementing CLI is explicit; do not spend the run trying to switch the already-running model.
2. This README, [change-register.md](change-register.md), and [metric-contract.md](metric-contract.md), all in full. These are the controlling instructions for this bounded implementation.
3. [Adversarial review](../reviews/2026-10-13_instructor-dashboard-redesign.md) and [research notes](../literature/2026-10-13_instructor-dashboard-design.md). Read their limitations as well as their findings.
4. The latest relevant entries in `DECISIONS.md`, `docs/PROJECT_MAP.md` (including §2.7), HANDOFF §80, and `docs/meeting/2026-10-10_supervisor-section-timer-decision.md`. The transcript and newer decisions explicitly supersede older assignment descriptions. Preserve current section controls and timed Connections. This package does not change the experiment or claim a causal timer effect.
5. Inspect the actual implementation named below. If it differs from this snapshot, record the difference in [implementation-log.md](implementation-log.md), preserve newer work, and adjust routine details. Escalate only a contradiction that requires materially different work.

## Repository snapshot and ownership

At preparation: branch `feat/instructor-performance-and-release-lifecycle`, HEAD `68a6639`. The working tree already contains modified release-management files and untracked performance/report files, migration 059, tests, and documentation. Recheck status and HEAD at execution time. **Untracked does not mean disposable.** Capture baseline status and file hashes/diff before editing so the new changes can be distinguished from existing work.

Primary owned areas:

- `app/instructor/courses/[id]/performance/`: page, client view, charts, report actions, export route; new scoped components/helpers in this area when useful.
- `lib/instructor/student-performance.ts`, `student-performance-stats.ts`, `csv-export.ts`, `report-generator.ts`, `report-narrative.ts`; new instructor-only scope/metric helpers when needed.
- `app/instructor/courses/[id]/reports/`: only adjustments necessary for report scope, definitions and rendering.
- Relevant dashboard/report tests; dedicated browser verification harnesses/evidence.
- This implementation log; narrowly scoped current-state/handoff updates on completion.

Concurrent ownership rule: one writer per file; do not revert other workers or the user's edits. Do not modify release lifecycle code, student games, scoring, auth/session logic, ingestion, global design tokens, experiment assignment, or production configuration to make this dashboard package pass. Necessary issues discovered there are recorded separately.

## Execution boundary

Implement the **required** changes in the register, locally, using the existing Next/React/Tailwind stack and installed dependencies. Preserve course ownership, server authority, student-event integrity, and instructor-only answer-key access.

- No dependency additions, paid service additions, live migrations, generation runs, publication, deployments, git push, or production writes are authorized by this package. Prepare a specific proposal if any becomes necessary. `main` pushes deploy production.
- Keep analytics reads read-only. Report persistence uses the existing report mechanism; verify writes only with synthetic data in an explicitly isolated test environment, or a controlled mock when isolation is unavailable. Never call a report endpoint against pilot main as a routine smoke test.
- Never print environment secrets or transmit identifiable student data during research/verification. If existing optional Gemini summaries are retained, use aggregate evidence without direct identifiers, attaching names/rolls locally to the report. Existing provider configuration remains; no new provider is needed.
- Retain events/content history. Derive metrics in reporting queries/helpers. No repairs to historical events, scores, terminal states, or timer assignments.
- Do not stage broadly or commit automatically. Leave a reviewable local result. Any touched authorization behavior requires the repository's independent adversarial/security pass before a later commit; preserve the existing guards throughout.

## Target screen

The first visible screen should contain:

1. **Course review** header with section and period scope, an as-of timestamp, export, and **Preview report for this view**. Default to **All recorded activity** until the professor selects a date interval; no fabricated “last class.”
2. A compact strip of counts supplying scale. Avoid four equally loud rainbow KPI cards.
3. Two prominent charts side by side on a laptop, stacked on narrow screens:
   - **How much of the class has participated?** Composition/counts for onboarding and selected-period participation, with current roster/account context identified.
   - **How are student results distributed?** A simplified histogram with student count on y, response accuracy on x, sample size, and exact bin counts. Use the selected learning format/attempt basis from the metric contract. Move mean/median/IQR/SD to details.
4. **Which questions deserve a closer look?** A compact ranked visual list by deck/question with counts and a clearly identified basis. A selected question opens aligned option bars and full source/key detail. Tiny samples remain inspectable with a sparse-evidence qualifier; they do not automatically become red alarms.
5. **What happened across games?** Separate game-specific starts/outcomes, with blocked/unavailable states and no pooled accuracy/points comparison.
6. **Student activity** table and details. Chart clicks narrow the relevant view and expose the applied selection; clearing it restores the prior scope.
7. Descriptive section/research and statistical definitions in subordinate detail areas; report preview inherits the same evidence/scope.

Use familiar dark navy surfaces, readable text, restrained green/blue/amber, compact structural borders and generous chart space. Prefer 14px readable chart labels, never below 11 screen pixels. A graph heading names the teaching question; a subtitle supplies measure/unit/population; one annotation states the observable pattern. Color is accompanied by labels and carries stable meaning. Charts must work with keyboard/touch and without hover. Do not add decorative motion, gauges, 3D charts, or a composite health score.

### Visual reference

Primary chart-led exploration:

`C:/Users/96sum/.codex/visualizations/2026/10/13/01a135e0-1469-73c0-a716-3b1940dc0098/course-review-charts.html`

Earlier exploration for detail/report interaction only:

`C:/Users/96sum/.codex/visualizations/2026/10/13/01a135e0-1469-73c0-a716-3b1940dc0098/course-review.html`

These are ordinary readable HTML fragments outside the repo. If unavailable to the implementing agent, the target screen and register here are sufficient. Do not copy host-only visualization helpers/classes into the application. The references use **screenshot values**, not live class-period data, and are not pixel-perfect implementation requirements. Build native responsive React/SVG/CSS using the existing design system. In the app, primary learning charts default to consistently computed first responses; the reference shows all attempts because only those counts were supplied.

## Ordered work and completion gates

### 1. Baseline and metric inventory

Read the named sources and inspect all query/report/chart consumers. Record actual branch, HEAD, pre-existing changes, schema availability and per-game event/start/terminal mappings in the log. Identify current tests that pin wording/source text rather than behavior. Capture the current UI in a browser if available using a synthetic/isolated setup; do not execute the existing analytics getter against main, as it contains a settings INSERT.

Complete when every required change ID has a mapped owner/file, metric inputs are identified, and baseline evidence/limitations are recorded. Do not claim earlier test counts as tests run now.

### 2. Reporting data and scope

Implement the metric contract and a shared server-owned scope. Remove configuration writes from analytics. Use parameterized SQL, bounded aggregates and deterministic first-response ordering; avoid one query per visible item when a single grouped query suffices. Ensure overview, chart drill-down, students, export and report use the same scope. Reconcile valid empty/unknown states and game-specific denominators.

Complete when behavioral fixtures prove scope isolation, first-vs-repeat correctness, coherent option counts, and read-only reporting. Required changes R01–R08 and metric-related parts of R14–R20 pass their checks before cosmetic work masks discrepancies.

### 3. Chart-led UI and student details

Implement the target screen and change register. Use URL state for durable global filters; keep transient selected chart/question state local unless sharing it is useful. Use the existing registry, course sections and verified sources. Chart clicks must perform real scoped drill-down, not update a cosmetic badge while other panels retain old values.

Complete when charts answer their named questions, all relevant values agree with the scoped data, full question text is accessible, controls work by keyboard, and desktop/narrow layouts have no clipped labels.

### 4. Report and CSV consistency

Build a deterministic preview from the same scoped evidence. Generation must preserve that preview's aggregate snapshot (or explicitly refresh and require a newly displayed preview), so changing data/filters does not silently yield a different report. Persist scope, as-of, definitions/version and evidence counts in the existing JSON fields where feasible. Distinguish report generation time from observation interval. Preserve stored historical reports and export safeguards.

Complete when Section A and Section B reports differ correctly, empty/sparse reports remain factual, no unsupported diagnoses appear, and CSV/preview/stored report agree for the same evidence snapshot.

### 5. Independent review and browser verification

Perform a fresh independent review of metrics, authorization preservation, exports and narrative claims. Use the approved available native review mechanism; if unavailable, document the limitation and leave the result uncommitted. Follow AGENTS orchestration before delegation; do not invent a paid review fallback.

Run relevant Node tests, `npx tsc --noEmit`, then the full `npm test` suite. Build may supplement these checks but does not replace TypeScript. Open a real browser and exercise the capability control first, filters, chart drill-down, full question, student details, report preview, export, zero/sparse states, error states, keyboard navigation and narrow layout. Use synthetic fixtures/mocked APIs or an explicitly isolated DB; record their fidelity. API success alone is insufficient. If a route is 404 in dev, handle the documented stale `.next` issue within the verified local workspace before diagnosing a product defect.

Complete when checks have recorded outputs, all required register IDs are implemented or have a concrete environmental blocker, and acceptance failures have been fixed/rechecked. Do not call work complete because a test suite is green while a required browser/report path remains unverified.

### 6. Final handoff

Update implementation-log.md with every change ID, actual files, checks, review findings/disposition and remaining limits. Add narrow checkpoint/history updates consistent with repository rules. Deliver the local change summary with exact verification evidence and any unfinished IDs. Stage/commit/push/deploy only under a later explicit user instruction.

## Starting prompt

Paste this into the user's selected CLI with Gamification as its working directory:

```text
Implement the instructor dashboard redesign described in docs/instructor-dashboard-redesign/README.md. Read that file fully, then all mandatory readings it names, especially change-register.md and metric-contract.md, before editing. The primary use is after-class review and reports, and charts must lead the overview. Execute the required changes in the prescribed order; keep deferred ideas deferred. Preserve all existing working-tree changes and current scoring, auth, experiment assignment and release lifecycle behavior. Use existing dependencies and do not write to production, migrate, deploy, commit or push. Keep docs/instructor-dashboard-redesign/implementation-log.md updated with each change ID, actual files, evidence and unresolved limits. Verify the metrics, shared filters, chart drill-down, student views, report preview and CSV consistency with meaningful tests, independent review and a real browser. Finish with a reviewable local implementation and evidence-backed completion report; do not stop after producing another plan. If a prerequisite genuinely blocks part of the work, complete the unaffected work and record the exact blocker rather than claiming completion.
```
