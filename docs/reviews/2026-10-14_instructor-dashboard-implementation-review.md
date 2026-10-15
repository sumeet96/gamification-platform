# Gemini instructor dashboard implementation review

14 October 2026. User request: “how does the implemented code look? it has been completed by gemini 3.8 flash”. Scope: review the current local implementation against `docs/instructor-dashboard-redesign/`; no product repairs or release actions.

## Verdict

**Not ready for acceptance as a completed, reliable instructor dashboard.** The interface is a useful improvement, but its metric scope, game outcome interpretation, report snapshot and several narrative claims remain incorrect. Passing tests/types did not establish the claimed R01–R29 completion.

Reviewed current untracked performance/report code on `feat/instructor-performance-and-release-lifecycle`, HEAD `68a6639`. The implementation is not in a committed diff; this is a review of the working files, not a claim that every issue was newly introduced by the redesign. Two independent read-only agents audited the metrics and report/security surfaces. The parent ran the full test/type gates, inspected the actual local dashboard in Chrome and performed aggregate-only SELECT checks against the configured database's recorded verification course (12). No application source was changed, student events created, report generated, model called, migration applied, or production deployment performed. Verification harnesses/logs and this review are the only review outputs.

## Verified positive changes

- The side-effecting section-settings INSERT was removed from the reporting getter.
- Course/instructor ownership checks remain in the reviewed reads, export, generation and report retrieval paths. Independent source review found no cross-course authorization bypass in this surface.
- Participation composition bars, a selected-question list with readable answer bars, a trend panel, student details and a report-preview tab were added.
- Raw event points were renamed Recorded Game Points in the CSV.
- Direct student names/rolls are omitted from optional model payloads, and report text retains HTML escaping.
- No new dependencies were added for this design.
- Parent reran `npm test`: **1067 pass / 0 fail / 0 skipped**, exit 0. Parent reran `npx tsc --noEmit`: exit 0, empty diagnostic log.

## Blocking findings

### F01 — P1: declared first/repeat/all scope does not control the learning measures

`lib/instructor/student-performance.ts:64–85, 309–395, 477–480` count and average all `question_answered` events. They do not apply the selected attempt basis or restrict the primary learning measure to a compatible format. Match emits such events per pair; Choose Word also emits them. `attemptBasis` is used only in an option-distribution branch at line 215. `releaseId` and `gameType` never constrain any query.

Observed in the actual browser: first, repeat and all URL views each show 202 answers and 24% correct, while the scope label changes between First recorded response, Repeat attempts only and All attempts. Read-only data check in the same course:

| Format | All responses | First responses | Repeats | First correct |
|---|---:|---:|---:|---:|
| Choose Word terms | 39 | 19 | 20 | 9 |
| Match pairs | 132 | 132 | 0 | 13 |
| Quiz Normal MCQs | 1 | 1 | 0 | 0 |
| Quiz Rapid MCQs | 30 | 29 | 1 | 12 |

Thus the recorded first Quiz MCQ result is **12/30 = 40%**, whereas the overview uses all 202 mixed-format responses for 24%. The compact total-answer card may be useful activity context if explicitly separated, but it cannot substitute for the selected learning measure and must not feed a first-response histogram.

Required repair: create one canonical scoped eligible-response relation, distinguish activity context from compatible learning evidence, and use that relation consistently for rates, distribution, item detail, students, export and report. Relevant IDs: R02, R03, R04, R08, R11, R21, R25.

### F02 — P1: game outcomes fabricate successes and activity counts

`student-performance.ts:404–445` treats `terminal_reason='submitted'` as solved. Match uses submitted for normal submission regardless of board correctness; the authoritative completion event contains the result. Expiry can overlap solved/unsolved categories. All endings are filtered by `opened_at`, not `terminal_at`, so ending-in-period semantics are incorrect. Open outcomes are absent.

Observed in course 12: Match has 22 starts, and the dashboard calls 9 boards solved. **Seven of those submitted boards have `board_complete.is_correct=false`**; two expiry records are also counted as solved. The UI shows 202 starts/48 solved under The Quiz even though only 31 responses are Quiz MCQs, while Choose Word is shown as 0 despite 39 recorded responses. Every row is marked available without consulting release readiness.

