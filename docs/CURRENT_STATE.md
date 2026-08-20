# Current state — 20 August 2026

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## THE PILOT SUBJECT CHANGED — read this before acting on anything below

**The pilot is now an elective on Business Gamification, not Digital Transformation** (20 Aug 2026,
`HANDOFF.md` §39). Prof. Singh, ~110 students and the mid-Sept 2026 start are all unchanged. **The
corpus changed; the artifact did not** — auth, roster, arm assignment, event logging, scoring, the
game engine and both browser harnesses are unaffected.

**This branch (`business-gamification`) exists for that work.** `main` is untouched and still
describes the Digital Transformation pilot, which still runs: course 8 `DT-2026`, its 9 sources, 81
items and boards all stay live. Nothing is being torn down.

**Obsoleted immediately: "fix the 8 leakers, then approve content."** It had been the #1 next action
since §36. Those stems are Digital Transformation content and the pilot will not be taught from them.
The 11 pending items and 6 unassembled Connections drafts are in the same position. Stopped, not
half-finished — do not pick that task back up on this branch.

**The new requirement is two source KINDS feeding one course:** Prof. Singh's PDF decks plus an
Obsidian vault the user is building from *Business Gamification for Dummies* (the book itself cannot
be uploaded). **No knowledge-repository ingestion path exists.** Everything today assumes one
uploaded PDF per source. PDF stays the declared fallback — a vault can be compiled to PDF — so this
is a lead-time risk, not an existential one.

## Where we are (platform — all still true)

**The artifact has been opened in a browser for the first time, and it works.** Both the instructor
flow and the student flow were driven end to end with Playwright against the running dev server and
the pilot Neon DB. Twenty checks pass across a desktop (1280×900) and a phone (390×844) viewport.
Screenshots are on disk in `spike-data/shots/` — they are the first visual evidence this project has
ever had, and they are worth looking at before trusting any prose here.

**Verified working, seen rendered, not inferred from a 200:** the instructor course page (upload
panel, review queue at 11 pending / 68 approved, Game Boards panel with all 9 sources), the
Connections instructor page (Existing Boards, Draft Groups, edit affordances), student signup, the
dashboard (six enabled tiles, Fill-in-the-Blanks and Wordle correctly "Coming Soon"), and **a pooled
crossword board fully playable at both viewports** — 17 across, 13 down, active-clue highlight, zoom
control, Check/Solve, clues visibly spanning multiple decks.

**One real defect was found and fixed** (`2eb2636`): four student-signup fields were `required` in
the DOM but optional in the API. Everything else that failed was either a bug in the test harness or
transient Neon flakiness. **The mobile risk turned out smaller than feared** but is not zero — see
"Open questions".

## Working tree

- Branch `main`, in sync with `origin/main` and fully pushed.
- Clean apart from the deliberate untracked `docs/meeting/Aug 11 at 4-03 PM.m4a`.
- Last three commits:
  - `f9b3705` docs: checkpoint 20 Aug — first browser run, and the app was fine
  - `2eb2636` fix: signup required four fields the API treats as optional  ← this session
  - `7a31b84` docs: point the checkpoint at its own commit
- **593 tests pass. `npx tsc --noEmit` clean.** `npm run build` is NOT a type gate.
- **`spike-data/` is gitignored** — the two walkthrough scripts below will NOT survive a fresh clone.

## In progress right now

**Nothing is mid-edit.** The signup fix is committed, reviewed by both `reviewer` and `codex-review`,
and the one MED finding is addressed in the same commit.

Everything is committed and pushed. Two browser harnesses now exist and both pass. Neither is in git:

- `spike-data/browser-walkthrough.mjs` — instructor flow. Read-only by default.
  `WALKTHROUGH_EMAIL=sumeet.ndri@gmail.com WALKTHROUGH_PASSWORD=… node spike-data/browser-walkthrough.mjs`
- `spike-data/student-crossword-walkthrough.mjs` — signup → dashboard → crossword, desktop **and**
  phone viewport, with console-error capture.
  `STUDENT_EMAIL=… STUDENT_PASSWORD=… STUDENT_ROLL=… node spike-data/student-crossword-walkthrough.mjs`
  Flags: `--skip-signup` (log in as an existing account), `--minimal` (leave all four optional
  demographic fields blank — the standing regression check for `2eb2636`).

