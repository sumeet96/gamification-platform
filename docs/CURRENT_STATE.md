# Current state — 16 September 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## Where we are

**Temporary serving failures are now distinguishable from real content shortages in the
local release candidate.** All five serving GETs return a stable retryable 503 for
infrastructure/query/mandatory marker failures; only an established thin pool remains
409. Quiz retries before a round starts. Choose the Word preserves the exact active round,
tally and lever state through 503/network/parse failures, and exposes Exit even while a
request hangs. Match, Connections and Crossword return to setup with accurate temporary
copy. Every client validates the render-critical success payload before gameplay.
Specification and evidence: `docs/architecture/serving-failure-recovery.md`.

**Abandoned boards are now recorded everywhere except a mobile OS tab kill, and the foundation for
that remaining case is committed.** Match previously wrote NO scoring
row when a student left a board — the board vanished from the event log, which is the research
deliverable. Two packages closed that: `be057f7` (Gap A, the header Exit button) and `ef909a9`
(Gap B, tab close / refresh / browser Back, via a new `lib/game/use-abandon-on-pagehide.ts`). All
four exit paths across all three board games now write exactly one scoring row plus one `round_stop`.
An abandoned MATCH board scores net zero and is excluded from student-facing statistics; connections
and crossword keep what the student genuinely earned. That difference is deliberate — see "Decisions".

`db/042_add_stale_board_expiry.sql` is applied on the pilot branch. It adds the intentionally empty,
server-owned `board_attempts` lifecycle record and nullable event links needed to close the
mobile-kill gap without treating a client round number as a terminal identity. It is **not wired into
serve, scoring, or cron routes yet**: no stale board currently expires server-side. The next package
must finish the three game-specific finalizers and serialize progress writes against them. The
rejected partial finalizer was removed rather than risk score corruption.

**The quiz no longer over-promises.** `3fc3377` added `GET /api/questions/count` so the setup screen
shows `min(nominal, servable)` instead of the nominal 20. Three other carried-over items were settled
as DECISIONS rather than fixed; `HANDOFF.md` §54 has the arithmetic.

**The pilot's blocker is unchanged and is not technical.** The Business Gamification course still does
not exist in the database. There is one course — `Digital Transformation` (`DT-2026`, id 8), the
retired corpus, 81 content items, 14 approved MCQs, 54 servable term rows. No pilot student can sign
up because there is nothing to sign up to.

## Working tree

The Astra orchestration release is committed and deployed at
`04cfc8778e9c9db36c7c465ce81446ce4ba187c2`. The only subsequent tracked package is the
serving-failure recovery slice described above; use git status/log to resolve its commit
state. That slice explicitly did not authorize a production push. It changes no Neon
function or migration, so function-before-app deployment ordering does not bind.

Session's commits, oldest first: `639b4c0` `ff4806e` `0381adf` `1ed29d9` `be057f7` `cb07f16`
`ef909a9` `9d5cc11` `3fc3377` `6febc3a` `04cfc87`.

`.codex/` is now deliberate project tooling rather than generated bridge output. The active roster and
its boundaries are in `docs/architecture/agent-orchestration.md`; the verbatim-handoff requirement is
in `docs/architecture/agent-handoff-contract.md`. Commit and production push were explicitly
authorized for that orchestration release. No Neon function changed, so it needed no preceding function deployment.
There are 20 native roles. The attempted Gemini bridge/helper were removed after Google's live
subscription response rejected this client; no API-billed fallback was used.

No change this session touched `neon-functions/`, so the deploy-ordering rule never bound. **It binds
again the moment one does:** run `npx neonctl deploy` BEFORE `git push`.

## In progress right now

**Application work is paused at a safe stale-board-expiry foundation.** The serving-failure package went
design challenge → implementation → browser verification → adversarial review → fixes →
second review → full gates. Final gates are 806/806 tests, clean standalone TypeScript,
clean production build and clean diff check. The completed reviewer found no answer-key,
scoring-authority, course-scope or token/marker weakening. A separate Sol security agent
hit the account usage limit and produced no review; do not claim one from it.

