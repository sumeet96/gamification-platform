# Instructor dashboard: adversarial review and proposed redesign

13 October 2026. Status: design proposal and source review; application unchanged.

## User objective

The user asked for a devil's-advocate review of the new professor dashboard and external examples/best practices. They clarified the primary moment: **“After class: review progress and reports.”** Design for a technically comfortable professor who needs a fast, correct interpretation, then access to the underlying evidence.

Reviewed the three supplied screenshots, the current uncommitted performance dashboard, its query/statistical helpers, and report generation paths. Read current checkpoint, relevant project-map entries, latest decisions, HANDOFF §80, and the 10 October supervisor transcript. An independent design-challenger provided an unanchored assessment followed by a source review. No production queries, report generation, database mutations, deployments, or application tests were performed in this review. Prior passing test counts are historical claims, not checks repeated here.

## Recommendation

Build a course review interface around **participation, observed responses, follow-up, and a report of the selected view**. Keep the existing dark visual language. Replace inflated labels and unsupported interpretations before adding more charts. Separate course activity from learning evidence and from content quality. Do not introduce a composite “course health” score.

The current screen cannot establish after-class progress: its queries are course-lifetime totals without a class/date window. A changing aggregate can reflect different students, items, retries, or game formats. Do not add an improvement arrow until the comparison is defined and computable.

## Findings, in priority order

1. **Mixed attempt populations inside question cards.** `lib/instructor/student-performance.ts:109–136` computes first attempts; the distribution query at 175–187 counts every selection including retries. `distractor-breakdown-chart.tsx:88–90` calls the resulting percentage a percentage of learners. A 0% first-attempt headline beside a 25% correct segment is therefore possible. Default all parts of a card to the same first-attempt population; offer retries as a separate, explicitly labelled view. Always retain counts and denominator.
2. **Ranking is presented as diagnosis.** Items become eligible with two first attempts, then the lowest six are selected regardless of an absolute problem criterion. The UI calls them “flagged,” and any positive wrong-option share can become a “Misconception Trap.” Ties pick the first encountered wrong option. This does not establish a dominant distractor or a class misconception. Use “Questions to review”; expose tied selections and sparse evidence. Preserve access to sparse items instead of hiding them behind a supposedly safe rejection gate.
3. **Mastery claims exceed the measures.** The histogram is a distribution of rounded student answer-accuracy percentages among those with answers, not a calibrated mastery measure. Its narrative (`accuracy-histogram-chart.tsx:70–83`) can call a narrow distribution “high mastery consensus” even when everyone scores zero; a mean/median relationship does not establish a bell-shaped distribution or a high-mastery top quartile. Remove these diagnostic templates. Label the actual measure and observation count.
4. **The two class averages mean different things.** The top 34% weights answers equally; the histogram's 21.9% weights answering students equally. The latter also excludes students who only have board outcomes, while participation includes them. Explain populations/weighting in detail and choose one clearly defined measure for each purpose. Neither should be called class mastery.
5. **Lifetime activity and terminal records are mislabeled.** “Active” has no recent-time cutoff and counts question answers or board terminal events. “Game sessions / boards solved” counts every `board_complete`, while the student row separately filters `terminal_reason='solved'` (`student-performance.ts:41–47,234`). The screenshot's 28 cannot be assumed to mean 28 solved boards. Separate started, solved, ended unsolved, expired, and still-open where those facts are available; do not silently treat missing events as zero or define a session from a terminal event.
6. **Section reports are not actually scoped to that section.** `report-generator.ts:115–137` loads whole-course data and carries `sectionFilter` as metadata. Whole-course totals populate report cards; the deterministic generator at `report-narrative.ts:494` changes the target label but retains the same data. A report must use the same server-side scope as the displayed view. A title containing Section A is not filtering.
7. **Report language makes unsupported student diagnoses.** Both prompts and deterministic templates request/assert mastery, grit, learning velocity, cognitive friction, and revision prescriptions without the necessary evidence. The fallback also treats an empty challenging-item list as all items exceeding 75% facility (`report-narrative.ts:519–528,612`). No eligible items can instead mean no data. Supply explicit evidence states, counts, scope, and item provenance; permit “not enough evidence.” Keep observation, possible explanation, and suggested follow-up distinct. Review hard-coded curricular recommendations before reusing report templates.
8. **Opening analytics can mutate course configuration.** `student-performance.ts:57–65` inserts missing section timer settings. A reporting read should not initialize treatment configuration. Remove this write in a scoped implementation after verifying where initialization belongs. This review did not open the live analytics route or execute its getter.
9. **Timer framing can misattribute historical evidence.** The section aggregation labels lifetime events with current settings. Current settings can change. The latest decision explicitly supersedes individual assignment with section controls, although AGENTS.md still contains the earlier text. Show sections descriptively; event-time timer analysis belongs in details and must use recorded historical exposure. Do not claim a causal timer effect or change the study design in this task.
10. **The first screen spends too much attention on explanation of charts.** Repeated large rounded containers, a large empty participation panel, four equally loud metric colors, Greek letters/IQR/SD, and six expanded question cards bury the student view. Truncated questions hide precisely the context needed for judgement. Compress the overview; expand one question on demand with full wording, answer key, source and relevant counts.
11. **Student data is framed as a gradebook without an established grading contract.** Status means account claim, not learning status; points are derived from the event sum despite the `snapshotPoints` name. Use “Student activity” and “View details.” Keep game points secondary and verify leaderboard semantics before promising leaderboard equivalence. Avoid tiny percentile labels, arbitrary mastery colors, and ranking students with materially different exposure.
12. **Page/filter/report consistency is missing.** The existing section filter affects only the roster table. Date, release and game scope are absent. Define a shared scope for summary, detail, export and report, showing any explicitly different context metrics such as lifetime onboarding status.