Both need the dev server up on `:3000` and drive the **installed Chrome** (`channel: 'chrome'`), so
no 150 MB Playwright download is required. Playwright resolves from the npm `_npx` cache.

## Decisions made this session

- **The signup UI was changed to match the API, not the reverse** — `/api/auth/signup` coerces phone,
  dob, gender and education to `null`, and `handleSubmit` validates none of them, so the native
  `required` attribute was the only thing making them mandatory. Removed from those four; the 10
  genuinely-mandatory controls keep theirs.
- **DOB is optional as an INTERIM default, explicitly not a settled ruling** — `db/schema.sql:34` and
  `db/001_add_students.sql:28` both annotate the column `-- age covariate for the research`. Caught
  by `reviewer` as a MED against a comment that had claimed "the study needs neither". The comment in
  `app/signup/page.tsx` now records the contradiction rather than resolving it unilaterally.
- **No second instructor account was created.** The checkpoint's premise that there was no seed
  account was wrong; see "Do not redo".
- **A test student is created by browser signup, not by direct SQL**, so the roster-claim CTE, the
  arm draw and `consented_at` are all exercised for real.

## Open questions / blocked on

- **Snapshot the Obsidian vault, or read it live?** Undecided by the user. The recommendation on
  record is **snapshot**: this project's data discipline assumes content is immutable once played —
  items are retired and never deleted so `events.content_item_id` cannot dangle, because the event
  log is the deliverable. A live vault mutates under boards students have already played, and events
  referencing a note that has since changed stop meaning what they meant. A dated snapshot as one
  `source` preserves that and matches the existing model.
- **Demand characteristics.** Participants will be studying gamification while being gamified, and
  will recognise points, streaks and time pressure as course concepts. A risk to any engagement
  outcome, and arguably interesting in its own right. Needs Prof. Singh.
- **Does Prof. Singh want age as a covariate?** If yes, DOB needs real client-side validation with a
  visible error message plus a superseding note on the schema annotation — **not** a restored bare
  `required`. There is **no profile or account route anywhere in `app/`**, so a student who skips DOB
  at signup can never supply it later; with ~110 students from mid-Sept a sparse age covariate is
  unrecoverable. Only Prof. Singh unblocks it.
- **Mobile crossword is playable but cramped.** No horizontal body overflow at 390 px
  (`documentElement.scrollWidth === clientWidth`), the grid pans inside its own container and the
  zoom control (28/36/44 px) works. But at the default 36 px only roughly a third of a wide board is
  on screen. That fraction was **eyeballed from a screenshot, never measured** — instrument the grid
  container's `scrollWidth` per zoom step before claiming a number.
