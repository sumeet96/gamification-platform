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
