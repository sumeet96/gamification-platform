# Instructor dashboard — updated-package recheck

Reviewed 14 October 2026, after the Gemini repair pass. This supplements `2026-10-14_instructor-dashboard-implementation-review.md`; it does not replace the original findings or the controlling redesign package.

## Verdict

**Do not accept the package as complete yet.** There are real UI and query repairs, but the default learning measures now discard actual Quiz telemetry. Participation, scope consistency, missing-evidence handling and report preservation also remain incorrect. Passing tests do not establish that the instructor can trust these measures.

The review inspected the current working files on `feat/instructor-performance-and-release-lifecycle` (HEAD `68a6639`), including untracked dashboard/report files. It did not assume the committed diff contained the implementation. Two independent read-only audits covered metrics and reports/security. The parent reran tests, types, local Chrome verification and aggregate-only SELECT checks. No application code, event data, report records, model calls, migrations, dependencies, commits, pushes or deployments were changed by this review.

## Repairs that are real

- Lifetime timestamp/ID ranking now precedes date filtering, and first/repeat/all predicates are implemented in learning queries. Their game vocabulary is currently wrong, as described in Q01.
- Event reads now apply `asOf` and the half-open `[from,to)` interval. Date-only boundaries use IST. Query-string construction carries release/game/as-of/version fields.
- Match success checks the authoritative completion event. Expiry is separate, and endings are filtered by terminal time. Fresh Course 12 aggregate data and the rendered dashboard agree on **22 Match starts, 2 solved, 18 unsolved, 2 expired**.
- Choose Word activity no longer disappears, although its response counts are still labelled as starts/solves.
- Missing/invalid option choices remain in the option population. Wrong-choice ties compare integer counts rather than rounded shares.
- Histogram aggregation uses unrounded rates from students with scoped denominators. Click/keyboard callbacks and custom-date controls exist.
- Histogram colours are more restrained, the unsupported mastery/normal-shape sentence is removed, and statistic chips are behind a disclosure. The trend has a quantitative axis and intervening calendar days.
- Missing timer settings have an explicit unconfigured value in the getter; the old section-name fallback was removed.
- Ordinary CSV fields now escape CR/LF-prefixed formulas. CSV includes scoped numerator/denominator and provenance lines. Saved HTML displays period, basis, evidence as-of, version and generated time.
- The empty question-review fallback no longer claims that every item exceeded 75%. Ownership checks, report HTML escaping and omission of direct student identifiers from model payloads remain intact.

These are partial repairs of F01–F13, not evidence that those findings are fully closed.

## Remaining findings and repair targets

### Q01 — P1: default Quiz metrics discard the actual Quiz game types

`lib/instructor/student-performance.ts:47,120,186,273,356,479` uses `('quiz','rapid')` for the default compatible learning population. Item-game outcomes also use those literals at lines 709 and 796–797. The actual writer/serve contract uses **`quiz-normal` and `quiz-rapid`** (`lib/quiz-serve-anchor.ts:26`; `db/schema.sql:2622,2756–2764`).

Observed in the actual local Course 12 dashboard: first, repeat and all views each show **0 answers / 0%**, and the histogram has **n=0**. A fresh aggregate SELECT finds 1 normal response and 30 rapid responses: **30 lifetime first responses, 12 correct = 40%**, plus 1 repeat. This is a regression from the previous mixed-format calculation, not a repaired result. Questions to review also vanish.

Repair the registry-to-telemetry mapping everywhere, retain a Quiz-only primary learning measure, and label it explicitly. The UI currently says “All game formats” while the null scope is interpreted as Quiz-only. Rank course/item exposure before mode filtering so a rapid response cannot become first merely because the normal mode is hidden. Do not replace literals in one query and leave its duplicated copies inconsistent. Add a production-query verification using the actual writer game values; an empty fixture is not an adequate control. R03/R04/R11/R14/R15/R21 remain incomplete.

### Q02 — P1: board issuance is presented as human participation