- Carried forward, unchanged: **the independent variable is still undecided**
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent, longest-lead item);
  **the 8 source-leaking items are still unfixed** (visible in `d-…`/`02-course-page.png` — "According
  to Slide 5", "shown in Exhibit 8"; run `node --env-file=.env.local spike-data/leakscan.mjs`);
  `retired_reason` hardcoded to `'superseded'` (`app/instructor/courses/[id]/actions.ts:68-76`),
  unrecoverable retroactively; concurrent uploads in one subject can each leave their board set live;
  6 Connections drafts remain; no change-password route; ToS links are `href="#"`; pilot DB is
  us-east-2 (~200 ms for an Indian cohort inside a *timed* manipulation).

## Test data now in the pilot DB — READ THIS BEFORE ANALYSING ANYTHING

**3 of 110 roster rows are claimed and none of the students are real.**

| roll | email | arm | note |
|---|---|---|---|
| `G25001` | `aarav@gmail.com` | time-generous | pre-existing dummy |
| `G25002` | `walkthrough.g25002@example.com` | time-generous | created this session, full demographics |
| `G25003` | `walkthrough.g25003@example.com` | time-generous | created this session, **all four demographic fields null** |

115 events total. `G25002`/`G25003` contributed `session_start`, `board_served`,
`board_token_issued`, `round_start`. **They cannot be deleted while their events exist** — `events`
has an FK to `students`. All three drawing `time-generous` is chance, not a bug: `EXPERIMENTAL_ARMS`
holds exactly two arms and `randomInt` measured 0.4984/0.5016 over 20 000 draws.

**No real student has signed up; the point of no return has NOT passed.**

## Next 3 actions

1. **Decide snapshot vs live vault, then design the knowledge-repository source kind.** This gates
   everything else on this branch and nothing has been built yet. The recommendation on record is
   **snapshot** (see "Open questions"). The design has to answer: how a vault becomes one or more
   `sources` rows, and **what replaces `page` as the provenance unit** — clue minting refuses any
   item without one, and that rejection happens before a model is called, so it presents as a
   silent zero-token failure. Start from `docs/architecture/local-models-and-ingestion.md` and
   `docs/architecture/generator-spec.md`.
2. **Send the between-arm brief to Prof. Singh** (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`),
   now carrying three questions rather than one: the independent variable, the DOB covariate, and
   **the demand-characteristics risk of teaching gamification through a gamified tool.** Mid-September
   is close and the point of no return is the first real student signup.
3. **Browser-test the other five tiles as a student** — quiz (normal and rapid), match, word and
   Connections have still never been opened. Extend
   `spike-data/student-crossword-walkthrough.mjs`; it already handles login, both viewports and
   console-error capture, so only the per-tile assertions are new. This is subject-independent, so it
   is worth doing regardless of how the corpus question lands.

## Do not redo

**From this session:**

- **Do not create a second instructor account.** The premise that there was no seed account was
  wrong: the sole instructor is `i_vCsfW_NCDgaZTr3W` / `sumeet.ndri@gmail.com`, which is the user's
  own, and it owns course 8 and all 9 sources. A new instructor is redirected straight out of
  `/instructor/courses/8` by the `instructor_id = instructor.id` guard (`page.tsx:46`) and would fail
  every check after login.
- **Do not "fix" the missing `Rebuild games` button.** Its absence is correct. `canRebuild` is true
  only for `games_failed | games_partial | games_stalled | not_attempted` (`page.tsx:191-195`);
  all 9 sources are `games_ready`, so zero buttons render. The original assertion in
  `browser-walkthrough.mjs` was wrong and is now fixed to assert the contract instead.
- **Do not chase a `NeonDbError: fetch failed` on a page that rendered before.** Three connections-page
  checks failed on one run and passed clean on the next with no code change. Retry first.
- **Do not restore a bare `required` on phone/dob/gender/education** — see "Open questions".
- **Do not assume a silently-unsubmitting form means a dead button in a real browser.** Headless
  Chrome swallows native validation; a real user gets the "Please fill out this field" bubble and is
  scrolled to the control. The mismatch was real, the severity was lower than first reported.
- **Do not run `codex-review` with course recordings in the working tree.** `codex exec review
  --uncommitted` scopes to the whole tree and swept up `docs/meeting/Aug 11 at 4-03 PM.m4a`; the path
  went to an external endpoint. Stash or move recordings first.
- **Do not re-verify that the arm randomiser is balanced.** Measured this session: 0.4984 over 20 000
  draws, two arms only.

**Carried forward:**

- Do not re-run a whole-codebase "simplification" sweep — done, and `lib/` is 51% comments.
- Do not send four review agents at the whole codebase in parallel — all four died on a session limit.
- Do not trust "0 tokens" as evidence a model failed — check `spike-data/repro-crossword-stage.mjs`.
- Do not run `backfill-provenance.mjs --commit` without `--from-artifact`.
- Do not expect a rebuild to recompose existing boards — rebuilds are INCREMENTAL since `c28d4e1`.
- Do not assume the serving path cares about `source_id` — it does not.
- `crossword/submit` does NOT filter on `crossword_boards.retired_at`, deliberately.
- Do not claim "≤20% repeated" in the paper without qualification — the cap is pre-attrition.
- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students`; do not write `students.roll_number` from the body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`–`db/029`; all applied and idempotent.
- Do not extract a shared candidate-terms query module; do not implement shared-head-noun rejection;
  do not "fix" `IN_SCOPE_BOARD_IDS`.
- Do not add a row-level `reviewed_at` filter to the board routes — gate whole boards.
- Do not fix the `sources.subject` join-code collision here — separate ticket.
- **Claude Code cannot run `neonctl deploy`, and cannot copy a secret between files** — a human must.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.

## Deployment state

`neon-functions/content-processor.ts` is deployed and **current** as of `c28d4e1` — unchanged this
session. Deploy with:

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

`--env .env.local` is required; it rewrites 7 variables in `.env.local`; confirm `DATABASE_URL` is
still the **pooled** host afterwards. A human must run it.
