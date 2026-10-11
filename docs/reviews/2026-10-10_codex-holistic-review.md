# Adversarial review — section timers, section standings and Connections

**Verdict: Rejected with Defects.**

This file is the complete issue record from the review session: F1–F13, inherited issues explicitly distinguished from new regressions, additional advisories, evidence and verification limits. Repair scope and effort estimates are in [the companion estimate](2026-10-10_codex-remediation-estimate.md). The estimate does not authorize implementation or release.

Reviewed `db80d64a9a3deca722ac47778c32699081a9e011..079c3fd2c5230dcf883a9ed3f96990a1754e17cd`: three commits, 23 changed files. The latest supervisor decision authorizes section controls and separate section leaderboards; this review does not reject that product decision. It rejects transactional inconsistencies, incorrect research attribution, and incomplete deadline/recovery handling in its implementation. The promised clean 20-lecture crossover is not supported by the current provenance model.

This is a review, not a repair or deployment. No application code, production record, migration, dependency, commit or push was changed by the reviewers. New local evidence instruments use synthetic responses, or explicit read-only database transactions. The working tree's pre-existing untracked research documents and review brief were preserved.

## Controlling records and evidence

Read the comprehensive review brief, `AGENTS.md`, the complete handoff/orchestration contracts, current checkpoint, pertinent project-map/history sections, study protocol, new decisions, and the actual 10 October supervisor transcript. The transcript confirms section controls and separate leaderboards. It does **not** document approval of a counterbalanced 20-lecture crossover schedule. The Connections directive is separately recorded in the review brief and superseding decision.

The older AGENTS/protocol assertions that assignment is fixed per enrollment and that section must never determine treatment conflict with the 10 October superseding decision. Implementation follows the newer section-control decision. Those older assertions must not be presented as the current implemented design.

Executed verification:

- `npm test`: **922/922 passing**; fresh root log `spike-data/2026-10-10-review-tests.log`.
- `npx tsc --noEmit --incremental false`: **exit 0**.
- Independent database reviewer: 19 focused tests passing; security reviewer: 59 focused tests passing.
- Actual exported snapshot helper: ordinary two-section capability passed, then one-section rollback and wrong-section fallback reproduced by `node spike-data/2026-10-10-review-snapshot-probe.mjs`.
- Actual timer helper returned visible seconds 44, 34 and 0 for a nominal 45-second window with total request elapsed 0, 5,000 and 23,000 ms. Actual Connections serve validator accepted a synthetic 16-tile response both without timer fields and with invalid lever/negative remaining time. These are pure-helper observations, not a live slow-network game.
- Actual local browser: untimed and timed quiz capability controls passed; a stale untimed setup receiving a valid timed serve failed before its first item, and a condition change between items blocked the next item. Instrument: `spike-data/2026-10-10-review-browser-section-toggle.mjs`; report and screenshots in `spike-data/2026-10-10-review-browser-section-toggle/`. All API requests were mocked, the database URL was unreachable, external traffic was blocked, and final console/page errors were empty. The temporary server was stopped and its port verified closed.
- Deployed Neon catalog and aggregate alignment queried in an explicit **repeatable-read, READ ONLY** transaction: `spike-data/2026-10-10-review-catalog.mjs` and `.json`. Replacement FK and natural key are validated; snapshot/exposure immutability triggers enabled; zero current section/enrollment mismatches. At capture: 1,062 events, 36 snapshots, 28 exposures, three settings, 26 enrollments. These counts are a point-in-time observation, not a historical immutability proof.
- `git diff --check db80d64...HEAD`: fails on trailing whitespace/extra EOF blank lines in the meeting note, DECISIONS and roster action. These are minor formatting issues.

Most new deadline/settings tests inspect source strings. They do not execute concurrent PostgreSQL writers or suspend a browser. Passing them does not establish the race invariants below. No live PostgreSQL mutation or multi-connection database race was executed in this review. Concurrency schedules below are source-derived mechanisms unless explicitly identified as reproduced.

## Concrete findings

### F1 — P1: Section setting and enrollment synchronization are separate commits

**Standards and spec.** `app/instructor/courses/[id]/roster/roster-actions.ts:225` and `:234`.

