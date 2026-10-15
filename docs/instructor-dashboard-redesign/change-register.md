# Change register

Status for all entries at preparation: **proposed; application not changed**. Execution meaning: required = implement in this package; conditional = implement only when existing facts can support it, otherwise expose/document the limitation; deferred = log only, not implementation scope. Record results by ID in implementation-log.md.

## Required correctness and scope

| ID | Change | Primary area | Acceptance |
|---|---|---|---|
| R01 | Remove settings INSERT from reporting getter; read missing configuration as unknown/absent, leaving setup ownership outside reporting | student-performance.ts | Opening analytics/export/preview changes no settings, assignments or events |
| R02 | Add validated shared period/section/release/game-format/attempt scope; distinguish current roster context | New instructor scope helper, page, getter | Identical scope reaches charts, table, export and reports; invalid scope fails visibly |
| R03 | Use one deterministic lifetime-first response definition; rank before date/game/release filtering | getter, stats | A retry inside a period is not recast as first when the first answer was earlier |
| R04 | Calculate item headline and option chart from the same response population; preserve unanswered/null/unknown-option categories | getter, distractor chart | Numerator/denominator/counts reconcile; chart no longer contradicts headline |
| R05 | Replace automatic trap/misconception flags with questions for review; show ties and early evidence | getter, view, narratives | One of two wrong picks does not become a claimed class misconception; sparse rows remain accessible |
| R06 | Return raw counts alongside rates; null when no denominator; compute histogram from unrounded student rates | stats, getter | No-data differs from 0% correct; empty class does not receive diagnostic text |
| R07 | Separate starts, human interaction, solved/other terminal outcomes, automated expiry and currently open attempts by game | getter, stats | 28 terminal events cannot be labelled 28 solved boards; automated expiry does not establish recent student interaction |
| R08 | Keep learning measures within compatible task formats; treat current section timer as configuration, recorded timer as historical observation | getter, section chart | No pooled cross-game mastery/accuracy; no retrospective relabeling by current timer toggle |

## Required chart-led design and interaction

| ID | Change | Primary area | Acceptance |
|---|---|---|---|
| R09 | Rename page to Course review; add visible global scope/as-of, compact scale counts, report-preview/export actions | page.tsx, performance-view.tsx | Professor can tell course, section, observation period and evidence population from the opening screen |
| R10 | Replace oversized participation donut/funnel with compact labelled composition or count bars, with click-through to student states | participation component, view | Counts/denominators visible; never-played and played-outside-period differ; selection filters actual rows |
| R11 | Retain a prominent simplified histogram titled How are student results distributed? | accuracy-histogram-chart.tsx, stats | Axes/units/n/bin counts explicit; no arbitrary green/red mastery thresholds or unsupported shape diagnosis |
| R12 | Move mean/median/IQR/SD and explanations into optional detail; clearly identify student-weighted vs response-weighted summaries | stats details, view | 34% vs 21.9% can be correctly interpreted; advanced stats do not dominate first glance |
| R13 | Replace six permanently expanded cards with a ranked visual question/deck list and one expandable selected question | view, new question-list component | Full wording, answer options, source and counts available without losing overview context |
| R14 | Draw selected-question options as horizontal bars on a common baseline with text, counts, correct key and ties; offer explicit first/repeat/all views | distractor-breakdown-chart.tsx | Basis applies consistently; all choices and missing-response categories remain interpretable |
| R15 | Add per-game coverage/outcomes using registry-backed labels; readiness separate from observed historical outcomes | getter, new game summary | Every currently enabled entry represented; unavailable metric shown as unavailable, not invented zero |
| R16 | Change gradebook to Student activity; combine student identity sensibly; prioritize gameplay dates, distinct items, first-correct n/N and details | table, student detail | Evidence counts visible; onboarding badge is not a learning judgement; remove overview percentile/risk styling |
| R17 | Use transparent follow-up filters and chart drill-down; leave game points secondary and label raw totals accurately | view, stats | No opaque risk score; raw event points are not named leaderboard snapshots |
| R18 | Keep descriptive section and research details subordinate; remove fixed 45s-for-all-games and treatment-winner narratives | section-comparison-bar-chart.tsx, stats | Actual configured/observed timer semantics shown; no causal claim |
| R19 | Improve responsive density, legibility, structural alignment, restrained colors, accessible charts/controls, loading/empty/error states | performance components | Desktop and narrow layouts clear; keyboard/touch usable; real counts appear without hover |
| R20 | Implement period trend with unique interacting students per day/week and optional comparable-period evidence, according to metric contract | getter, new trend component | Real timestamps drive chart; missing comparator/opportunity is explicit; no invented learning-gain arrow |

## Required reports, exports, evidence and handoff