Migration 042's static contracts and the board-token extension passed targeted tests; the full suite
passed **806/806**, and standalone TypeScript passed. A post-apply pilot-Neon verification confirmed
0 attempt rows, nullable event links, and all six required indexes valid and ready. There is no browser
validation for this incomplete package.

### Operational recipes that cost real time to learn — reuse, do not rediscover

```bash
# ALWAYS clear .next first. Restarting the dev server against an existing .next
# loses API route registration; only the three PUBLIC routes show it (see Do not redo).
rm -rf .next && PORT=3001 npm run dev

# Live student verification, against the pilot DB, using the reserved roll:
node --env-file=.env.local scripts/check-isolation.mjs      # confirm pilot line FIRST
# ... sign up with rollNumber T808C8, joinCode DT-2026 ...
node --env-file=.env.local scripts/reset-test-pupil.mjs --course 8 --apply   # ALWAYS
node --env-file=.env.local spike-data/purge-anon-test-events.mjs --apply     # see below
```

Baseline to return to after any test run: **3 students / 297 events / 14 anonymous rows**, `T808C8`
unclaimed. Check it before AND after; that is how "left no trace" was proved.

`scripts/reset-test-pupil.mjs` deletes by `student_id` and therefore CANNOT reach rows written with a
NULL student_id. `spike-data/purge-anon-test-events.mjs` (new, gitignored, timestamp-scoped) exists
for exactly those. The 14 older anonymous rows predate this session and must be left alone.

Live harnesses, all gitignored in `spike-data/`: `all-tiles-recon.mjs`, `play-round-walkthrough.mjs`,
`score-integrity.mjs`, `match-attribution-control.mjs`, `connections-complete-probe.mjs`,
`match-abandon-live.mjs`, `abandon-paths-live.mjs`, `setup-count-live.mjs`,
`serving-failure-live.mjs`, `serving-failure-edge-live.mjs`.

## Decisions made this session

- **An abandoned MATCH board scores net zero** (no accrual, no bonus, no floor) while `total`,
  `correctCount` and `pairs` survive for the record. Match has no mistake budget, so keeping accrual
  while dropping the floor would make quitting strictly dominate submitting on a weak board.
  `terminalReason` is a REQUIRED parameter so no call site can silently inherit the ungated behaviour.
- **Connections' quit-to-dodge incentive is deliberately NOT fixed, and must not be "made consistent
  with match".** At 0 groups / 3 mistakes, quitting costs −30 and playing on costs −70. Net-zero would
  make quitting cost 0, taking the advantage from 40 to 70 — the opposite of a fix. In match the
  alternative to abandoning is SUBMITTING (can be positive); in connections it is CONTINUING (can
  reach −70). Revisit only if the leaderboard ships.
- **Crossword needs no terminal-reason gating.** The farm-by-quitting attack was closed 8 Aug by
  scaling `checkBonus`/`timeBonus` by `fractionCorrect`, and `timeBonusFor` is flat inside its window,
  so quitting early buys nothing. Continuing strictly dominates quitting everywhere. Adding net-zero
  would manufacture a dodge and discard entries genuinely solved.
- **Abandoned connections/crossword boards counting in statistics where match's do not is CORRECT**,
  not an inconsistency: connections abandons pay real points (`group_solved` rows are already
  persisted and never retracted), match abandons score zero.
- **`visibilitychange` must never drive the abandon submit.** It fires on an ordinary tab switch and
  would zero-score boards still being played. `pagehide` + unmount only.
- **`event.persisted` is skipped on pagehide.** A bfcache-restorable page may come back with the board
  intact; abandoning it would make the student's real submit fail as a duplicate and destroy completed
  work.
