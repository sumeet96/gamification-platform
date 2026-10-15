# Metric and verification contract

Read before changing queries/charts/reports. This defines proposed reporting behavior; it does not change scoring, event ingestion, course exposure, or the study protocol.

## Shared reporting scope

Introduce a server-validated scope containing courseId; optional exact section; optional `[from,to)` timestamps; optional release; learning game/format; and response basis (`first`, `repeat`, `all`). Include an `asOf` bound and a metric-definition version in the resulting evidence snapshot. Resolve course ownership on the server independently of client-supplied filters. Validate date order, supported game/format, and section/release membership in the course. Parameterize SQL.

Dates are explicit: interpret date/time controls in Asia/Kolkata and serialize timestamps unambiguously. Show IST on the UI/report/export. Default is **All recorded activity** with all represented releases, rather than silently changing historical scope to the current release. Refine release only through verified event/content/attempt attribution; unknown release stays visible as unknown. Never join on `sources.subject`.

Global scope drives overview, learning charts, items, student aggregates, CSV and reports. Search/chart selection can narrow the student/item list locally; show that additional selection and define whether export/report includes it. Default report/export includes global scope, not a hidden local selection; an explicitly labelled selected-students export/report may be added using the same server checks. Do not imply a local selection scopes the whole page if it does not.

Current roster/linked-account status is current context. Historical section/roster reconstruction is not available merely because events have timestamps. Use exact current roster membership consistently and disclose it. Event subjects outside the selected roster are an explicit excluded/unresolved count rather than silently clamped away. Reports label this limitation. Student absence/non-use does not establish absence from teaching.

## Human activity and board outcomes

Inventory current event/attempt fields in code and schema before implementing a per-game query. Prefer actual server-issued attempt starts and accepted human gameplay interactions where reconstructible. Define selected-period participation as unique in-scope roster students with such interactions. Distinguish the simpler metric **students with answers or board outcomes** when a game has incomplete human-start instrumentation. Do not silently promote the old terminal-only count to a measure of all gameplay.

Use server timestamps: `occurred_at` where trustworthy per contract, otherwise `created_at`, with documented fallback. An automated expiry or reconciliation event must not become the last human-active timestamp. A report as-of bound must prevent later data from changing that snapshot. Preserve uncertainty where the historical event cannot distinguish a human action from automation.

Use distinct server attempt identity for board starts/outcomes. Keep `solved`, budget/unsolved, abandoned and expiry/source dimensions faithful to actual per-game semantics; avoid overlapping categories being summed as mutually exclusive outcomes. Never equate every `board_complete` with solved. `submitted` may be a valid terminal state for some games and requires inspection rather than automatic solved mapping.

**Ended in period** counts terminal outcomes whose terminal timestamp is in the selected window. **Completion among starts in period** needs linkage of those starts to outcomes and an as-of observation bound. Keep both meanings separate. Open attempts at as-of, outcomes before/after the window, and starts with no observable ending are explicit. A game session, a board attempt, a quiz round, and a class session are different units.

Per-game chart/table rows derive from current enabled `GAME_REGISTRY` entries and verified display/game-mode mappings. Historical activity for a previously available game/release remains visible; current release readiness is context, not evidence it was unavailable historically. Do not hard-code “six” or specific section labels where the registry/roster already provides them.

## First response and answer choices

Implemented standard (repair pass, 14–15 October 2026): **first recorded submitted answer to an item by a student in this course and response-format family**, keyed on `(course_id, student_id, content_item_id, family)` across course history. Quiz normal/rapid and verified legacy Quiz names share the Quiz family. Match and Choose Word use separate families: they reuse term IDs but record different response tasks, so a Match pair cannot consume a first Choose Word response. Unsubmitted Match pair finalization rows (`submitted_text IS NULL`) are excluded before ranking; acknowledged placements remain recorded answers even when finalized at expiry. Automated expiry never establishes human recency. Normal/rapid modes do not reset prior Quiz exposure to the same item. Rank eligible answer events across course history first, using the canonical server event timestamp and bigint event ID as deterministic tie-break; then apply date/release/game filters. Later responses are repeats. Disclose that this is first recorded answer in that format family, not proof of first unseen exposure.

