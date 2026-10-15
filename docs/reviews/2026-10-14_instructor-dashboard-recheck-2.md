# Instructor dashboard — second updated-package recheck

14 October 2026. Latest user request: “check now.” This review follows the Q01–Q09 repair pass and the new Apply/Reset filter UI. It reviews current working files, including untracked dashboard/report files, on `feat/instructor-performance-and-release-lifecycle`, rather than treating HEAD alone as the package.

## Verdict

**The default overview is substantially improved and now reproduces the expected Quiz result. Filtered evidence and saved reports are still not ready for acceptance.** Preserve the present layout and the repairs listed below. The next pass should resolve the inconsistent production query populations and report consumers rather than redesigning the page again.

The parent ran tests, TypeScript, actual local Chrome journeys and aggregate-only database SELECTs. Independent read-only metric and report/security audits reviewed the current source. No application code, data, report records, model calls, dependencies, migrations, commits, pushes or deployments were changed by this review. Only review documents and dedicated verification artifacts were written.

## Correction to the preceding review

The preceding Q06 review stated that section assignment itself contradicted the approved experiment. **That specific rationale is retracted.** `DECISIONS.md:700–710` explicitly supersedes individual assignment with section timer controls on 10 October, supported by the verbatim supervisor exchange in `docs/meeting/2026-10-10_supervisor-section-timer-decision.md`. The older AGENTS/open-question description disagrees with that newer decision and the implementation. This review does not change the exposure design.

The remaining dashboard requirement is to separate **current configuration** from **historical observed exposure**, and to avoid presenting descriptive section differences as causal timer effects. This is independent of whether assignment is per section or per student.

## Verified improvements

- **Default first Quiz view: 30 evaluated responses, 12 correct, 40%; histogram n=2.** Repeat-only: 1 response, 0%. All attempts: 31 responses, 39%. Actual writer values now reach the overview and section queries. The log's phrase “31 answers, 40%” mixes the first and all denominators; the verified values above are the correct distinction.
- Board issuance/session/round pseudo-events are excluded from human participation. The current human-interaction predicate produces **5/10 represented students** in Course 12, and the participation drill-down returns **5 of 10 matching**.
- Default table, histogram/percentile eligibility and preview use nullable rates. Under Connections, the primary learning card says **No eligible responses**, histogram n=0, and the preview shows a dash. This does not establish that every nullable consumer is repaired; see T03.
- The outer section query now applies the exact section filter, removing fabricated zero rows for other sections.
- Match terminal classification remains sound: **22 starts, 2 solved, 18 unsolved, 2 expired**. Item-game cards now say Responses/Correct/Incorrect/Accuracy instead of pretending answers are starts and solved boards.
- Filter edits remain pending until **Apply Filter**. Apply and Reset were exercised successfully. Participation selection, keyboard histogram selection, and the preview tab work.
- The actual Last 7 days interval is **8–14 October inclusive**, seven IST dates. The one-day scope label is corrected. Impossible dates are rejected by the pure date helper/validator, although production callers still bypass validation.
- Current timer badges no longer claim every game has a 45-second limit. Direct model prompts now explicitly prohibit psychological/causal interpretations. Empty student fallback gauges and the hard-coded cohort median were removed.
- CSV metadata CR/LF sanitization closes the previously reproduced new-formula-row path. CSV first-response N/A now tests the nullable first-response value. As-of future clamping uses actual server time, and metric version is no longer overridden by the client.
- The duplicate statistics disclosure was removed. The actual page has no document overflow at a 390px viewport.
- **Tests: 1,111 passed, 0 failed, 0 skipped. TypeScript: exit 0.** These checks do not exercise all production query/report seams.

## Remaining acceptance findings

### T01 — P1: mode-specific summary, item, student and export populations disagree

Summary/section CTEs carry `game_type` and apply `quiz-normal`/`quiz-rapid` after lifetime ranking (`lib/instructor/student-performance.ts:103–162,177–241`). Item, option and student CTEs omit the equivalent post-rank filter (`:268–318,355–408,483–544`). The mode-specific repairs therefore stop partway through the getter.

**Actual browser/CSV evidence:** `gameType=quiz-normal` shows **1 response, 0%** in the summary, while its histogram has **n=2** and its CSV student rows sum to **30 evaluated, 12 correct**. The CSV explicitly labels the format quiz-normal. Reports consume these inconsistent student/item results.