Required repair: separate item responses from round starts and game-specific terminal outcomes; determine Match success from the authoritative completion result; make outcome categories non-overlapping or explicitly label overlapping dimensions; distinguish started-in-period from ended-in-period; show unavailable/unknown rather than invented zero. Relevant IDs: R07, R15, R16, C04.

### F03 — P1: the report preview is not a frozen evidence snapshot

`performance-view.tsx:222–251` sends only period/basis plus section to generation. `report-actions.ts:23–30` reparses a scope with a new timestamp; `report-generator.ts:125` queries again. `getCoursePerformanceData` never applies `scope.asOf` to its reads and merely returns it at line 518. Release/game scope is dropped. Preview UI at `report-preview-panel.tsx:145–149` shows the browser's current time rather than the evidence bound.

Scenario: preview at T1, new student response at T2, save at T3. The saved result includes T2 even though the professor reviewed the T1 evidence, and its metadata claims an as-of that did not constrain the query. Independent SELECTs also do not constitute a transactional frozen snapshot.

Required repair: preserve the server-derived evidence actually reviewed, or visibly refresh it before saving. Validate/apply a real upper bound throughout and keep observation interval, evidence as-of, version and generated-at separate. Persist/render that provenance. Relevant IDs: R02, R22, R26.

### F04 — P1: first-response option populations still contradict headlines

Item headlines remain first-only at `student-performance.ts:128–204`. At lines 215–253, all uses all selections; repeat follows the first branch (`rnk=1`). An item with repeats but no first response in the window is omitted entirely. Missing selections are removed before ranking, so a later selected response can become the first option response despite an earlier missing choice. Invalid option indices enter the percentage denominator but have no visible category. Null correctness becomes incorrect without an explicit unscored policy.

Example: one student chooses wrong on their first answer and correct on a retry. All view can still show a 0% first headline with a correct option bar; repeat view shows the first wrong choice. With missing/invalid choices, visible bar counts need not sum to the headline or displayed denominator.

Required repair: derive headline, rank, option counts and special categories from identical eligible rows; implement repeat explicitly. Relevant IDs: R03–R06, R14.

### F05 — P1: automated endings are presented as human participation and recency

The participation summary counts answers/board endings only (`student-performance.ts:64–77`), missing open attempts with human progress while including cron expiry. `lastActiveAt=max(any event.created_at)` at lines 309–324 can show automation as recent human gameplay. The daily trend counts any event and insertion time at lines 449–465.

The client has a separate inconsistency: its Played filter (`performance-view.tsx:129–137`) tests answers or **solved** board count, while the chart counts all board endings. A student with only an unsolved/expired ending can be included in the bar but absent from its student drill-down. Student solved-board count at getter line 316 also omits normal Match events, whose event terminal_reason is null.

Required repair: keep starts/human moves, endings and automation separate; use the same participant IDs for the bar and drill-down; preserve the last accepted human timestamp or explicit uncertainty. Relevant IDs: R07, R10, R16, R17, R20.

### F06 — P1: unsupported narratives remain in active components and reports

The histogram actually rendered by the new view is the old component. `accuracy-histogram-chart.tsx:70–83` still produces “high mastery consensus,” “high-mastery performers,” and “balanced bell dispersion.” A class of all zeros can still be called high mastery consensus. The browser screenshot shows “Cohort mastery shows balanced bell dispersion…” above the newly added statistics disclosure.

The fallback report still claims an empty review list can mean all items exceeded 75% (`report-narrative.ts:526–528, 617–619`). Student templates infer persistence/comfortable performance from retry counts and foundational gaps/readiness from arbitrary percentages (`:730–759, 827–833`). A zero-attempt student receives a gap judgement because no evidence is encoded as 0%. Old timed-session/course-specific advice remains. These claims contradict the implementation log's R23 completion statement. Some old wording in unused chart files is not itself an active UI finding; the cited histogram and report builders are active paths.

Required repair: observable counts plus appropriate limitations; no evidence distinct from zero correctness; recommendations linked to actual question/source evidence; remove diagnostic shape/trait/threshold claims. Relevant IDs: R06, R11, R12, R18, R23.