Do not call the first response in each selected window a first attempt. A first answer before the window means a retry inside it contributes to repeat/all, not first. A new immutable content ID in a later release is a different recorded item; equivalence across versions is not inferred. Legacy ordering/timestamp uncertainties are documented.

Primary learning summaries start with Quiz MCQ responses and the first basis. Normal/rapid share item-first exposure but may be viewed separately; filtering a mode after ranking can correctly yield no first responses if that student first answered in another mode. Other formats have their own separately labelled measures. Keep choose-word, matches, connections groups and crossword entries/boards out of a pooled question-accuracy measure unless a specific documented compatible measure exists.

For a given basis/format/window, retain:

- `responseCount`, `studentCount`, distinct items and `correctCount`.
- Rate = correct eligible scored responses / eligible scored responses; identify excluded/unscored/null correctness. Use null rate when denominator is zero, rather than a fabricated 0%.
- Option count distribution from exactly the same eligible response rows as the headline. Preserve selections not recorded, invalid/out-of-range options and any documented timeout/no-answer category. State the denominator for every share. Do not hide missing selections then use the full-response denominator in the headline without explanation.
- Tied maximum wrong choices remain ties. A most-selected wrong answer is an observation, not a validated misconception.
- Sparse observations appear as counts and early evidence. No universal n threshold or item difficulty/mastery grade is validated by this package. Provide a volume refinement if useful; label it as a display setting, not a scientific quality gate.

Student distribution uses unrounded student rates in the chosen compatible format/basis. Bins are non-overlapping and fully covering `[0,100]` (e.g. `[0,20]`, `(20,40]`, `(40,60]`, `(60,80]`, `(80,100]`). Label continuously, such as `>20–40%`, when rates have decimals; do not leave 20.1% outside a “21–40” label. Only students with eligible denominators enter; show n and excluded/no-evidence count. Round for display after aggregation. Do not imply nonresponders have 0%.

If retaining multiple class averages, label their weighting: pooled response accuracy gives each response equal weight; mean student accuracy gives each included student equal weight; median is the middle student rate. Do not present these as one metric. SD/IQR describe spread and do not establish mastery, normality, or a diagnostic tail. Remove unvalidated fixed color/percentile thresholds from the main view.

## Trends, source patterns and comparisons

R20's participation trend uses actual eligible human interaction timestamps aggregated to IST days or labelled weeks in the selected window. Y = distinct participating students per bucket; no invented attendance/opportunity denominator. A second answer-volume series, if useful, gets a separate aligned chart rather than an unexplained second axis. Report empty time buckets as 0 only when logging coverage for that interval is known; gaps/unknown coverage remain explicit.

Deck/source bars use verified item-source association and the same first-response basis, displaying correct/total, student n and early evidence. The source title is not a validated concept taxonomy. Multi-deck board attribution requires the actual manifest/board sources; never assign a pooled board to one arbitrary deck.

Basic activity changes can be descriptive. A learning-performance comparison requires stable definitions and disclosure of changing students, items, releases, modes, and timing. Prefer matched student/item evidence where meaningful and show matched n. If these prerequisites are absent, display the current trend/distribution and **No comparable prior period**, not a gain claim. Repeated same-item performance is practice evidence, not a causal learning measure.

## Sections, timers and points

Show all actual course sections. Current timer toggle is configuration as-of; historical response/attempt timer is recorded exposure. Unknown remains unknown. A current toggle cannot relabel older events. Timed games have differing rules; Connections' 45s does not define all game timers. Descriptive section differences are not timer effects. Preserve current experimental assignment and standings.

Remove `snapshotPoints` terminology where data is just `sum(events.points_delta)`. If needed, show **Recorded game points** as a separate competition/activity fact. Actual standings require the existing immutable snapshot/scoring contract; do not rebuild it in reporting, infer grades from it, or change scoring to reconcile a chart.