The settings upsert commits before the enrollment update. If the second request fails, the instructor sees a new setting while game APIs continue reading old enrollment arms. Opposite submissions from two tabs can interleave as: A writes setting off; B writes setting tight; B updates enrollments tight; A updates enrollments off. Both can report success, leaving setting tight and enrollments off.

The snapshot helper can also capture during this inconsistency window: its MVCC view is internally consistent, but the database state it captures violates the application invariant. Its immutable arm label comes from the new setting while serving still follows old enrollment arms.

**Fix:** one transaction for settings, treatment-history insertion, and enrollment synchronization, contending on the section's authoritative row. Existing Neon transaction patterns in `games-actions.ts` avoid a new dependency. Verify injected second-write failure and two opposite concurrent toggles with real PostgreSQL barriers. A current mismatch count of zero does not exercise this failure.

### F2 — P1: Signup/join can commit an arm that lost a concurrent setting change

**Standards and spec.** `db/055_section_timer_and_leaderboards.sql:112`, `:125`, `:129`; canonical function `db/schema.sql:1614`; callers `app/api/auth/signup/route.ts:175`, `app/api/courses/join/route.ts:147`.

The function reads an existing setting without locking it. Signup can read the old arm, the instructor can change the setting and scan enrollments before that signup is visible, and signup can then commit the old arm. Wrapping only the two instructor writes in a transaction will not close this race.

For a missing setting, the function computes a default, performs `ON CONFLICT DO NOTHING`, then returns its local default. A concurrent instructor-created row can win the conflict with the opposite value, yet signup still enrolls under the default it lost with.

**Fix:** assignment and toggles must acquire a common section-row lock through enrollment commit. For missing rows, atomically obtain the arm from the row that actually wins insertion/conflict; do not return an uncommitted local candidate. Test both existing-setting and missing-setting races.

### F3 — P1: Timed Connections question-level events claim an untimed treatment

**Standards and spec.** `app/api/connections/submit/route.ts:397`, `:400`, `:407`, `:409`.

`guess_submitted` and `group_solved` explicitly write `lever='none'` and omit `time_limit`. The new timed attempt's `board_served` and `board_complete` instead write `lever='time', time_limit=45`. One timed attempt therefore contains contradictory treatment labels at the question-level grain that AGENTS defines as the research deliverable.

The server-owned abandoned `round_stop` insertion at submit `:187` also omits both treatment fields. `board_token_issued` at `lib/games/board-attempt.ts:513` has the time limit but no lever. Raw event-level analysis therefore requires an attempt/serve join even beyond the incorrect guess/group labels.

**Fix:** derive mode, lever and time limit from the locked attempt for every authoritative guess/group event. Also write an authoritative operation timestamp where the analysis contract needs one. Do not infer historical condition by joining to today's enrollment arm. Exercise timed, untimed, resumed, and mid-setting-change attempts against the actual insertion code.

### F4 — P1: Timeout racing a guess can manufacture a completed client result

**Standards and spec.** `app/api/connections/submit/route.ts:153`, `:558`, `:567`, `:634`; `app/games/connections/page.tsx:473`, `:537`.

A completion request loads attempt progress version V. A concurrent guess commits V+1. Both the ordinary finalizer and its expiry fallback still require V, so neither closes the attempt. No `board_complete` exists for replay. The route nevertheless returns `409 {ok:false, duplicate:true}`. The client accepts any `duplicate` as a saved completion, increments completed-board totals, substitutes zero for absent score fields and enters board results.

The attempt can remain open until later serving/cron closes it. A fourth valid group committed just before expiry makes the discrepancy especially visible: the client may report a timed-out zero result, while later server finalization derives a solved board with points. The round cursor can also remain unadvanced because the bare response has no authoritative stop information.

**Fix:** reload/retry current authoritative state or finalize after properly locking and deriving the latest state. Return `duplicate` only when an actual persisted terminal record is read back. Client reconciliation must require a valid complete result shape; stale/not-yet-finalized is a retry state. Include a barrier test advancing progress between load and claim, plus a browser check for bare-duplicate handling.

### F5 — P1: Expired reload collides with the closed attempt and invents lifecycle events