| ID | Change | Primary area | Acceptance |
|---|---|---|---|
| R21 | Scope section/cohort/student reports server-side to the displayed filter, including learning basis | report-actions.ts, report-generator.ts | A section name does not merely relabel whole-course data |
| R22 | Add deterministic report preview; preserve the reviewed evidence snapshot at generation; record scope/as-of/metric version | preview component, report generator | Visible preview and stored report have same population/counts or an explicit refresh workflow |
| R23 | Rewrite generated and fallback narrative contracts around facts, limitations, possible explanations and evidence-linked follow-up | report-generator.ts, report-narrative.ts | No unsupported mastery, grit, velocity, causal timer, invented deck references or healthy-no-data claims |
| R24 | Omit direct names/rolls from optional model payloads; attach identity locally; supply counts/scope/evidence limits | report-generator.ts | Model receives only necessary aggregate evidence; deterministic preview works without a model call |
| R25 | Export the same scoped evidence with raw counts and honest column names, period/format metadata; preserve CSV escaping/injection defenses | export route, csv-export.ts | Export agrees with view/preview and retains meaningful nulls; formula-like fields are safe |
| R26 | Preserve historical stored reports and expose new report generation/observation times and definitions | reports routes, narrative renderer | New behavior does not overwrite historical HTML/meaning; retrieval still requires course ownership |
| R27 | Replace relevant source-regex/wording tests with behavioral controls while preserving actual safety invariants | dashboard/report tests | Test catches wrong denominator/scope/terminal behavior, not merely presence of a SQL phrase |
| R28 | Run independent review, appropriate tests/types and real browser journeys; save exact evidence and limits | tests/harnesses/review | Review findings resolved; fixtures and live-isolated/mock fidelity explicitly distinguished |
| R29 | Log every completed/partial/blocked ID and update current checkpoint/history narrowly | implementation-log.md, relevant docs | Future agent knows actual state, assumptions and unfinished work |

## Conditional enhancements using existing facts

| ID | Candidate | Condition and fallback |
|---|---|---|
| C01 | First-response chart grouped by deck/source | Use verified item/source relationships already present. If release filters cannot be resolved faithfully, disclose this and disable that filter rather than infer via sources.subject |
| C02 | Source page/link in question detail | Display only recorded and verified provenance. Do not repurpose content_items.page or alter generators; inspect vault-ingestion-design.md before touching such meanings |
| C03 | Compare selected period to a prior period | Comparable scope/format/students/items and evidence available; otherwise show current period and explicitly unavailable comparison. Raw descriptive activity comparisons may be shown as such |
| C04 | Incomplete-start student filter and completion chart | Derivable human-start/attempt/terminal linkage exists per game; otherwise mark unsupported games' completion measure unavailable |
| C05 | Explicit replay/test-data exclusion | Apply only recorded flags or documented identity; do not guess synthetic accounts from names, email patterns or low activity. Show known excluded/unresolved counts |

## Deferred possibilities, recorded for completeness

| ID | Idea | Why deferred / trigger |
|---|---|---|
| D01 | Topic/learning-objective heatmap across classes | Requires a validated mapping beyond deck titles; no automatic AI concept labels in this build |
| D02 | Matched longitudinal learning-gain estimate | Needs defensible measures, comparator and sample support; basic trend chart is R20 |
| D03 | Predictive risk/health score | No validated model, thresholds, opportunity or outcome labels |
| D04 | Automatic student messages/interventions | Requires professor-selected workflow and explicit authorization for communication |
| D05 | Attendance or expected-participation overlay | Classroom attendance/invitation/scheduled opportunity data absent; non-use is not inferred absence |
| D06 | New report caching infrastructure/schema or background model jobs | Existing JSON report fields/mechanism should suffice initially; propose separately if proven necessary |
| D07 | Live realtime updates and notifications | Refresh scope/timestamp is enough for after-class review initially |
| D08 | New chart library, font system, motion package or global theme rewrite | Existing SVG/CSS/React stack sufficient; dependencies need user approval |
| D09 | Treatment-effect analysis or experiment redesign | Separate research decision; this dashboard preserves settings/history and reports descriptively |
| D10 | Repair historical data or rewrite leaderboard scoring | Outside instructor analytics scope; findings are logged separately |

## Wording replacements

- Student Performance / Class Performance Analytics → **Course review**.
- Enrolled Roster → **Rostered students**.
- Active Learners → **Students who participated** with selected interval and definition.
- Participation & Engagement Funnel → **How much of the class has participated?**
- Mastery Frequency Distribution (5-Tier) → **How are student results distributed?**
- Initial Facility → **Correct on first response**, with n/N and task format.
- Curricular Misconception Radar → **Questions to review**.
- Distractor Signal / Misconception Trap → **Most-selected wrong option**; show ties.
- Section Dynamics & Live Timer Contrast → **Section summary**; research history in detail.
- Individual Student Gradebook → **Student activity**.
- Generate Cohort Report → **Preview report for this view** before the existing generation action.
- Export CSV Gradebook → **Export activity data**.
- Game Sessions / Boards solved → specific **Started**, **Solved**, **Ended unsolved**, **Expired**, or **Board endings**, as supported by the game.

## Presentation pattern for every chart

**Question heading → actual measure and scope → clear graph → one factual annotation → drill-down.**

Examples: participation composition; time trend of unique interacting students; histogram of student first-response accuracy; deck first-response bars; option-choice bars; game-specific outcomes. Share axis scales where comparison is intended. Percentages use 0–100 unless a visibly disclosed alternative is necessary. Distinguish observation volume from educational interpretation. No chart earns its place merely by being available.