Reproduction control: a student first answers an item in normal mode, then retries in rapid. Rapid/first must exclude that item everywhere. Summary does so; item/student paths can retain the normal first response.

**Repair:** use one production eligible/ranked/scoped response definition for every learning surface. Preserve lifetime rank before exact mode/date filtering. Explicitly map verified telemetry values; `startsWith('quiz')`/`LIKE 'quiz%'` currently also admit unknown modes (`:47,122–124`). Add an executed production query/result control that reconciles summary totals with student and item totals. Q01/R03/R04/R11/R14/R21 remain partial.

### T02 — P1: Generate/Save still requeries instead of preserving reviewed evidence

Actions now correctly clamp as-of and pin version, but generators still call the getter again (`report-generator.ts:118–129,283–295`). There is no stored reviewed preview, evidence hash comparison, or explicit refresh/re-preview workflow. Mutable roster/configuration/source/release data and backfilled events can change a later query despite the retained event as-of bound. Several independent reads are not one consistent snapshot. Gemini sections may be generated after the evidence preview.

**Repair:** preserve the server-derived evidence reviewed by the instructor, or detect changed evidence and display an explicit refreshed preview before saving. Authenticate server-owned scope/version/as-of. A signed scope alone does not freeze mutable evidence. Verify preview→change→save in an isolated environment. The clamp/version repair is real; Q05/R22 is still materially incomplete. No live save/model call was performed by this review.

### T03 — P1: nullable values still leak as `null%` and fabricated comparisons

The drawer gates scoped accuracy on **raw all-game attempts** (`performance-view.tsx:1095–1105`). In the browser, selecting Connections then opening a student with raw answers rendered **two literal `null%` values**, despite the main page correctly saying No eligible responses.

Saved report metric cards interpolate nullable course/student percentages (`report-generator.ts:219–224,371–376`). Fallback cohort sections interpolate null accuracy/distribution measures (`report-narrative.ts:676–677,708–714`); repeat-only student recommendations/benchmarks can interpolate null first-response accuracy (`:856–880`). Independent pure probes reproduced these strings. The embedded report histogram separately converts null spread statistics to zero.

Section comparison computes a difference after replacing absent rates with zero (`student-performance-stats.ts:316–325`); the chart independently displays a zero delta when no comparison exists (`section-comparison-bar-chart.tsx:43–69`). The report fallback similarly calculates a fake numeric delta (`report-narrative.ts:574–605`).

**Repair:** format nullable values consistently at the drawer, generator and HTML-render seams. Gate each rate/gauge/delta/recommendation on its own eligible denominator. Preserve real 0% when n>0; show N/A and omit comparisons when evidence is absent. Expose raw first-response numerator/denominator. Add generator/render controls, not only helper tests. Q04/R06/R23/R25 remain partial.

### T04 — P1: non-Quiz question review reuses incompatible MCQ fields

The query now selects term_definition for non-Quiz formats but reads `stem`, `options`, and `answer` (`student-performance.ts:329–349`). Term items use `term`, `clue`, `variants`, and `distractors` (`db/schema.sql:353–363`). Choose Word stores `submitted_text` and leaves `selected_option` null (`schema.sql:3057–3068`); Match uses per-pair submitted text (`app/api/match/submit/route.ts:73–78`).

Consequently, selecting these formats can populate blank stems, empty correct answers, zero option bars and “unselected” counts for submitted answers. Connections/Crossword also do not support this item-response model merely because a game filter exists.

**Repair:** provide writer-compatible, separately labelled measures for supported formats, or clearly mark Quiz option review as unavailable for them. Do not classify recorded term submissions as missing MCQ choices. This is source/schema-confirmed; a dedicated non-Quiz question-detail journey was not exercised in the parent browser run.

### T05 — P1: declared global scope and game outcome scope still differ

Raw activity, board outcomes, board event counts, item-game totals and daily trend omit game/release refinements (`student-performance.ts:65–98,546–587,667–759,887–914`). Item-game totals also ignore response basis. The default first view's learning card shows **30/40%**, while its Quiz game card shows **31/39%** under the same banner. These are useful separate measures only if their populations are explicitly labelled. Selecting Connections leaves all-game activity/outcomes in place. Release attribution is not reconstructed for board attempts or marked unknown.