- **`'submitted'` is stored as NULL in `events.terminal_reason`** — `db/011`'s CHECK predates match and
  admits only `('solved','budget','abandoned')`. No migration was needed.

## Open questions / blocked on

- **Mobile abandonment is still not covered.** An OS tab-kill after an app switch often emits only
  `visibilitychange`, which we deliberately do not listen to. Closing it needs **server-side
  stale-board expiry** (sweep board tokens issued and never terminated). This is the honest remaining
  work in this area and matters for ~110 phone-using students from mid-September.
- **The consent copy is LIVE and Prof. Singh has not seen it.** Unblocked only by him.
- **The course-join route has never executed** (`app/api/courses/join/route.ts`, the second arm-draw
  site). Test it the day a second course exists, BEFORE any student joins.
- **The Business Gamification course does not exist.** Blocked on Prof. Singh's decks.
- **Prof. Singh has approved none of the 2×2 design.** Randomisation may ship without him; the
  exposure may not.
- **`.codex/` is approved persistent tooling.** The user authorized this commit and production
  push on 9 September. Stage only named files. Never use the removed paid CLI bridges.

## Next 3 actions

1. **Send Prof. Singh the consent copy and the 2×2 design.** Unchanged, still the critical path.
   `/about#data` is the text; `DECISIONS.md` § "The experimental design is a 2×2 factorial".
2. **Build server-side stale-board expiry**, the only remaining part of the abandonment story and the
   one that covers mobile. A board token issued and never terminated within a window gets swept and
   recorded.
3. **When his decks arrive: create the course and roster, then immediately test the join route**
   against it and confirm `comparison_arm` is non-NULL on a joined enrollment.

## Do not redo

- **Do not diagnose a dev-server 404 as a code defect before `rm -rf .next`.** Restarting against an
  existing `.next` unregisters API route handlers. Only the three PUBLIC routes (`/api/auth/login`,
  `/api/auth/signup`, `/api/auth/logout`) reveal it — every gated route returns proxy's 401 whether or
  not it is registered.
- **Do not probe a route unauthenticated to prove it exists.** `proxy.ts` is deny-by-default and 401s
  BEFORE routing.
- **Do not report a scoring defect before running a capability control on the same instrument.** Seven
  NULL-`student_id` match rows were reported as a data-integrity defect; they were the
  `client_student_id` anti-spoofing guard firing correctly on a forged field in the probe itself.
- **Do not reason ahead of the file on this codebase — the comments are load-bearing.** Three wrong
  escalations this session (the phantom match defect, a claimed "200-question round" that
  `app/quiz/page.tsx:99` already prevented and documented, and a crossword time-bonus exploit closed
  on 8 Aug). Each was contradicted by a comment in the file being discussed.
- **Do not add `points_delta` to `guess_submitted`.** Connections books points to `group_solved` as
  earned and puts only the remainder on `board_complete`; summing over the log already reproduces the
  true net. Adding it would double-count every mistake.
- **Do not merge the stats exclusion across games.** It is scoped to `game_type = 'match'` on purpose:
  connections and crossword already write `terminal_reason = 'abandoned'` on their own rows.
- **Intermittent `getaddrinfo ENOTFOUND api.c-4.us-east-2.aws.neon.tech`** hit several times locally.
  Transient, not app code — retry before investigating.
- Everything in the previous checkpoint's "Do not redo" still stands: no testing unpushed code against
  production; keep the row and mark `'unresolved'` when an arm cannot be resolved; do not delete the
  `wordle`/`fill-blanks` registry entries; do not add `comparison_arm` to `/api/auth/me`; do not filter
  the dashboard grid on `playable`; do not merge `EXPERIMENTAL_ARMS` with `LIVE_EXPERIMENTAL_ARMS`; no
  crossover, no section-level assignment, no stepped wedge, no leaderboard ranked on points.

## Checkpoint � stale-board expiry repair remains blocked (20 Sep 2026)

