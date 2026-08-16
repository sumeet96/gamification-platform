# Current state — 16 August 2026 (late evening)

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**Features A and B are complete, reviewed and deployed.** Roll-number identity (A0–A5) and upload
status polling (B1–B3) are all shipped. On top of them this session added three things the pilot
actually needed: instructors can **edit** a generated question, there is an **Approved** tab that can
send items back to pending, and the review queue is now **scoped per instructor and per course**, so a
second instructor's approvals are separate by construction.

**The generation prompt no longer cites slides, and that fix is deployed.** It was producing
"According to Slide 2, which of the following…" — unanswerable for a student with no deck in front of
them. The Neon compute function was redeployed at the end of the session, so *new* uploads are clean.

**What is not done:** 5 existing MCQs in the live bank still carry slide references (unreviewed, no
events, so the new Edit control fixes them in place). The contrast brief is written and unsent. The
content bank is partial — 81 items from 5 successful uploads, with 4 uploads failed, most likely the
Gemini free-tier cap.

**The pilot database is no longer empty.** It holds 1 instructor, 1 course, 9 sources and 81 content
items — but **still 0 students and 0 roster rows**, so the point of no return is uncrossed.

## Working tree

- Branch `main`, **in sync with `origin/main`** at `5d5fce0`. Nothing uncommitted.
- Last three commits:
  - `5d5fce0` feat: scope the review queue per instructor and course, and add an approved view
  - `9030574` feat: instructors can edit generated questions; stop the prompt citing slides
  - `c6ff1e8` docs: correct the premature "B1-B3 done" record
- Only untracked file is `docs/meeting/Aug 11 at 4-03 PM.m4a`, deliberate (the `.txt` transcript is
  committed; the audio is not). **Stage by name — never `git add -A`.**
- **482 tests pass** (`npm test`). `npx tsc --noEmit` clean. `npm run build` is NOT a type gate.

## In progress right now

**Nothing is mid-edit.** The session ended on a clean tree with everything pushed.

The one loose thread is verification, not code: the prompt fix is **deployed but its output has never
been observed**. Proving it needs one real upload, which costs a Gemini call against a free tier that
already failed 4 of 9 uploads today. Either burn one deliberately, or watch the next real upload — a
leak would be visible immediately in the review queue, and the validator logs its rejects with the
rule that fired.

## Live environment facts (verified this session, do not re-derive)

- **Production is the pilot database.** Confirmed empirically: logging into the deployed site returned
  instructor id `i_vCsfW_NCDgaZTr3W`, the same row as the pilot DB. Production's `DATABASE_URL` is a
  *Sensitive* Vercel var and **cannot be read back**, which is why this was settled by login rather
  than by inspection.
- **Vercel auto-deploys from GitHub `main`** (alias `gamification-platform-git-main-…`). Pushing is
  deploying. Watch for red builds — three failed silently earlier today.
- Instructor `sumeet.ndri@gmail.com`, course id `8`, join code `DT-2026`. The password was reset this
  session; the value was given in chat only and is deliberately in no repo file. **There is no
  change-password route anywhere in the app**, so whatever is set stands until one is built.
- The Neon function URL is stable across redeploys (derived from branch + function name), so
  `CONTENTPROCESSOR_URL` did not need updating.
- `a4-verify` Neon branch still exists as a playground: 5 student accounts, roster fully claimed. Its
  shared password is in the gitignored `.env.a4verify`.
- A 110-row dummy roster sits at `C:\Users\96sum\Downloads\XLRI Research\dummy-roster-110.csv`
  (outside the repo, so it cannot be committed). Rolls `G25001`–`G25110`. Pasting it yields
  **110 added / 1 unreadable** — the header row, rejected `no-digit`, which is correct.

## Decisions made this session

- **Question editing, not a prompt-editing UI** — a user-editable prompt would make the generation
  procedure unstateable in the paper, since items from different weeks would differ with no record.
  Editing is per-item and auditable. The prompt-UI idea is recorded as deferred with its costs.
- **An edit to an item that already has events never mutates it** — `events.content_item_id` is the
  research dataset, so rewriting a stem or answer under existing responses would silently change what
  those events mean. Such items are retired (`retired_reason = 'corrected'`) and replaced.
- **The events guard lives inside the write**, as `where … and not exists (select 1 from events …)`,
  not as a separate read. Two reviewers independently found the read-then-write race.
- **Retire-and-replace is one statement** (`with retired as (update …) insert … select from retired`),
  the same idiom as the signup claim CTE, so a failed insert cannot leave a question retired with
  nothing live in its place.
- **`empirical_p` and `p_responses` are NOT carried onto a replacement**, though every other
  calibration and provenance column is. They are observed facility backed by events that stay attached
  to the old id; copying them would assert responses the new row never had.
- **Un-approve does not get retire-and-replace** — it changes what is servable going forward; the
  wording never moves, so past events stay valid.
- **`sources.course_id` added now (`db/027`), not later** — backfill was unambiguous today with 9
  sources and 1 course. With a second course it becomes irreversible guesswork, and `sources.subject`
  cannot serve as the key because it is a lossy derivative of the join code.