## Reports and CSV

Produce a deterministic evidence preview with scope, as-of, counts, version and limitations. Optional model commentary uses the same compact aggregate snapshot plus uncertainty; names/rolls are composed locally, not needed in a model payload. Existing HTML escaping/retrieval ownership safeguards remain. Empty eligible item lists mean no eligible evidence or none selected, not all questions healthy. Zero attempts do not establish foundational weakness. Repeat counts do not establish grit or learning velocity. Deck recommendations come only from verified in-scope content, never hard-coded deck numbers.

Generation after preview must use the previewed server-derived snapshot or explicitly refresh and show the new evidence before accepting it. Treat client-provided aggregate scores/counts as untrusted. Use existing JSON report fields for metadata/snapshot where possible. No schema migration is assumed. Preserve historical stored report content. Show observation window, evidence as-of and generated-at distinctly.

CSV uses shared scope and honest units/raw counts/nulls. Include scope metadata/columns or a clearly identified metadata section compatible with downstream consumption; do not silently export a different population. Preserve RFC 4180 escaping, CRLF records, formula-injection protection and no-store response behavior. Test date/time formatting in IST and meaningful null representation.

## Acceptance fixtures and capability controls

Run the simplest valid capability case first: two synthetic students in one owned course, one eligible question each with a known key, one solved board and a defined interval. All applicable chart/list/export/report counts must agree. A gate rejecting everything fails this control.

Then cover these behavioral cases, using the existing Node test runner:

1. Empty course; rostered-unclaimed; claimed with zero activity: no fabricated mastery/accuracy/health.
2. Student with board-only activity and no answers: participation included where supported, histogram excluded with visible reason.
3. Human board start with no ending, automated expiry, unsolved ending and solved ending: separate categories; no false recent human activity.
4. First answer before date boundary and retry inside: first count remains zero inside the window; repeat/all reflect the retry.
5. Timestamp ties: deterministic ID tie-break; item and student first definitions agree.
6. Two sections with different students/results: summary, question evidence, table, CSV and report correctly follow exact section.
7. Normal/rapid reuse of an item: first exposure policy remains stable under mode filtering.
8. Missing selected option, invalid option, null/unscored correctness: counts and exclusions reconcile rather than disappearing.
9. Equal wrong-option counts; two/few observations: no invented dominant trap or class-wide diagnosis.
10. Decimal student rates and bin boundaries: no gaps/overlap; sum of bins equals eligible student n.
11. Current section timer switch after old activity: historical labels preserve actual observed timer or unknown.
12. Active release pointer change and historic attempts: chosen release/window scope follows actual attribution; no event deletion.
13. Missing settings: reporting remains read-only and displays unknown context correctly.
14. Invalid period, section or release and another instructor's course: existing ownership protection holds across reads/export/preview/generation/retrieval.
15. Unequal answer volumes: student-weighted and response-weighted averages intentionally differ with correct labels.
16. Negative/raw game points and board replays: labels remain honest; no leaderboard-scoring changes.
17. Filter/data change between preview and generation: report keeps reviewed snapshot or explicitly refreshes it; browser cannot forge authoritative aggregates.
18. CSV names with commas/quotes/newlines/formula prefixes, nulls and IST boundaries: escaping, scope and dates preserved.
19. Failing model call and deterministic fallback: same scope/counts, factual no-data/sparse wording and no fabricated curricula.
20. Desktop/narrow, keyboard/touch, chart selection/clear, full question detail, student drill-down, preview/export and loading/error states: actual browser evidence.

Use relevant tests first; full npm test and TypeScript before delivery. Replace obsolete source-text tests deliberately when semantics change, recording which behavioral protection supersedes each. Independent review and browser verification remain required; mock/fixture evidence is not described as live Neon verification. Existing schema/live environment unavailability is a concrete verification limit, not permission to mutate main or invent success.