## Other actionable defects and incomplete requirements

### F07 — P2: after-class controls and histogram drill-down are missing

The global filter area at `performance-view.tsx:309–352` provides section and attempt basis only. There are **zero date/datetime controls** in the actual browser, and no source/release/game selector despite the logged claims. Date filtering is accessible only by manually editing URLs. Histogram state exists at line 79, but its setter is only called to clear it at line 218; the histogram receives no click callback and contains no clickable bin controls.

Required repair: explicit IST period controls and supported refinements, with visible validation and URL persistence; wire histogram selections to actual student rows and an accessible clear action. R02/R09/R11/R17 are incomplete.

### F08 — P2: scope validation and period boundaries are not the specified contract

`reporting-scope.ts:27–97` silently discards invalid dates, swaps reversed intervals, defaults invalid basis to first, accepts arbitrary section/release/game values and future asOf, and does not verify course membership. Date-only JavaScript parsing starts at UTC rather than IST. SQL uses inclusive `<= to` instead of `[from,to)`. The query-string builder at lines 103–111 drops asOf; the client also loses release/game filters when changing section/basis or exporting.

Repair: validate after ownership using actual supported course values, surface errors, use explicit IST boundaries and retain one shared scope. Independent pure probes verified silent coercion/arbitrary values. R02/R21/R25 remain partial.

### F09 — P2: first definition, raw rates and missing-data semantics disagree

Item first ranking uses canonical timestamp then ID; student first query (`student-performance.ts:326–340`) orders only by ID. Period filters use created_at rather than the ranked canonical timestamp. Empty rates/summaries are 0 throughout the model, so CSV/report cannot distinguish no evidence. Student rates are rounded before histogram aggregation (`:387,477`); 10/49=20.408% becomes 20% and the wrong bin. Bin labels still say 21–40 despite the helper accepting 20.1%.

Repair: shared canonical ranking and timestamp semantics; raw counts/fractions; nullable no-evidence rates; continuous bin labels. R03/R06/R11 incomplete.

### F10 — P2: timer/section display invents configuration and mislabels comparisons

Missing settings default from section names (`student-performance.ts:91,352`). `computeSectionComparison` can label Section B untimed when both sections are actually time-tight via its name fallback (`student-performance-stats.ts:271`). A pure helper probe reproduced that result. `sectionRows` ignores selected section; historical totals are paired with current settings; the chart retains Timed Arm / 45s and treatment-dynamics framing. Connections' timer does not define every game's limit.

Repair: unknown stays unknown; actual current settings separated from historical recorded exposure; descriptive sections without invented opposing arms. R08/R18 partial.

### F11 — P2: chart clarity goals remain only partially implemented

Histogram keeps rainbow performance tiers, mean/median lines, an IQR zone, permanently visible Greek-letter statistic chips and unsupported annotation, then adds another disclosure below. Its sample label uses all active students rather than histogram eligible student n (`performance-view.tsx:473`). Fixed viewBox/10px labels shrink at mobile sizes. The trend has no quantitative y-axis, values require hover, and only active dates occupy equal-width slots, compressing gaps (e.g. Oct 8 to Oct 12). Student row actions/sort headers and drawer need proper keyboard/dialog semantics.

Repair: simplified distribution with count/units/n and factual annotation; statistics behind one disclosure; real calendar buckets/known gaps and accessible values; responsive label size and keyboard/touch drill-down. R11/R12/R19/R20 partial. The layout is visually better, but the original readability problem is not fully resolved.

### F12 — P2: CSV and saved report provenance are incomplete

CSV (`export/route.ts:42–59`) serializes no-evidence rates as 0, maps every non-time-tight arm to Untimed, and carries no scope/version/asOf metadata or raw correct/total counts. `csv-export.ts:7–20` omits CR/LF formula prefixes despite its documented CR defense; pure probes confirmed the omission. The existing helper predates this redesign, but R25 claimed the export safeguards complete. Saved HTML renders only Generated, not observation interval/basis/asOf/version (`report-narrative.ts:1127–1132`); JSON metadata is not shown by retrieval.

