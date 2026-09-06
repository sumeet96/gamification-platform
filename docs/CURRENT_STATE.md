# Current state — 6 September 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## Where we are

**Every enabled game tile has now been opened and played as a real student.** That was the last
standing item in the "verified by API call only" category: `HANDOFF.md` §47 recorded that five of the
six tiles had never been opened in a browser, and §50 (written today) closes it. All six —
quiz-normal, quiz-rapid, match, choose-word, connections, crossword — render and play at 1280×900 and
390×844 against the pilot Neon DB, with no horizontal overflow and no non-2xx responses.
**Rendering is what was verified. Scoring, submission and the round-completion path were NOT** — the
walkthrough opens each tile and starts a round, it does not finish one.

**Factor B randomisation remains live and correct** (shipped 1 Sep, package P3). Today's test signup
drew `time-tight` + `comparison-shown`; the 1 Sep test drew `time-off` + `comparison-hidden`. Both
the treatment-side and control-side cells of the 2×2 have now been observed writing distinct strings
rather than collapsing to NULL.

**The pilot's blocker is unchanged and is not technical.** The Business Gamification course still
does not exist in the database. There is one course, `Digital Transformation` (`DT-2026`, id 8), the
retired corpus. No pilot student can sign up because there is nothing to sign up to.

## Working tree

Branch `main`. **One commit ahead of `origin/main`, unpushed:** `639b4c0`
`docs: record the all-tiles browser verification, and a 404 that was not a bug`.

**Uncommitted:** `AGENTS.md` only — two entries rewritten during this checkpoint because the session
overtook them. The "most tiles have never been opened as a student" claim in §"What we're building"
is now false and was rewritten; the "open a browser" rule gained the new harness and the dev-404
caveat. Both are correct as written and just need staging by name.

**PUSHING `main` DEPLOYS PRODUCTION** (git-connected). Neither `639b4c0` nor the `AGENTS.md` edit
touches `neon-functions/`, so no `npx neonctl deploy` is required before pushing these. That
exemption does not survive the next code change — check again.

`AGENTS.md` + `CLAUDE.md` are 250 lines combined against a documented ~200 target. It was already
247 before today. Not urgent, but do not add to them without trimming.

## In progress right now

**Nothing is interrupted.** The session completed its arc: verify → diagnose → record → commit.

The verification harness is `spike-data/all-tiles-recon.mjs` (new, gitignored, like its siblings).
It signs up against a reserved roster row, opens all six tiles, clicks the start affordance, and
dumps per-tile button/input inventory, body text, horizontal-overflow measurement, console errors and
any ≥400 responses. 26 screenshots in `spike-data/shots/all-tiles/`.

The reusable recipe, which is not obvious and cost real time to get right:

```bash
node --env-file=.env.local scripts/check-isolation.mjs     # confirm pilot line FIRST
rm -rf .next && PORT=3001 npm run dev                      # see "Do not redo" on why rm -rf
# pre-warm routes with curl, or the first cold compile (5-6s) outruns the script's waits
BASE_URL=http://localhost:3001 STUDENT_EMAIL=recon-tiles@example.com \
  STUDENT_PASSWORD=recon-verify-2026 STUDENT_ROLL=T808C8 JOIN_CODE=DT-2026 \
  node spike-data/all-tiles-recon.mjs
node --env-file=.env.local scripts/reset-test-pupil.mjs --course 8 --apply   # ALWAYS
```

`T808C8` is the reserved test pupil for course 8. It is **unclaimed again** — the purge ran and the
database is back at its exact baseline of **3 students / 297 events**. Verify with a count before
and after any future run; that is how today's run was proved to have left no trace.

## Decisions made this session

- **The `/api/match/board` 404 was NOT reported as a defect, because it was a stale Turbopack dev
  cache.** Both `/api/match/*` routes 404'd while every sibling game route served 200; the route file
  exists, exports only `GET`, contains no 404 path, its imports all resolve, and nothing in
  `next.config` or `.gitignore` excludes it. It reproduced deterministically under `curl`, and the
  RSC payload showed Next resolving to `/_not-found` — the segment was genuinely unregistered.
  `rm -rf .next` and a restart made it serve a real board immediately. No code was changed.