**Standards and spec.** `app/api/connections/board/route.ts:85`, `:339`, `:348`; `lib/games/board-attempt.ts:547`; `db/schema.sql:1315`; client `app/games/connections/page.tsx:169`, `:204`.

If pagehide delivery is lost and the same session reloads after the 45-second deadline, GET expires the old attempt. It then creates an attempt using the same session/round/ordinal. The identity unique index covers closed rows too, so insertion conflicts. The create helper's fallback searches only open attempts, finds none, and the route returns 409.

The client treats this as a failed serve, emits an ordinal-1 `round_start`, then calls `abandonRound`, even though server expiry already wrote the original terminal/stop records. This creates duplicate or synthetic lifecycle observations rather than reconciling the prior result. The underlying identity behavior predates this patch, but the new 45-second expiry makes it a routine recovery path.

**Fix:** distinguish replay of an existing closed logical identity from a genuinely new serve. Return/reconcile its saved terminal outcome and advance local cursor bookkeeping exactly once without another research stop/start. Verify lost-pagehide plus sleep/reload beyond deadline and then Start Round in the same session.

### F6 — P1: A course with students enrolled in only one section cannot capture standings

**Spec.** `lib/leaderboard/snapshot.ts:25`, `:133`, `:145`, `:212`.

Sections are derived from the claimed/enrolled roster query, rather than all course roster sections. If Section A has students and Section B has none yet, insertion produces one snapshot. `savedResult` retains the old two-arm requirement `saved.length < 2`, throws, and the entire transaction rolls back. GET returns 503; the student panel remains hidden. A valid one-section course fails similarly.

**Reproduced:** actual exported helper, synthetic query seam, after a successful two-section capability control.

**Fix:** define the expected section batch from the complete course roster/settings, including empty sections, and validate that batch rather than hardcoding two. Alternatively explicitly support a valid one-section batch. Add both startup and one-section-course controls.

### F7 — P2: Missing section in a saved batch leaks another section's standings

**Standards and spec.** `lib/leaderboard/snapshot.ts:42`.

If the student's section has no saved row, lookup falls back first to an arm match, then to the first row. A course whose batch has A/B can expose A's standings to a later enrolled/added Section C student with the same arm. The controls and schema support arbitrary nonblank section names; this is not restricted structurally to A/B. The POST section check rejecting acknowledgement cannot undo a GET disclosure.

**Reproduced:** actual helper with an existing A/B batch and target Section C.

**Fix:** section-scoped serving must require an exact section match and fail closed when absent. Keep arm fallback exclusively for explicitly identified legacy/unsectioned batches. Record the expected batch section set so validation can detect incomplete or obsolete batches.

### F8 — P1 for crossover acceptance: Treatment periods are overwritten rather than retained

**Standards and spec.** `db/055_section_timer_and_leaderboards.sql:15`, `:20`, `:54`; roster action `:226`, `:235`.

The table retains one current setting and one last-update timestamp per course/section. Toggles overwrite both this state and each student's enrollment arm. There is no immutable transition ledger, lecture/period ID, effective interval history, setting version on attempts, or intended-period exposure for students who never play.

Gameplay snapshots can recover some realized exposure, once F3 is fixed. They cannot reconstruct the complete planned treatment schedule or nonparticipants' assigned conditions. The key also does not express the transcript's proposed per-release selection. Repeatedly switching the UI is therefore technically possible but is not clean database-backed support for the requested 20-lecture crossover.

**Fix:** append-only section treatment changes with database time, authenticated instructor, condition, and explicit lecture/period/release reference according to the agreed study protocol. Preserve a change/version ID on server-created attempts/anchors. Write history and current state atomically. Preserve old enrollment-assignment provenance separately instead of treating today's arm as historical assignment. Specify crossover schedule, period boundaries and handling of outstanding attempts in the protocol; the transcript alone supplies none of those.

### F9 — P1: A section toggle can strand a mounted quiz client

**Spec.** new mutation `roster-actions.ts:235`; integration with `lib/game/use-experimental-arm.ts:77`, `:108`, `app/game-setup/page.tsx:57`, `app/api/questions/serve/route.ts:126`, `app/quiz/page.tsx:220`, `:459`.