The participation/recency/trend predicates include `board_token_issued` (`student-performance.ts:71,547,552,844`). The canonical game-play contract explicitly calls that serving rather than play (`lib/games/play-summary.ts:17–25,85–98`). The updated dashboard now counts 8/10 students as participating, compared with 6/10 in the previous terminal/answer calculation; the larger number must not be interpreted as newly verified human interaction.

A student who receives a board and closes the tab can become a participant and receive a recent human-active timestamp without making a move. Starts may be useful, but must have a separate labelled unit. Use accepted per-game interaction vocabulary, including Crossword `check_spent`, and distinguish issuance/start from human moves and automated expiry. Do not invent `humanMovesCount` by assigning `started_count` (`student-performance.ts:783–790`). R07/R10/R16/R20 remain incomplete.

### Q03 — P1: panels still disagree about global scope and units

The section event CTE is section-filtered, but the outer roster aggregate is not (`student-performance.ts:223–230`). A Section A request therefore retains other course sections with zero response metrics. Reports consume these extra rows (`report-generator.ts:138–144`; `report-narrative.ts:509–611`).

Raw participation/student activity/trend and board/item outcome queries do not consistently apply release/game refinements (`student-performance.ts:65–100,521–565,644–715,836–864`). If whole-course context is intentionally retained, label it separately; currently the page presents one active scope. The game panel labels item responses as “Started” and correct responses as “Solved” (`game-breakdown-panel.tsx:47–61`): the rendered Choose Word card says 39 starts and 23 solves, which are answer counts, not rounds or solved boards. Starts and endings also remain presented without open-at-as-of counts or clear period-cohort distinctions.

Apply one validated global scope to the promised measures and disclose any wider context. Use response/correct/incorrect labels for item formats and board-start/terminal labels for boards. Filter sections exactly; do not manufacture section zeros. R02/R07/R08/R15/R16/R21 remain incomplete.

Basis labels also remain misleading: the first-response card says “Includes repeat attempts” (`performance-view.tsx:641`), and repeat/all item values still travel under `firstAttemptCount`/`firstAttemptAccuracyPct`, reaching “Initial Facility” in `distractor-breakdown-chart.tsx:111` and first-attempt wording in report narratives. Name and render the selected response basis explicitly.

### Q04 — P1: no evidence still becomes 0% and a percentile

The getter computes numeric zero when the course denominator is empty (`student-performance.ts:161`); section/student numeric fields also fall back to zero. Table accuracy cells use raw activity eligibility, while the learning rate is scoped. `computeStudentPercentilesAndDeviations` selects students using raw `questionsAttempted>0` and replaces a null scoped rate with `accuracyPct=0` (`student-performance-stats.ts:342–364`). Thus a Match-only student can receive a Quiz percentile even when excluded from the Quiz histogram.

The browser shows n=0 alongside median 0%, and students with raw answers display 0% learning rates. The report preview displays 0% with zero answers (`report-preview-panel.tsx:95–99`). Student fallback narratives pair mixed raw attempts with scoped accuracy, and render zero-valued gauges even without evidence (`report-narrative.ts:730–790`). CSV first-response availability uses the selected-basis count rather than its own denominator (`export/route.ts:78–81`).

Use nullable rates and explicit eligible n/N across course, sections, students, distribution, percentiles, CSV and reports. Percentiles require the same eligible population as the histogram. Render “No eligible responses”/N/A rather than 0% when n=0. Preserve zero correctness when n>0. R03/R06/R11/R23/R25 remain incomplete.

Canonical rates also use `count(*)` while only `is_correct=true` contributes to the numerator. Null correctness therefore becomes incorrect rather than an explicit unscored/excluded population (`student-performance.ts:152–155,303–310`). Define and expose that exclusion consistently.

### Q05 — P1: saving still does not preserve the reviewed report snapshot

`report-actions.ts:34–49,73–87` accepts browser `asOf` and metric version. It passes the supplied as-of as the parser's current server time, defeating future-bound clamping, and overwrites the server version. Generation requeries mutable data (`report-generator.ts:118–129,283–295`). Current roster/settings/source/release reads and backfilled events are not frozen by an event timestamp upper bound. Separate queries are not a consistent database snapshot.