- **The quiz question-count mismatch was listed, not fixed** — AGENTS.md's "problems found outside
  the request get listed, not fixed in the same pass". See "Open questions".
- **`AGENTS.md` was rewritten rather than softened** where the session falsified it, per the
  checkpoint rule. The history stays in `HANDOFF.md` §47, which is marked superseded with its
  original 20 Aug framing intact.
- **`HANDOFF.md` §50 was delegated to `scribe`** with a brief carrying every fact, then read back and
  verified before commit. Both edits landed as specified.

## Open questions / blocked on

- **Quiz-normal advertises 20 questions and delivers 14.** `app/game-setup/page.tsx` shows "Normal
  Mode — 20 questions"; the round renders "QUESTION 1 OF 14", because only 14 approved MCQs exist.
  Rapid (10) is consistent only because 10 ≤ 14. The advertised round length is never reconciled
  against the servable pool. Cosmetic on the retired corpus; it will mislead students if the Business
  Gamification pool lands smaller than a round. **Unfixed — the user's call on whether to fix now or
  wait until the real pool size is known.**
- **Submission and scoring are still unexercised through the UI** for all six tiles. Today proved
  boards render, not that finishing one scores correctly.
- **The consent copy is LIVE and Prof. Singh has not seen it.** Unblocked only by him.
- **The course-join route has never executed.** `app/api/courses/join/route.ts` is the second
  arm-draw site. Test it the day a second course exists, before any student joins.
- **The Business Gamification course does not exist.** Blocked on Prof. Singh's decks.
- **Prof. Singh has approved none of the 2×2 design.** Randomisation may ship without him; the
  exposure may not.

## Next 3 actions

1. **Stage and commit the `AGENTS.md` edit by name** — `git add AGENTS.md`, never a broad `git add`
   (course-material PDFs sit in the working tree). Then decide whether to push; `639b4c0` is also
   waiting and pushing deploys production.
2. **Send Prof. Singh the consent copy and the 2×2 design.** Still the critical path. `/about#data`
   is the text; the design is `DECISIONS.md` § "The experimental design is a 2×2 factorial".
3. **Extend `all-tiles-recon.mjs` to complete a round** on at least one tile per scoring shape, so
   submission and scoring stop being API-level claims the way rendering just did. That is the same
   category of gap §50 closed, one layer down.

## Do not redo

- **Do not diagnose a dev-server 404 as a code defect before clearing `.next`.** A whole route
  segment was unregistered by a stale Turbopack cache today. This cost most of the session.
- **Do not probe a route unauthenticated to prove it exists.** `proxy.ts` is deny-by-default and
  answers 401 *before* routing, so every path under the gate returns 401 whether or not a route
  exists behind it. Today that invalid control nearly confirmed a phantom bug. Only an authenticated
  request distinguishes the two.
- **Do not conclude a tile is broken from a blank pane without reading the screenshot.** Two desktop
  panes came up empty and were mid-fetch ("Preparing board…"), not failing — the script's 6s wait
  simply lost to a 5–6s cold compile. Which tile blanks varies run to run; that variance is the tell.
- **Do not run the recon without purging afterwards.** `scripts/reset-test-pupil.mjs --course 8
  --apply`. It has a dry-run mode by default; use it to preview the row counts first.
- **Do not report `spike-data/` files as uncommitted work.** The whole directory is gitignored by
  design, matching the existing walkthrough scripts.
- Everything in the previous checkpoint's "Do not redo" still stands: do not test unpushed code
  against production; do not fail a submission when the arm cannot be resolved (keep the row, mark it
  `'unresolved'`); do not delete the `wordle`/`fill-blanks` registry entries; do not add
  `comparison_arm` to `/api/auth/me`; do not filter the dashboard grid on `playable`; do not merge
  `EXPERIMENTAL_ARMS` with `LIVE_EXPERIMENTAL_ARMS`; no crossover, no section-level assignment, no
  stepped wedge, no leaderboard ranked on points.