`5705cf9 feat: expire stale board attempts` is the last committed expiry implementation. Its follow-up repair is **uncommitted and not release-ready**. Do not push it, add a cron secret, or run live test-pupil/browser verification until the findings below are repaired and an adversarial reviewer approves the final diff.

The current repair tree wires request-time expiry and the bounded cron route, immutable attempt snapshots, and per-attempt progress versioning. `npx tsc --noEmit` passed after the latest local edits. The previous full suite passed 824/824 before the newest reviewer-driven Match/Connections changes; rerun `npm test` after completing them. No current browser, cron, or real-data claim is valid.

Open reviewer blockers, in priority order:

1. **Serve-time treatment snapshots:** Match must persist `mode`, effective `lever`, and server-derived `timeLimit` on the attempt and return the persisted/remaining timer on replay. Crossword must resolve and persist its effective `time`/`none`/`unresolved` lever at serve, then both normal and expiry finalizers must use that immutable value. Never re-resolve an arm at terminal time.
2. **Terminal replay:** Match, Connections, and Crossword reject closed attempts before their committed-result readback paths. A retry after a lost terminal response must return the attempt-owned completion facts; Crossword also needs its persisted completion grid/reveal. Non-terminal operations must continue rejecting closed attempts.
3. **Connections concurrency:** Guess requests now carry `progress_version`, lock and increment the attempt, and stale requests reload. Finish source-level and real-DB verification that rejected claims cannot write either `guess_submitted` or `group_solved`; both events must source identity/course/round from the locked attempt, never request fields. The obsolete unlinked `insertGroupSolvedIfMissing` recovery path was removed locally.
4. **DB deadline:** Match, Connections, and Crossword final claim predicates now distinguish expiry (`expires_at <= now()`) from ordinary/pagehide (`expires_at > now()`) using DB time. Preserve this condition in every future edit.
5. **Replay state:** Match replay now returns its acknowledged placements and client reconstructs the remaining bank. It also returns a DB-derived `remainingTimeSeconds`; validate the new response contract and timer behavior. Connections replay returns solved groups, mistakes, and progress version.

Current working tree includes unrelated UI/analytics/public-route work (`app/layout.tsx`, `app/login/page.tsx`, `app/components/`, `app/demo/`, `lib/analytics/`, `lib/site/public-routes.ts`, and their tests). It was not part of expiry work. Do not revert, stage, or include it in an expiry commit. Stage named expiry files only after the final review.

Before deployment: run `git diff --check`, `npx tsc --noEmit`, `npm test`, the adversarial scoring/auth review, isolation check, then browser and cron verification with T808C8; clean it with the documented reset/purge scripts. Production still needs `CRON_SECRET` added and a deployment that reads it, but do that only after code approval.

## Checkpoint — two-arm leaderboard and selected-deck releases (24 Sep 2026)

This section supersedes the older 2×2 and upload-triggered-generation descriptions above. The user reported Prof. Singh's 22 Sep request for timer-on versus timer-off, with the same arm-specific leaderboard in both conditions, and for question releases generated from an explicit set of uploaded PDF decks. This is an implementation draft, not documented supervisor approval.

The uncommitted tree now contains section-balanced two-arm assignment; reusable PDF deck registration; immutable selected-source manifests and release-owned candidates; six-game publication readiness with atomic active-release switching; candidate review controls; same-arm positive-score top-five standings with ties, 09:00/14:00/20:00 IST immutable snapshots, and one acknowledgement per student and snapshot. Published content is frozen by db/046. Quiz answers now require a single-use, student/course-bound serve anchor; the server sets a fixed timed-item deadline and the database scores late answers wrong. The former release's items/boards remain for history and issued attempts. The old comparison-arm column remains for historical analysis.