There is no server-authenticated preview identifier/evidence hash or persisted reviewed snapshot. Save may also generate Gemini sections that were not present in the preview. The as-of and provenance improvements are useful, but do not close F03.

Either persist the exact server-derived evidence/narrative reviewed by the instructor, or explicitly refresh and show the changed evidence before saving. Server-owned as-of/version and authenticated scope are required; browser scores/counts must remain untrusted. A signed metadata token alone does not freeze mutable evidence unless the evidence is preserved or changes force re-preview. R22/R26 incomplete. Live save was deliberately not exercised in this read-only review.

### Q06 — P1: reports and section charts still overinterpret telemetry

**Correction from the next recheck:** the October 10 ruling in `DECISIONS.md:700–710` supersedes individual assignment with section timer controls, supported by the verbatim supervisor transcript. The paragraph below's objection to section-level assignment itself is retracted. Current configuration versus historical observed exposure and unsupported causal/trait wording remain separate concerns. See `2026-10-14_instructor-dashboard-recheck-2.md` for the current findings and acceptance status.

The active report prompts request cognitive friction, inherently difficult concepts, persistence and timer-treatment observations (`report-generator.ts:153–187,311–339`). Deterministic sections retain health/treatment/“trap” framing and fixed-threshold generic study advice (`report-narrative.ts:503–534,637–715,730–879`). Student retry counts do not establish how many items were repeated: `attempts-uniqueItems` counts extra responses, not repeated distinct items (`:753`). The student gauge also hard-codes a cohort median of 50 (`:783`).

Section charts still label an entire section “Timed Arm / 45s” and treat current section configuration as a timer contrast (`section-comparison-bar-chart.tsx`; `student-performance-stats.ts:285–320`). The approved design assigns arms per student within sections. The screenshot still shows “comparative timer metrics …” under a descriptive section heading. Unknown settings also become Untimed in portions of the deterministic cohort narrative (`report-narrative.ts:513–515,579–580,607`).

Keep descriptive section counts/rates separate from current configuration and historical per-student exposure. Remove the universal 45s label, fictional benchmarks and unsupported trait/treatment interpretations. Follow-up prompts must refer to observed in-scope questions/sources with counts and uncertainty. R08/R18/R23 incomplete.

### Q07 — P2: validation and calendar presentation remain incorrect

Page, export and actions call `parseReportingScope`, never the new validator. The validator does not check supported basis/game or section/release membership. Impossible calendar dates normalize rather than fail (`reporting-scope.ts:30–50,144–194`). A parent pure probe returned `valid:true` for `from=2026-02-31` and bogus section/release/game/basis; the date became March 3 IST and basis silently became first.

“Last 7 days” subtracts seven days and includes today, selecting eight IST dates (`performance-view.tsx:457–462`). A one-day 14 October selection displays “14 Oct – 15 Oct” because the label prints the exclusive upper bound as an inclusive date (`reporting-scope.ts:220–229`).

Validate at the real entry points after ownership, using exact course values and an explicit telemetry/display mapping. Reject malformed dates/controls and show an actionable error. Represent the selected calendar dates accurately and keep as-of/version server-owned. R02/R21/R25 incomplete.

### Q08 — P2: unescaped CSV metadata bypasses repaired field escaping

`export/route.ts:37–47` directly interpolates scope/course strings into metadata rows. Arbitrary section values are accepted. A section containing CRLF followed by a formula creates a new formula record despite `escapeCsvField` being correct for ordinary row fields. The independent auditor reproduced this with an inert `HYPERLINK` string; no spreadsheet or network action was executed.

Encode metadata as escaped CSV cells or reject/sanitize line breaks and controls consistently. Include release/game and first-response raw numerator/denominator; derive N/A from that measure's own denominator. Remove “Timed Arm / 45s.” Saved as-of/generated labels should explicitly say IST. R25/R26 incomplete.

### Q09 — P2: chart clarity, exclusions and regression evidence are still partial

The histogram retains an IQR shaded zone and mean/median overlays, tiny fixed-SVG labels, two statistical disclosures, and integer-looking labels such as 21–40% despite continuous rates. The trend fills missing dates with zero without a logging-coverage qualification and silently caps plotted history at 90 days (`participation-trend-chart.tsx:39–86`). Current-roster joins still discard unmatched/unattributed events without excluded/unresolved counts, and composition clamps discrepancies away.