Student table Questions/Unique/Retry values also describe broader raw activity, whereas Accuracy describes the selected learning basis. The default screenshot contains rows with dozens of raw questions but no eligible Quiz rate; the displayed denominator should not suggest otherwise. Section “Participation” counts eligible Quiz responders rather than the genuine human participants used by the main participation chart.

**Repair:** apply scope where the contract promises it, and clearly label wider activity context and item all-attempt totals where intentionally retained. Do not force first/repeat semantics onto board actions; define board-specific scope separately. Add verified release attribution or an explicit unknown category. Expose open-at-as-of boards and distinguish starts-in-period from endings-in-period. Q03/R02/R07/R15/R16/R21 remain partial.

### T06 — P1: unscored headline/choice denominators still fail to reconcile

Item headlines now exclude null correctness (`student-performance.ts:319–327`), but options group all scoped response rows (`:396–408`) and use all rows in their denominator (`:428–433`). One scored correct response plus one unscored selected response produces n=1/100% in the headline and a denominator of two in the choice shares. Item-game totals also count null correctness as “Incorrect” by subtraction (`:744–754,839–855`). The computed scopedUnscoredAnswers value is not returned to the UI (`:157–162,953–978`).

**Repair:** explicitly expose scored, unscored and selection populations with reconciled counts. Use one scored denominator for accuracy, preserve unscored choices as a labelled category/context, and avoid calling unscored records incorrect. Verify the capability control and the null-correctness case on the production query seam.

### T07 — P1: fallback reports still overinterpret descriptive telemetry

The model prompt repair is real, but active deterministic fallbacks retain health/treatment/cognitive-friction/trap language and fixed-threshold generic/timer-specific study advice (`report-narrative.ts:503–537,640–708,769–827,850–881`). A no-learning-evidence student with board activity can still be called pending initial gameplay. An optional model response is accepted after shape checks only (`report-generator.ts:192–214,344–366`); prompt restrictions do not establish output compliance.

**Repair:** use bounded counts/rates and “most-selected wrong option.” Recommendations must refer to actual in-scope evidence, not an unvalidated 60% threshold or inferred health, cognition, strengths or recall. Keep section comparisons descriptive. Validate commentary claims against the evidence snapshot or constrain it to server-composed factual statements. Q06/R23 remain incomplete.

## Additional actionable issues

- **T08 — P2, production validation remains unused.** Page/export/actions still call parseReportingScope directly (`page.tsx:27`, `export/route.ts:23–25`, `report-actions.ts:44–47,81–84`). The helper now rejects impossible dates/bogus basis/game, but has no section/release membership check and accepts malformed as-of. Actual invalid-scope CSV GET returned **200**, with “bogus · All recorded activity · First recorded response” metadata. A malformed date alone can silently remove the lower bound. Validate after ownership at every real entry point and surface an error.
- **T09 — P2, calendar/pending-control state.** Applying Last 7 days selects seven dates correctly, but detectPeriodPreset still uses seven days ago (`performance-view.tsx:95`), so the selector becomes **Custom** after Apply. After filtering Section A in Course 8, the section options contain only All sections and Section A because they are populated from the filtered data.sections (`performance-view.tsx:486`); direct switching to another section requires resetting. Keep available refinements separate from scoped results. The drawer has an unnamed close control and Escape did not dismiss it in the browser; add dialog/keyboard semantics and an accessible close label.
- **T10 — P2, exposure/context labels.** Current settings are attached to all historical responses (`student-performance.ts:227–242,589–608`). Label them explicitly as current configuration, independently of recorded event-time lever/time_limit or unknown historical exposure. Changing current settings must not imply old observations occurred under the new setting. This does not dispute the approved section-level assignment.
- **T11 — P2, export provenance.** Null release scope means all represented releases, but CSV labels it **Release ID: active** (`export/route.ts:54`). First-response correct/total fields are still absent from the model/export even though SQL calculates them. Saved evidence/generated timestamps are formatted in IST without an explicit IST suffix. The metadata-injection repair and nullable first-response display are closed mechanisms; Q08/R25/R26 are still partial overall.
- **T12 — P2, action units and exclusions.** humanMovesCount now counts actual event rows, but one action emits multiple rows: correct Connections guess emits guess plus group solved; Crossword check emits check spent plus progress; Match submission emits board completion plus pair answers. Rename it event records or reconstruct per-format actions. Current-roster joins still omit unresolved historical course events without an excluded/unresolved count. Composition clamps such discrepancies rather than displaying them.
- **T13 — P2, graph clarity/coverage.** Bin labels remain 21–40/41–60 despite continuous computation including 20.1/40.1 (`student-performance-stats.ts:186–214`). The histogram still displays an IQR zone, mean/median overlays and an always-visible statistics sentence; tiny fixed-SVG labels remain. Trend code still infers zero for missing days without a logging-coverage qualification and caps history at 90 days. Keep the useful charts, but present honest continuous labels, coverage/truncation and exclusions.
- **T14 — P2, regression evidence.** The critical tests still copy ranking/formulas instead of executing positive getter/query results (`reporting-scope-behavioral.test.ts:54–109,481–510,662–681`; `student-performance.test.ts:268–281,696–810`). Snapshot tests construct objects/HTML/JSON in memory (`reporting-scope-behavioral.test.ts:854–914`). Thus 1,111 passes cannot detect T01, missing filters, report refresh or null% consumers. Consolidating the duplicated production response relation and testing that seam is the necessary next step.
- **Optional minimization:** student model payload omits names/rolls but still includes exact lastActiveAt. Use a coarse recency category or omit it if commentary does not require it; no endpoint/privacy violation was demonstrated by this review.