`db/044`, `db/045`, and `db/046` were applied only to isolated Neon branch `two-arm-release-verify` (`br-falling-leaf-axroefoc`). 044 preflight and rollback probes passed for balance, weak-publication rejection, and arm-isolated exposures. 045 rollback probes passed for on-time scoring, late-answer rejection, replay idempotency, and zero retained probe rows. 046 rollback probes passed for candidate-review capability and published-item/board mutation rejection; facility statistics remain writable. **No pilot migration, Neon function deploy, app push, or production exposure occurred.** Final local checks: 843/843 tests, `npx tsc --noEmit`, `npm run build`, and `git diff --check` passed after the fixed quiz timer change.

Remaining release gates: the leaderboard snapshot query still uses `events.created_at` rather than a verified committed-event-time cutoff and materializes lazily across separate statements. Do not expose standings until this is fixed and independently reviewed. The serial multi-deck generation request still needs a measured deployed non-production run or a resumable job flow; a Vercel/Neon timeout can strand a candidate. Run the 1/2/4 then 4/5/6/7 selected-deck sequence, all-six-games browser walkthrough, old-attempt/replay and stale-board-expiry checks on a non-production course. Obtain Prof. Singh's documented design/leaderboard approval, complete roster names and sections and consent, and perform isolation/database preflights before any pilot migration or deployment. Deploy the Neon function before the git-connected app.

Pre-existing uncommitted stale-board expiry and unrelated Amplitude/demo changes remain in this shared tree. Preserve them and stage only named files if a later commit is authorized.

## Checkpoint — timer treatment repair (24 Sep 2026)

The user clarified that Digital Transformation content and the dummy roster are the pilot build environment. Real course material and roster are planned for 5 October; the user reports supervisor approval is documented and owns the exposure process. The about/consent page already describes the two timer arms and same-arm first-name leaderboard.

Word, Match and Crossword timer-treatment gaps from independent review were repaired locally. Word and Match now have server-owned deadlines; Crossword has no clock or time bonus for timer-off. Migrations 047 and 048 are in db/schema.sql and were applied only to isolated Neon branch two-arm-release-verify. Postflight verified the new columns, function, indexes and validated Match constraint. No pilot database migration, function deployment, app push, commit or student exposure occurred.

Current local checks: 857/857 tests, npx tsc --noEmit, npm run build and git diff --check pass. A fresh independent review of the final timer changes is pending. The leaderboard snapshot still lacks a verified committed-event-time cutoff. Selected-deck generation timing, the requested mixed-day deck sequence, all-six-game browser walkthrough, and old-attempt/expiry replay still require real-data verification.

## Checkpoint — recovery work after usage interruption (24 Sep 2026)

This checkpoint supersedes the older test counts and migration status above. The two-arm selected-deck release and leaderboard work is still uncommitted and not deployed. Digital Transformation content and the dummy roster remain the pilot build environment; the user reports supervisor approval is documented and owns the student exposure process.

Quiz recovery now uses db/049 to retain one open item across release changes and to finalize an elapsed item as wrong. The migration was applied only to isolated branch two-arm-release-verify after a zero-duplicate preflight; rollback-only database probes passed and left no probe rows. Word recovery uses db/050 for one open attempt per student/course and request-time finalization after a timed deadline or 24-hour time-off lifecycle. The read-only preflight found no conflicting open markers, but automatic approval review rejected the isolated migration write when the reviewer hit a usage limit. The write did not execute. Do not bypass approval review by applying the same SQL through another path. Word serving fails closed until this index is present.

Crossword's visible timer now resumes from server elapsed time. The about copy describes the two arms and first-name same-arm leaderboard. Amplitude public analytics waits for the auth check, disables automatic tracking, and avoids student pageviews after tab/account transitions. Latest local checks: 865/865 tests, TypeScript, production build, and git diff --check passed. No browser or real generated-data walkthrough, pilot migration, Neon function deployment, app push, or commit occurred.