Repair: honest Unknown/null values with raw denominators, scope/version metadata, complete string defenses and visible historical provenance. R25/R26 partial.

### F13 — P2: invisible exclusions and rounded ties reduce interpretability

Current-roster joins discard out-of-roster/unattributed activity without an excluded/unresolved count. Participation clamps discrepancies away. Wrong-option ties compare rounded percentages, so 101/1000 and 100/1000 can falsely tie at 10%. Fix with explicit excluded populations and raw-count tie maxima. R05/R06/R10/C05 incomplete.

## Verification evidence and its limits

- Full suite: `spike-data/2026-10-14-dashboard-review-tests.log`, 1067/1067 pass, exit 0.
- Types: `spike-data/2026-10-14-dashboard-review-types.log`, exit 0.
- Independent report auditor: 55/55 focused tests pass; source review, scope and CSV pure probes; no browser/DB writes/provider calls.
- Independent metric auditor: complete query/helper/schema/finalizer read, same-arm/scope/bin pure probes; no live getter execution.
- Browser harness: `spike-data/2026-10-14-dashboard-review-browser.mjs`; report JSON and desktop/mobile screenshots of the actual local Course 12 dashboard. First/repeat/all direct URL reads and repeat CSV return 200; each learning overview retains 202/24%. Initial attempt to run a second dev server found the user's existing server; it was preserved/reused. Initial browser runtime required using installed Chrome rather than downloading a browser.
- Browser control checks are bounded. The attempt-basis SPA change did not navigate in a timed attempt, and participation/report tabs did not confirm the expected state even with explicit render waits. Console inspection found repeated local development HMR WebSocket handshake failures; direct URL GETs worked, with no HTTP asset errors or uncaught page errors. The interaction cause remains unresolved, so these failed clicks are not promoted to product-defect findings. Histogram's missing callback is independently source-confirmed. No Generate/Save action was clicked, to keep the review free of DB writes/model calls. Mobile document width was 390px at a 390px viewport.
- Read-only aggregate probe: `spike-data/2026-10-14-dashboard-review-data.mjs` and `.json`; no names, rolls, cookies or credentials written to evidence. Reports table is present in the configured database. Its absence from canonical schema.sql is a pre-existing fresh-schema parity issue, not evidence that this live table is missing.
- The implementation log references `scratch/browser-performance-walkthrough.mjs`, but that file/directory is absent. Existing screenshots were inspected as supplemental evidence, not treated as reproducible proof of all logged scenarios.

The test suite's “behavioral” name is misleading for its critical scenarios: `reporting-scope-behavioral.test.ts:50` constructs already-correct student rows; `:157–198` checks source phrases for terminal/scoping/first-order behavior; `:200–224` constructs a coherent option object rather than testing query reconciliation. Several narrative tests explicitly assert the prohibited ≥75%/persistence/gap conclusions. Rewrite these protections around actual query results and meaningful controls before declaring semantic completion.

## Required next pass

Preserve the new layout. Correct F01–F06 first, then F07–F13; update R01–R29 completion statuses honestly. Add executed query fixtures (mocked SQL capture plus result semantics, or isolated read-only/rollback-controlled DB tests under the repo's policy), canonical first/repeat/all controls, per-game outcome cases, no-evidence reports and real preview/save snapshot verification in an isolated environment. Repeat affected tests/types/browser journeys and independent review. Do not repair events/scoring, change the experiment, add dependencies or deploy as part of these repairs.

Suggested follow-up instruction for the implementing agent:

```text
Read docs/reviews/2026-10-14_instructor-dashboard-implementation-review.md fully, then the controlling docs/instructor-dashboard-redesign package. Repair F01–F13 in the existing local dashboard implementation, starting with scoped response populations, game-specific outcomes and report snapshot consistency. Preserve the useful new UI and all unrelated work. Replace the false-assurance tests with meaningful query/result controls and update implementation-log.md with actual evidence and unfinished IDs. Verify with relevant tests, TypeScript, independent review and real browser journeys; do not mutate production, migrate, deploy, commit or push. Do not claim completion until the required semantics and UI paths are exercised.
```