- **Instructor password reset rather than delete-and-recreate** — deleting would have failed 23503
  (`courses.instructor_id` is NO ACTION), and a new instructor would not inherit course 8.
- **Dummy roster delivered as a file to paste, not seeded into the DB** — it exercises the real
  instructor path. Excel copy-paste already works with zero code: tab-separated with CRLF is exactly
  what `parseRosterPaste` handles, and column order is auto-detected.

## Open questions / blocked on

- **The independent variable is still undecided.** Confirmed by reading the 11 Aug transcript: it
  surfaced once ("how would we distribute") and the conversation moved on. The user confirmed on
  16 Aug that it stays open and the build continues around it. The rewritten brief at
  `docs/meeting/2026-08-16_between-arm-contrast-brief.md` is **finished and unsent** — it needs
  Prof. Singh, and it is the longest-lead item on the project.
- **The content bank is partial and the pipeline is quota-limited.** 4 of 9 uploads failed. The 11 Aug
  transcript corroborates the 429 diagnosis from a human who watched it happen. Prof. Singh offered
  his paid Gemini Pro key (~₹20,000/yr) — worth taking up, since only the paid tier carries the
  no-training guarantee, but it is a paid-service decision needing the user's approval.
- **The pilot course has no roster**, so no student can sign up there yet even though the gate works.
- **No change-password flow exists** anywhere in the app. Worth a ticket.
- **ToS acceptance leaves no record** and both policy links are `href="#"`.
- **Region**: the pilot DB is us-east-2, ~200 ms of penalty for an Indian cohort inside a *timed*
  manipulation.

## Next 3 actions

1. **Fix the 5 slide-referencing MCQs** with the new Edit control on the live site
   (`/instructor/courses/8`). They are unreviewed with no events, so they edit in place. Find them:
   `select id, stem from content_items where stem ilike '%slide%'`.
2. **Send the brief** — `docs/meeting/2026-08-16_between-arm-contrast-brief.md` is ready as written.
   Everything downstream waits on a human, and the binding deadline is the first real student signup,
   not the September course start.
3. **Paste the dummy roster** into `/instructor/courses/8/roster` from
   `C:\Users\96sum\Downloads\XLRI Research\dummy-roster-110.csv`, then confirm
   `select count(*) from course_roster where course_id = '8'` returns 110, all `claimed_by is null`.

## Do not redo

**From this session:**

- **Do not re-apply `db/026` or `db/027`.** Both applied to the pilot and header-stamped; both are
  idempotent.
- **Do not remove the `uploaded_by is not null` guard from `db/027`'s backfill.** A bare
  `where course_id is null` would, on any re-run after CLI content exists, stamp that content as
  Digital Transformation — invisibly, since CLI rows have no `uploaded_by` and never appear in the
  scoped queue.
- **Do not "simplify" retire-and-replace back into two statements**, and do not move the events guard
  back out of the UPDATE's WHERE. Both were review findings.
- **Do not carry `empirical_p` / `p_responses` onto a replacement row.** It looks like an omission; it
  is deliberate and commented.
- **Do not re-measure the validator's yield naively.** Mapping raw DB rows into `validateQuestions`
  rejects all 25 MCQs because `content_items` never stores `difficulty` — a measurement artifact, not
  over-rejection. The real figure was 8 of 25 (6 self-containment, 2 option-length).
- **Do not use the Claude-in-Chrome extension to fill forms in this app.** It reports every click and
  keystroke as successful while values never land and no request reaches the server — observed on both
  the signup and login forms. Playwright CLI drives the same forms correctly on the first try.
- **Do not name a variable `URL` in a `node -e` one-liner** — it shadows the global constructor and the
  Neon driver fails with "not a valid URL". In bash use single-quoted `node -e '…'` so `$$` in a
  `do $$` block is not expanded to the shell PID.
- **Do not assume `neonctl deploy` leaves `.env.local` alone.** It rewrites 7 variables. Back it up
  first, and confirm `DATABASE_URL` is still the **pooled** host afterwards.
- **Do not try to read production's `DATABASE_URL` or `CONTENTPROCESSOR_URL`** — both are *Sensitive*
  Vercel vars and `vercel env pull` writes the literal `[SENSITIVE]`. Establish such facts by probing.
- **`retireItem` has zero call sites** — dead code, pre-existing, left alone rather than folded into a
  security commit. Delete it or wire it up; do not "fix" it by inventing a caller.
- **Keep the four column lists in `page.tsx` identical.** The duplication across pending/approved ×
  filtered/unfiltered is deliberate: the Neon HTTP driver cannot infer a bare nullable parameter's
  type, so the branches cannot be collapsed.

**Carried forward:**

- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students` — it is per-enrollment by design.
- Do not write `students.roll_number` from the request body; it comes from `c.roll_number`.
- Do not tighten the roll-number validator — no letter requirement, no programme allowlist.
- Do not treat a Neon `ENOTFOUND` / `fetch failed` as real. Re-run; it resolves.
- Do not add a test framework. Do not write route-level execution tests.
- Do not fix the `sources.subject` join-code collision here — separate ticket.
- Do not re-run the five-model crossword-vs-Connections RFC; do not rebuild Connections.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.