Remaining technical work: get db/050 through normal approval review and verify it on the isolated branch; resolve Match abandon ranking; enforce a committed-event-time snapshot cutoff (the current lazy route uses events.created_at); measure multi-deck generation; run the 1/2/4 then 4/5/6/7 sequence, six-game browser walkthrough, and old-attempt/stale-expiry replay; obtain independent final scoring/auth review. The user has been asked which Match quit scoring rule to use.

### Dummy roster section inventory (24 Sep 2026)

Read-only isolated-branch inspection found 111 named Digital Transformation roster rows, all missing section; three are claimed. The leaderboard completeness gate correctly hides standings for this course. The instructor roster now shows sections and supports bulk filling missing sections from explicit roll lists, including claimed rows, without overwriting a section or changing the timer assignment. Local TypeScript, seven existing signup/roster tests, and git diff --check pass for this addition. No roster row was written because automatic approval review for the isolated Neon branch is unavailable after its usage limit interruption.

### Match quit standing rule (24 Sep 2026)

The user chose a -20 leaderboard contribution for an abandoned Match board, equal to its timed-out board penalty even after partial placements. Version v2 of the leaderboard scorer applies this once on an abandoned board_complete row and ignores its pair rows; ordinary Match game score and event facts remain intact. Focused leaderboard tests, 866/866 full tests, TypeScript, production build, and git diff --check pass. An independent review is pending; no commit or deployment occurred. No further user decision is needed for current implementation work.

### Match timeout and roster review repair (24 Sep 2026)

Independent review found that timeout had replaced acknowledged Match placements with synthetic nulls, losing partial-solve facts. The finalizer now records real saved placements and correctness with zero pair payouts, false board success, and fixed -20 board score. Replay returns the same timed-out score, and the client excludes it from adaptivity success. Review also found that post-claim section fill could move a live timer-arm student between balance strata; the action now skips claimed time-tight/time-off enrollments while allowing the current three legacy time-generous dummy claims. Independent source re-review found no concrete defect in these repairs. Final local checks: 870/870 tests, TypeScript, production build, git diff --check. No live attempt/browser verification, database write, commit or deployment occurred.

### Feature-branch checkpoint (24 Sep 2026)

The two-arm study, selected-deck releases, recovery repairs, and roster section tools are committed as `82508f8` on `codex/two-arm-selected-releases`. This feature branch has not been merged or deployed. The latest local checks passed: 872/872 tests, `npx tsc --noEmit`, `npm run build`, and staged diff check. An independent pre-commit review found a Crossword answer-key exposure on forged `solved` completions; the fix was independently re-reviewed with no remaining P0/P1 in those paths. Forged-completion/replay requests have not been exercised end to end against a live database.

Migrations 044-049 have been applied only on isolated Neon branch `two-arm-release-verify` (`br-falling-leaf-axroefoc`). Migration 050 remains unapplied because automatic approval review rejected the isolated write when its reviewer reached a usage limit; do not reroute the same write around that review. No pilot database migration or Neon function deployment has occurred. The feature branch has a known P1 leaderboard snapshot race: it uses event creation time and lazy separate statements rather than an exact committed-event cutoff. Multi-deck generation timing and the 1/2/4 then 4/5/6/7 sequence, all-six-game browser walkthrough, and old-attempt/stale-expiry replay remain unverified with real data. The public demo and Amplitude changes are a separate uncommitted worktree slice.

### Isolated migration 050 applied (24 Sep 2026)

After the automatic approval review limit reset, the read-only preflight on Neon branch `two-arm-release-verify` (`br-falling-leaf-axroefoc`) found zero duplicate open Choose Word attempts, no existing 050 index/function, and all prerequisite columns. Migration `db/050_word_one_open_attempt.sql` was then applied on that isolated branch as one transaction through the normal Neon tool. Read-only postflight confirmed `events_word_one_open_attempt_uidx`, `expire_elapsed_word_attempt(text,bigint,integer)`, and zero duplicate open-attempt groups. No pilot/main database migration or function deployment occurred. This was schema verification only; no real-data Word browser or expiry walkthrough was performed.