The setup hook resolves the enrollment only once per mount and stores that lever in quiz config. The server re-resolves current enrollment when issuing each new item. After a section switch, a stale setup or in-progress round receives an item whose timer presence disagrees with its cached lever. The quiz explicitly rejects that response as a temporary pool failure or next-question failure. Retrying with the same config does not resolve the disagreement; an anchor can already have been issued and begin expiring while the UI refuses to display it.

This was a defensive check under fixed assignment; making assignment mutable activates it as a routine failure. A previously issued item legitimately retains its old timer, so simply replacing every cached lever with the current enrollment would be wrong for recovery.

**Browser reproduced:** after successful untimed and timed controls, a setup cached as `time-off` received a valid 20-second server item and displayed “Questions are temporarily unavailable” with Retry. A second scenario successfully answered an untimed first item, then received timed prefetch/next responses and displayed “The next question is temporarily unavailable” without showing the next item. This exercises the real frontend with synthetic authoritative responses; it does not claim a live instructor toggle or database write.

**Fix:** reconcile to server-owned serve/attempt treatment, with an explicit policy for when a new period begins within a multi-item round. Refresh setup identity or return a versioned configuration contract; correctly adopt recovered old treatment. Verify a toggle while setup remains mounted and between two questions in both directions.

### F10 — P2: Sleeping/throttled tabs display time that the server no longer grants

**Spec.** `app/games/connections/page.tsx:572`, `:577`, and expired-guess handling `:408`.

The countdown subtracts one on each interval callback. It does not calculate remaining time from an absolute end time. Browser suspension/throttling skips ticks. A tab sleeping past the deadline can resume showing a positive timer and accepting selections, while the server correctly rejects its guess. The explicit expired response receives generic retry copy, and automatic abandonment waits for the remaining local ticks.

**Fix:** establish a monotonic client deadline from the server timing contract and compute remaining time from elapsed time on every tick and visibility/pageshow resume. An expired server response must trigger authoritative finalization/reconciliation immediately. Preserve the existing rule that ordinary visibility changes alone must not abandon a live board.

### F11 — Inherited P1 research-invariant violation: Connections rewrites event points

**Standards; not introduced in this diff.** `app/api/connections/submit/route.ts:653`, `:656`; no event immutability trigger in deployed catalog.

On a previously solved board, the success path executes `UPDATE events SET points_delta=0` for the current attempt. That can overwrite its already committed group and completion scoring facts. If the update fails, the response still reports zero while stored ordinary-game points can differ. Thus the brief's broad claim that all events are immutable is false even though migration 055 does not mutate old event rows.

Other inherited event-update paths exist in Match and Crossword; they are outside this delta's repair scope. Do not add a blanket immutability trigger without first reconciling those legitimate/legacy mutable-marker designs.

**Fix:** decide repeat payout before authoritative inserts or retain ordinary facts and apply anti-farming only in the standings projection. Use append-only corrections if research semantics need corrections. Separately design role/trigger enforcement compatible with existing mutable serve markers. This is an existing invariant failure surfaced by the requested holistic review, not evidence that migration 055 deleted history.

### F12 — P1: Serve latency can automatically abandon a nearly fresh timed board

**Spec.** `app/api/connections/board/route.ts:392`; `app/games/connections/page.tsx:187`, `:225`; `lib/game/serve-timer.ts:6`.

Fresh serving returns the nominal `attempt.timeLimit`, while the database deadline begins near the end of the request in `createBoardAttempt`. The client subtracts **twice the entire request duration**, including work before that deadline existed, plus a 250 ms buffer, and floors the result. Replay already queries remaining seconds near response generation but subtracts the full request duration twice again.

The actual helper returns 44 for zero elapsed, 34 for a five-second request, and zero for a 23-second request. If much of a slow request precedes attempt creation, the database may still grant almost 45 seconds when the client enters at zero and automatically posts abandonment one tick later. The conservative margin thus changes treatment dose and outcome; it is not merely a clock label. The safety-buffer policy is inherited, but this new timer/auto-abandon path makes its application to Connections consequential.

**Fix:** return a precise server deadline/remaining-time measurement near response generation, drive an absolute client deadline, and distinguish transport latency after that measurement from pre-attempt server work. Define and measure any intentional safety margin rather than treating twice total GET duration as answer latency. Verify delayed pre-create work and delayed response delivery separately.