Critical new tests implement copied ranking/classification algorithms in the test file (`reporting-scope-behavioral.test.ts:60–137`), with imaginary `quiz`/`rapid` values. They do not exercise the production getter SQL. Section testing filters a constructed array; snapshot testing constructs scope/HTML/JSON in memory. These tests can pass while the actual dashboard is empty or scoped incorrectly.

Keep the primary charts readable and factual, with continuous bin labels, visible eligible/excluded n, and a single optional statistics disclosure. Mark coverage/truncation honestly. Add tests that exercise the real query/result/report seams using actual writer vocabulary, plus a positive capability control and invalid-scope/no-evidence cases. R06/R10/R11/R12/R19/R20/R27/R28 incomplete.

## Verification evidence and limits

- `npm test`: **1,111 passed, 0 failed, 0 skipped**, exit 0. Log: `spike-data/2026-10-14-dashboard-review2-tests.log`.
- `npx tsc --noEmit`: **exit 0**, no diagnostics. Log: `spike-data/2026-10-14-dashboard-review2-types.log`.
- Fresh SELECTs and pure scope probes: `spike-data/2026-10-14-dashboard-review2-data.mjs`, `.json`, `.log`. Output contains aggregate counts only, no student identifiers or credentials.
- Local Chrome: `spike-data/2026-10-14-dashboard-review2-browser.mjs`, `.json`, `.log`, desktop/mobile screenshots. Default/first/repeat/all direct views rendered, repeat CSV GET returned 200, preview tab rendered, five histogram bin controls exist, and mobile document width equals the 390px viewport.
- Custom date inputs are conditionally displayed, so their absence in the default all-history view is not a missing-control finding.
- Dedicated control verification succeeded after allowing hydration: participation selection shows **8 of 10 matching**, custom range reveals **two date inputs**, changing basis navigates with `basis=repeat` and preserves game/as-of/version, the preview tab opens, and pressing Enter on a histogram bin sets `aria-pressed=true` and filters the student list. There were no uncaught page errors in that run. These are real repaired interactions, not claims that the resulting metrics are correct. Direct `gameType=quiz-rapid` renders **29 first responses / 41%**, demonstrating that actual recorded mode values reach the getter when explicitly requested, while the default Quiz aggregate does not. Evidence: `spike-data/2026-10-14-dashboard-review2-controls.mjs`, `.json`, `.log`.
- The initial browser run timed out on network-idle; rerunning with rendered-page waits succeeded. The harness blocked all non-GET requests and external analytics to prevent writes. Dev hydration warnings and `/api/auth/me` 401s occurred; they are recorded, not classified as dashboard defects without causal evidence. The first participation click did not establish the expected filtered count and is not accepted as a completed interaction check. Dedicated control results are recorded separately in `spike-data/2026-10-14-dashboard-review2-controls.json`.
- No live model generation/save, report persistence, production deployment, migration or event creation was exercised. Snapshot/narrative/CSV injection findings are source/pure-probe findings, not claims of a completed live exploit or save journey.

## Repair handoff for Claude/Gemini

```text
Read docs/reviews/2026-10-14_instructor-dashboard-recheck.md fully, then the metric contract and change register under docs/instructor-dashboard-redesign/. Repair Q01–Q09 in the existing dashboard package. Start with actual quiz-normal/quiz-rapid telemetry mapping and the production query path, then human participation, consistent global scope/units, nullable eligible rates, and server-preserved report evidence. Preserve the useful UI repairs and unrelated working-tree changes. Replace copied test simulations with meaningful production-seam/query-result controls using real event game values. Update implementation-log.md honestly, including incomplete IDs and verification limits. Verify affected tests, full npm test, npx tsc --noEmit, independent adversarial review and real browser controls. Verify preview/save only in an isolated environment; do not write to production, add dependencies, change scoring/events/study assignment, migrate, deploy, commit or push. Do not call the package complete merely because tests pass.
```