## Proposed information architecture

### Course review: main view

- Header: course; selected section; explicit date/time range in IST; last refresh. Use an explicit custom interval or week initially. Offer a named class session only if class start/end data exists. Never assume a server game session equals a teaching session.
- Scope: content release and activity format in a compact refinement area. Current account/roster status must be identified as current context, not reconstructed historical status without evidence.
- Lead with a literal observation: “X of Y students recorded gameplay in this period.” Denominator is selected roster/enrollment scope; do not imply these students attended class or were invited.
- Compact evidence strip: participating students; question responses with eligible game scope; game outcomes by meaningful units. No fabricated universal completion percentage across six games.
- Two adjacent sections: participation/follow-up facts and questions worth inspecting. Counts and sufficient context precede percentages.
- A short progress panel only when comparable observations exist. Otherwise explain that this period provides a baseline or lacks a valid comparison. Same-item retries are practice outcomes; they are not automatically learning gain.
- Report action: **Preview report for this view**. Report/export inherit filters and record the observation window and generation timestamp separately.

### Question review

Rows show source/deck or validated topic, readable stem, students answering, first-attempt correct n/N, most-selected wrong option n/N, and an evidence qualifier. Start with source/deck grouping already present; do not invent a topic taxonomy or AI concept labels. Sorting/filtering is a review aid, not an automatic defect or misconception label.

Expand one row for the full question/options, answer key, source link/page when verified, horizontal bars for options on a common baseline, omissions/timeouts separately, game mode, and first-attempt/retry scope. Identify ties. A small sample remains visible as “Early responses.” No unvalidated universal minimum n is asserted in this proposal.

### Students

Default columns: student and roll, section, latest eligible gameplay, distinct items answered, first-attempt correct n/N within the applicable format, and view details. Add board outcomes separately where relevant. Keep claim state as an onboarding filter, not a learning assessment. Filters distinguish no account linked, joined without recorded gameplay, activity outside the selected period, and recorded gameplay. No “at risk” or “struggling” badge inferred solely from inactivity or one incorrect response.

### Details and reports

Detailed distribution, per-game outcomes, descriptive section comparison, definitions, and research telemetry remain reachable without occupying the first screen. Report structure: scope/coverage; participation; observed response patterns; limitations; suggested follow-up linked to evidence. Deterministic facts first. Optional generated commentary must not invent traits, concepts, teaching effectiveness or causal treatment effects.