### F13 — P2: The success-payload validator does not validate the new timer contract

**Spec.** `lib/games/serve-payload.ts:73`; client `app/games/connections/page.tsx:198`, `:225`; `tests/serve-response.test.ts` Connections fixture.

The validator checks the board but ignores `lever` and `remainingTimeSeconds`. An otherwise valid 200 response missing those fields, or carrying an invalid lever and negative remaining time, passes. Missing remaining time makes the client render a server-timed attempt without its countdown. This does not bypass server scoring; it defeats the stated fail-closed UI response contract and can turn contract drift into unexplained late rejection.

**Reproduced:** actual `isConnectionsServePayload` with synthetic responses. The existing response fixture also omits the newly required timer fields.

**Fix:** validate the lever vocabulary and consistent finite, nonnegative remaining seconds for timed attempts/null for untimed attempts. Validate the other newly required coverage metadata according to its contract. Add missing/malformed/contradictory timer negative cases and a timed capability control.

## Security, concurrency and scoring conclusions

**Authority checks pass in the inspected paths.** The section action authenticates an instructor, verifies ownership, admits only the two arm strings and uses parameterized SQL. Connections uses the signed student session, verifies its HMAC board token and binds it to persisted student/course/attempt/nonce/board/items. Its answer partition is reconstructed from the server-only scoring snapshot, not client membership. Scores, mistake counts and terminal reason come from server evidence. No concrete token forgery, request-score inflation or deadline reset through ordinary replay was found.

**Snapshots retain a coherent MVCC mechanism.** `snapshot.ts:65` starts repeatable read. Its first data statement captures statement time, MVCC token and transaction advisory lock keyed by course/boundary/version. Gate, roster, score facts and section settings are read in that view. All section rows are inserted in one statement; errors roll back; serialization/lock-timeout/natural-key conflicts retry boundedly. F6/F7 break batch selection/validation, not the core MVCC isolation. No fresh multi-connection PostgreSQL concurrency pass was run, so this is source verification plus deployed catalog evidence.

**Exposure FKs are suitable for mutable arms.** The validated enrollment FK now protects student/course existence; the validated snapshot FK still binds snapshot ID/course/arm. Old exposures need not change when current enrollment arms change. New section attribution is server-derived and checked against roster in the API, but the database does not constrain the exposure's section to the referenced snapshot/roster. Treat that as a defense-in-depth advisory. Preserve legacy null sections explicitly if adding a guard.