## Evidence and limitations

- Full test log: `spike-data/2026-10-14-dashboard-review3-tests.log`, **1,111/1,111 pass**, exit 0.
- Type log: `spike-data/2026-10-14-dashboard-review3-types.log`, **exit 0**, no diagnostics.
- Aggregate SELECT and pure validation probes: `spike-data/2026-10-14-dashboard-review3-data.mjs/.json/.log`. The last7CalendarDurationDays field in this reused probe evaluates the old fixed eight-date fixture; it is **not the current UI range**. The current seven-day result was verified directly in the browser.
- Parent browser: `spike-data/2026-10-14-dashboard-review3-browser.mjs/.json/.log`, initial desktop screenshot. Its first run stopped after inspecting the drawer because Escape did not close it; this is recorded rather than counted as a failed preview.
- Completed browser: `spike-data/2026-10-14-dashboard-review3b-browser.mjs/.json/.log`, desktop/mobile screenshots. Reloading after the drawer allowed the remaining preview/calendar/section/invalid-export/drill-down checks to finish. No uncaught page errors occurred. Mobile viewport/document width: **390/390**.
- Browser harness blocks all non-GET and external requests, uses an in-memory short-lived instructor cookie, and writes no identities/tokens into JSON evidence. Screenshots stay local. Existing dev server was reused and preserved.
- Course 12 SELECTs verify 1 normal + 30 rapid responses, 30 course-lifetime first Quiz responses and 12 first correct. First/all/repeat browser totals and Match terminal counts reconcile. Non-Quiz review, unscored fixture and historical-toggle findings are source/schema-derived; no new event/attempt data was created to exercise them.
- Ownership, parameterized SQL, stored report retrieval and HTML escaping remain intact in source; no current cross-course disclosure or report-script injection was found. No live Generate/Save, provider call, report insert, migration or deployment was exercised. Report snapshot and generator null% findings are source/pure-probe findings, not a claimed live saved-report journey.

## Focused repair handoff

```text
Read docs/reviews/2026-10-14_instructor-dashboard-recheck-2.md fully, then the controlling metric contract and change register. Preserve the verified UI/query repairs. Repair T01–T14, prioritizing one shared production response population across headline/items/students/histogram/CSV, writer-compatible non-Quiz evidence, nullable report/drawer consumers, production validation, and preservation of reviewed report evidence. Do not repeat the stale objection to section-based assignment: read DECISIONS.md:700 onward and the October 10 transcript. Keep current configuration separate from historical exposure. Use actual writer game values and executed query/result/report controls; copied simulations are insufficient. Update implementation-log.md with repaired mechanisms, incomplete IDs and exact evidence. Run relevant checks, npm test, npx tsc --noEmit, independent review and real browser controls; verify preview/save only in an isolated environment. No production writes, dependencies, study/scoring/event changes, migrations, deploys, commits or pushes.
```