## Metric contract to settle before wiring the redesign

- One server-owned filter object shared by overview, items, students, CSV and report: course, section, interval, release, game/mode, attempt policy. Preserve course ownership checks.
- Distinguish lifetime account state from within-period events. Explicitly state who is included in the denominator and how students outside the current roster are handled; no clamping away discrepancies.
- Define eligible gameplay events and timestamp semantics. A started-only board must not be described as never played; automated expiry must not falsely imply recent student activity. Preserve actual event/attempt timing.
- Define first attempts before applying the reporting interval; otherwise a retry after the boundary becomes a false first attempt. Use a deterministic tie-break. Establish whether normal/rapid modes share first exposure to an item and disclose the chosen policy; do not silently reset first exposure per period or release.
- Keep first-attempt correct numerator and denominator as raw counts; null/no answer, timeout and invalid option are explicit categories with documented inclusion rules. Zero observed correctness is distinct from no observations.
- Count distinct board attempts and terminal outcomes; link delayed outcomes to starts when computing completion among starters. Label completed-in-period separately if that simpler measure is used.
- Do not pool accuracy across incompatible question/board units. Repeated opportunities and different content difficulty limit raw student comparisons.
- “Change” requires a defined comparator, comparable item/game exposure, and explicit cohort/sample support. Add a matched comparison only when it earns its interpretation; a within-item retry change is not a causal learning estimate.
- Reports store the exact aggregate evidence/filter snapshot and definitions/version used; revisiting a report must not silently rewrite its meaning.

## Suggested implementation sequence

### Chart emphasis clarified after user feedback

The user pointed out that the first exploration removed too much of the clarity supplied by visual graphs. The revised direction gives charts the primary overview role: a participation composition bar; a simplified student response-accuracy histogram with n/counts; and option-aligned answer-choice bars. Titles ask the professor's question, and annotations describe observable patterns. Counts, definitions and sparse-evidence qualifiers remain visible. The histogram remains useful as a distribution of response performance; it must not be called mastery. A participation trend and per-deck first-attempt chart are next candidates once selected-period/source aggregates exist. No invented time-series values or source-level rates are included in the revised exploration.

1. Correct scope/denominators and remove unsupported wording from dashboard and reports. Repair reporting writes and section-report scoping with appropriate independent review. Preserve event data, scoring and assignment.
2. Implement the compact overview, question disclosure, student activity view, shared filters, and deterministic report preview using the existing stack/dependencies.
3. Add period comparisons only after defining eligible comparable evidence. Defer risk prediction, concept taxonomy, predictive alerts, and extra charts.

Acceptance checks should use meaningful fixtures: empty course; joined/no activity; started-only and expired boards; solved and unsolved outcomes; first answer before the interval and retry inside it; tied wrong options; different section populations; timer change; same scoped counts in dashboard, CSV and report. Include a trivially valid control before rejection cases. Run relevant tests/types, independent review for any sensitive changes, and a real browser walkthrough before claiming implementation complete.

## Local evaluation with the professor

Show the existing screen and prototype with the same data and counterbalance order if comparing them. Ask: Which period/section is this? How many students does the evidence represent? Does the question warrant discussion or more evidence? Which students would you inspect? What will the report contain? Record interpretation errors, time to answer, and confidence. The success target is faster correct judgement without overstating the evidence, not more time on the dashboard. No evaluation has been conducted yet.

## Evidence and limitations

External sources and their limits: [source notes](../literature/2026-10-13_instructor-dashboard-design.md). Design recommendations are proposals, not settled project decisions. The preview uses aggregate values from the supplied screenshots and explicitly labels them all recorded activity; it does not invent an after-class time slice, student-level data, first-attempt counts, or progress comparisons. Browser verification of that preview does not verify the production app.

Preview verification: rendered locally with the visualization wrapper; inspected the desktop overview in the in-app browser; exercised question detail, report preview, return to overview, and accuracy-definition disclosure. Inspected the stacked layout at a 390px viewport and corrected cramped metric spacing. JavaScript parsed successfully with Node's `vm.Script`. No production app or database path was exercised.