**Deadline boundary is not a client score claim.** Ordinary predicates require `deadline_at > now()`; equality rejects ordinary guesses/completion and admits expiry. However, PostgreSQL `now()` remains the transaction-start time. A statement that begins before 45 seconds and waits on a row lock can finish its mutation after 45 seconds using that old timestamp. This is a policy/precision advisory until acceptance defines whether timeliness means database statement arrival or lock-acquired mutation time. For strict wall-clock enforcement, lock first, then check `clock_timestamp()` in a dependent operation. Merely substituting it in a pre-lock filter does not establish a post-lock check. PostgreSQL documents these distinct clocks in [Date/Time Functions](https://www.postgresql.org/docs/current/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT).

**Abandoned and unsolved Connections attempts contribute zero standings points.** `lib/leaderboard/score.ts:33` only admits a server-terminal `solved` attempt, and `:67` suppresses all other Connections contributions. The unique-board first-solve set limits repeat farming. Ordinary gameplay points and standings points remain separate. A board with all four groups accepted before the deadline may be finalized later with `terminal_source='expiry'` yet `terminal_reason='solved'`; it contributes points. This is not an unsolved timeout acquiring points, but it means the literal statement “any expiry-source board contributes zero” is incorrect. Define expiry by authoritative solved state, not the UI's `timedOut` flag. F4 can make those two disagree.

**Mid-game toggles preserve issued server attempts.** Connections replay and terminal scoring use saved attempt lever/time limit/deadline, so switching to off does not erase an already-issued timed deadline and switching to on does not retrofit an old untimed board. That protects history. It also means instantaneous uniform treatment across all outstanding boards is not achieved. Apply switches at explicit period boundaries and document treatment of existing attempts. Connections lifecycle client events still use cached config and should adopt the returned saved treatment for consistent attribution.

**Network latency and clock skew:** the scoring deadline begins during server attempt creation, not after rendering. The client deliberately reserves request latency with `visibleSecondsAfterServe`, so its visible whole-second timer can be shorter than 45. Browser time manipulation cannot extend the stored deadline. App-host `Date.now()` prechecks can disagree with DB time at the edge; DB predicates remain the final write gate. Sleeping tabs do not extend server time but currently break client presentation/recovery as F10 describes.

F12 shows why the current latency reservation is materially excessive when a slow request includes pre-attempt work. F13 means the UI does not consistently fail closed when the timer response contract is incomplete.

## Other advisories

- Migration 055 creates `leaderboard_snapshots_course_section_latest_idx` at `db/055:80`; canonical `db/schema.sql:2479` has only the arm index. Keep fresh-schema and migration definitions aligned. This is schema parity, not a demonstrated scoring defect.
- Old random tie-bit calls, balance table and “fixed for term” comments/tests remain after section lookup replaced the draw. Update the current contract and mark retained historical objects explicitly. Preserve the distinct legacy/live arm vocabularies.
- Instructor control copy at `section-timer-toggle.tsx:96` omits Connections from the now-timed list. The meeting document's architectural commentary and older protocol also still describe Connections as universally untimed. Preserve the verbatim transcript and mark commentary as superseded.
- `lib/games/connections.ts:50` attributes the 45-second directive to Prof. Harshit; the supplied records attribute that later directive to the user. Correct attribution without editing the verbatim supervisor transcript.
- Connections selects its timer directly from `resolveArmLever` rather than the binding `resolveLever` game choke point. No simultaneous adaptive/time behavior was observed, but route the fixed Connections window through the shared server lever contract or record a deliberate exception.
- Generic lifecycle/ambiguity telemetry still accepts valid-but-client-selected lever, time limit and other labels; scoring columns and student/course authority remain protected. Treat these fields as untrusted observations or bind them to a signed attempt before using them as authoritative treatment/exposure facts. This is an inherited measurement limitation.
- Prioritize behavioral regressions over additional source-regex assertions: toggle failure/concurrency, signup races, single/late section capture, deadline/guess arbitration, replay after lost response, sleep/reload and section-switch quiz behavior.

## Answers to the three user concerns

1. **Existing logs:** migration 055 does not update/delete events. It does overwrite matching enrollment arms and leaves historical snapshot/exposure sections null. Historical event treatment must be read from authoritative event/attempt/anchor facts, not today's enrollment. Exposure FKs remain valid. Full append-only enforcement is not true because F11 and other inherited update paths remain.
2. **Twenty lectures:** the portal can repeatedly toggle current conditions. Safe transactional switching, race-free enrollment, reliable client reconciliation and an immutable lecture-period treatment ledger are missing. The current implementation cannot be certified as clean crossover support, nor does the transcript establish a crossover analysis protocol. Immutable standings stay fixed within a refresh bucket; a toggle does not rebuild the existing snapshot. The next capture uses the current section label and cumulative section points across releases, not a condition-specific outcome measure.
3. **Connections:** payload-based timer/score spoofing and ordinary replay do not grant a fresh deadline. Unsolved/abandoned attempts contribute zero standings points. Strict lock-time semantics, timeout/guess races, expired reloads and suspended-tab client behavior remain unresolved. A late completion of an already solved board can legitimately retain points; a client timeout badge is not authoritative evidence that the server board was unsolved.

## Acceptance needed after repair

Browser evidence in this review covers the quiz condition-change regression. Connections suspended-tab, reload and concurrent-completion flows were inspected in source but were not exercised in a browser or against concurrent PostgreSQL connections. Those remain explicit verification limits, not passing checks.

Keep repairs scoped and additive. Before commit, obtain a fresh adversarial scoring/auth review. On an isolated database, execute capability-first multi-connection races and actual API/browser recovery flows, including persisted event/attempt/cursor checks. Repeat standalone TypeScript and the relevant tests. No production push, migration application or deployment is authorized by this review.
