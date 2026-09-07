# Current state — 7 September 2026

## Where we are

The vault line's whole downstream chain was traced end to end this session, and the reason it has
never produced a playable board was found: **it is not a bug, it is two unmet preconditions.** The
sweep cron trigger is live and verified. Two isolation guards shipped. 272 items were approved
(synthetically), 110 roster rows loaded, and the duplicate older source retired. **Login now works** —
`/instructor/courses/11` was reached in a browser, which is the wall that blocked verification all
session. The instructor course page then hit a runtime error that is almost certainly a stale dev
server, not application code (see below).

## Working tree

- Branch `feat/vault-ingestion`, worktree `../Gamification-vault`, Neon branch `vault-dev`.
  Isolation guard passes, including the new bucket check.
- Last commit **`a203f91`** "fix: report a missing vault snapshot as infrastructure, not no groups".
  Before it: `e0c0399` (trigger-boards), `8c74973` (roster), `00d91fc` (synthetic approval),
  `95e07e2` (gitignore CSVs), `ca29a6d` (cron), `1ea235d` (isolation guards), `8a33f4c` (checkpoint).
- **893 tests pass**, `npx tsc --noEmit` clean. Nothing uncommitted.
- `.claude/settings.local.json` (gitignored) holds a permission rule scoped to three scripts.
- **Never `git add -A`** — course-material PDFs live in this tree.

## In progress right now — the thing to pick up first

**`localhost:3000/instructor/courses/11` throws `Jest worker encountered 2 child process exceptions,
exceeding retry limit`.**

Evidence from `.next/dev/logs/next-development.log` (gitignored — may be wiped by a rebuild, so the
key facts are recorded here):

- Log timestamps read `179:07:55`, i.e. **elapsed hours since the dev server started ≈ 7.5 days.**
- The tail is full of `Error: write EPIPE` / `uncaughtException` — the server's stdout pipe is dead,
  the terminal that spawned it is gone.
- The "Jest worker" error is Next.js's own Turbopack worker pool, NOT application code. No app frame
  appears in it.
- Earlier in the same log, unrelated: `NeonDbError: ... TypeError: fetch failed` at
  `app/instructor/page.tsx:26` — the same transient Neon DNS blip seen twice in this session's own
  queries. Transient, not the cause here.

**Diagnosis (high confidence, NOT yet proven): a stale, degraded long-running dev server.** The
process on port 3000 predates this session; a second `npm run dev` refused to start with "Another
next dev server is already running" and named **PID 98876**.

**First action next session:** kill that process and restart, then retry the page.
```
taskkill /PID 98876 /F        # verify the PID first, it will differ after a reboot
npm run dev
```
If the error survives a clean restart, it is real and worth investigating properly — start by
narrowing whether `/instructor` renders but `/instructor/courses/11` does not.

## Decisions made this session

- **`no-groups` now means only what it says.** Graph-based Connections drafting swallowed every
  failure into `{status:'no-groups', proposed:0}`, which reads as a content outcome. Missing
  snapshot -> `snapshot-missing`, anything else -> `draft-error`, and the detail is surfaced in the
  instructor's job row (nothing read the status before, so it would have stopped at the database).
- **The sanitiser redacts on `X-Amz-` / `AKIA` / `Signature=` / a URL-shaped query, NOT a bare `?`.**
  Real JSZip errors ("Corrupted zip ?", "is this a zip file ?") contain `?`; redacting them would
  recreate the exact misdirection the change removes. Caught by review, not by the build.
- **Two guards, not one** — `check-isolation.mjs` stays offline so it can be mandatory before every
  migration; the HTTP token probe lives in `check-deployed-secrets.mjs`.
- **No `PILOT_BRANCH_ID` constant.** Not knowable from this worktree without entering the pilot
  directory (forbidden); a guessed value inside an isolation guard is worse than a documented gap.
- **The 92% MCQ yield figure is retired.** Cite 79% (`gemini-3-flash-preview`) vs 55%
  (`gemini-3.5-flash-lite`) — same snapshot, same 39 clusters, model the only variable.

## SYNTHETIC DATA — read before trusting these columns

- **272 items on `src_5d9b7d9c22eecb8f` were approved by direct database write**, sentinel
  `reviewed_at = '2026-09-07T00:00:00.000Z'` exactly. **No human has read this content.** Reverse:
  `update content_items set reviewed_at = null where reviewed_at = '2026-09-07T00:00:00.000Z';`
- **280 items on `src_63bce89f82024ef9` were retired** as `superseded`, sentinel
  `retired_at = '2026-09-07T01:00:00.000Z'`. They were near-duplicates of the newer run (67 of ~75
  terms shared). Reverse by nulling both columns where that timestamp matches.
- **110 roster rows** in course 11 (`GMF-2026`), rolls G25100–G25209, 0 claimed. Loaded with
  `parseRosterPaste` from `lib/identity/roll-number.ts` — the single normaliser shared with signup's
  claim. Never write a bespoke parser for this; divergence rejects the whole cohort at signup.

## Why no boards exist — both preconditions, neither a bug

1. **Crossword needs ≥4 distinct sources.** Each source is capped at 6/20 = 30% of a board, so 4 is
   the arithmetic floor. `vault-dev` has ONE source with approved eligible terms. **Vault ingestion
   creates one `sources` row per zip upload** (`upload-actions.ts:33`); the pilot had 9 because it
   uploaded 9 PDFs. This is a structural tension between two shipped features, not a defect.
2. **Connections needs the snapshot zip, and this source has none.** Verified against the bucket:
   `GMF-2026/src_5d9b7d9c22eecb8f.zip` -> **NotFound**, while the two older sources' zips are
   present. The source was created by a CLI run that never uploaded its zip — which also explains
   its null `knowledge_index`.

**Neither is fixable by re-running.** The path is a fresh vault upload through the instructor UI
(which stores the zip properly), ideally a few distinct subsets to clear the 4-source floor too.

## Open questions / blocked on

- **The dev-server error above** — restart first, investigate only if it survives.
- **`scripts/reset-password.ts` has NO isolation guard** and hardcodes both the email
  (`sumeet.ndri@gmail.com`) and the password (`123456789`). Run from the pilot directory it would
  reset the real instructor password on the pilot database. It is the only DB-writing script here
  without a guard. Worth fixing.
- **`knowledge_index` is written (`content-processor.ts:1040`) and read NOWHERE.** Write-only column;
  the slice-5 run did not populate it while older runs did. Dead or unfinished — decide which.
- **Only a *test* run of the cron is confirmed green**, not a real scheduled tick. Job 8395327 at
  `console.cron-job.org`. Ignore the 401s before ~11:10 PM UTC on 6 Sep (malformed header, since
  fixed).
- **`SWEEP_TOKEN` rotation is optional** — never typed or transcribed by Claude, but it appeared in
  one browser screenshot on 6 Sep.
- **Pre-existing duplicate `case 'games_stalled':`** in `getGamesMessage`'s switch — unreachable,
  harmless, left alone to avoid widening a diff.
- **Six game tiles have still never been played** by anyone.

## Next 3 actions

1. **Restart the dev server** (`taskkill /PID <pid> /F` then `npm run dev`) and retry
   `localhost:3000/instructor/courses/11`. Login already works, so this is the only thing between
   here and the instructor UI.
2. **Upload a fresh vault zip through the instructor UI** — this stores the snapshot (fixing
   Connections) and, if you upload several distinct subsets, clears the crossword 4-source floor.
3. **Then play a tile as a student**: sign up with `GMF-2026` + any roll G25100–G25209. That single
   pass verifies signup, the roll claim, arm assignment, the dashboard and a game.

## Do not redo

- **Do not suspect cron-job.org of stripping `Authorization`.** Investigated 6 Sep, WRONG. The 401s
  were a malformed header key (`Bearer` instead of `Authorization`) caused by a browser `form_input`
  that wrote the DOM value without firing an input event, so the framework kept the old value and
  the save persisted it. **Verify form state against a fresh page load, never the in-memory form** —
  a screenshot confirmed a fix that had not happened.
- **Do not blame duplicate terms for Connections proposing zero.** Tested 7 Sep: retiring the
  duplicates took usable candidates 15 -> 38 and changed nothing. The cause is the missing zip.
- **Do not re-measure the rerun yield.** 93 mcq + 179 terms = 272 items, 79%, 39/39 work items done.
- **Do not run `neon deploy` without `--env .env.local`** — that is how a dead `SWEEP_TOKEN` shipped
  past 840 green tests on 6 Sep.
- **Do not add `PILOT_BRANCH_ID`** with a guessed value.
- **Do not "complete" the probe matrix** in `check-deployed-secrets.mjs` by sending
  `CONTENTPROCESSOR_TOKEN` to `/process` or `/boards` — it would trigger real work.
- **Do not remove the 404-on-nonexistent-route probe**; without it a catch-all makes every
  "correctly refused" line vacuous.
- **Do not redact on a bare `?`** in the connections detail sanitiser — see Decisions.
- **Do not build a static/uuid claim token for `releaseAsFailed`.**
- **Do not measure against `Ideaverse Lite 1.5.zip`**; do not zip the vault with PowerShell
  `Compress-Archive` without checking path normalisation.
- **`retired_reason` is an allowlist**: `chart-title-term`, `superseded`, `under-determined`,
  `trivia`, `pre-pilot-reset`, `corrected`. `sources.status` permits only
  `pending|processing|ready|failed`.
- **Rejected: separate `batch-resolver` function; GCS/`gcsUri` batch submission** (Vertex-only).
