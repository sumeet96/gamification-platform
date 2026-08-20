# Current state — 20 August 2026

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## THE PILOT SUBJECT CHANGED — read this before acting on anything below

**The pilot is now an elective on Business Gamification, not Digital Transformation** (20 Aug 2026,
`HANDOFF.md` §39). Prof. Singh, ~110 students and the mid-Sept 2026 start are unchanged. **The corpus
changed; the artifact did not.**

**You are probably on branch `business-gamification`.** `main` holds the same platform work — it was
merged forward, not cherry-picked twice — but does not carry the pivot docs. Course 8 `DT-2026`, its
9 sources, 81 items and boards all stay live. Nothing is being torn down.

**Obsoleted: "fix the 8 leakers, then approve content."** It was the #1 next action from §36 until
20 Aug. Those stems are Digital Transformation content and the pilot will not be taught from them.
The 11 pending items and 6 unassembled Connections drafts are in the same position. **Do not pick
that task back up.**

**The new requirement is two source KINDS feeding one course:** Prof. Singh's PDF decks plus an
Obsidian vault the user is building from *Business Gamification for Dummies* (the book itself cannot
be uploaded). **No knowledge-repository ingestion path exists.** Everything assumes one uploaded PDF
per source. PDF stays the declared fallback — a vault can be compiled to PDF — so this is a lead-time
risk, not an existential one.

## Where we are

**The artifact was opened in a browser for the first time this session, and it works.** Instructor
flow, student signup, dashboard and a pooled crossword board all render and play at desktop
(1280×900) and phone (390×844) viewports. Screenshots in `spike-data/shots/`. Of the first four
failures, **zero were app defects** — two were wrong assertions in the harness, three were transient
Neon `fetch failed`.

**Content serving is now course-scoped on a real `course_id`.** Five routes (`questions`,
`crossword/board`, `connections/board`, `match/board`, `word/question`) resolve the student's course
server-side from `course_enrollments` and fail closed. Board authoring writes `course_id`. `db/030`
is applied, the Neon function is deployed, and both were verified in a browser and by a yield sweep.

**Half-built and knowingly deferred:** `events` has **no `course_id`**, and the resolver pins a
student to their *earliest* enrollment. Both are real problems now that the user has confirmed
students may be on both rosters. See "Open questions".

## Working tree

- Branch **`business-gamification`**, in sync with `origin/business-gamification`, clean apart from
  the deliberate untracked `docs/meeting/Aug 11 at 4-03 PM.m4a`.
- `main` is at `52bce7b` and pushed. The branch is `main` plus the pivot docs.
- Last three commits on the branch:
  - `cf998d9` merge: platform fixes from main — course_id scoping, recompose control, signup required
  - `52bce7b` fix: scope all content serving to a real course_id, not the lossy subject
  - `189d2d5` feat: course-level "Recompose boards" control
- **597 tests pass. `npx tsc --noEmit` clean.** `npm run build` is NOT a type gate.
- **`spike-data/` is gitignored** — every harness below dies with a fresh clone.

## In progress right now

**Nothing is mid-edit. Everything is committed, pushed and deployed.**

`neon-functions/content-processor.ts` was deployed this session, **after** `db/030` was applied and
**before** the app reached Vercel. That order is now a rule — see "Do not redo".

Harnesses that exist and pass (none are in git):

- `spike-data/browser-walkthrough.mjs` — instructor flow, read-only.
  `WALKTHROUGH_EMAIL=sumeet.ndri@gmail.com WALKTHROUGH_PASSWORD=… node spike-data/browser-walkthrough.mjs`
- `spike-data/student-crossword-walkthrough.mjs` — signup → dashboard → crossword, desktop **and**
  phone. Flags: `--skip-signup`, `--minimal` (the regression check for the signup `required` fix).
- `spike-data/yield-check-all-routes.mjs` — logs in as a student and asserts all five re-scoped routes
  still return rows. **Run this after any change to serving scope.**
  `STUDENT_EMAIL=walkthrough.g25002@example.com STUDENT_PASSWORD=WalkthroughTest!2026 node spike-data/yield-check-all-routes.mjs`
- `spike-data/verify-recompose-button.mjs` — render check for the course-level control.

All need the dev server on `:3000` and drive the installed Chrome (`channel: 'chrome'`), so no 150 MB
Playwright download. Playwright resolves from the npm `_npx` cache. **Playwright times out on a cold
Turbopack recompile after edits** — curl the route once to warm it, then run.

## Decisions made this session

- **Serving is keyed on `course_id`, never `sources.subject`** — the sanitiser
  `join_code.replace(/[^a-zA-Z0-9_-]/g,'')` is lossy, so `"DT 2026"` and `"DT2026"` are two permitted
  join codes collapsing to one subject. `db/027`'s header had **already** documented and rejected
  that key; an earlier revision of this session's own work adopted it anyway, and two independent
  reviews caught it.
- **`formConnectionsBoard` deliberately omits `course_id` from its `ON CONFLICT … SET`** — including
  it let an existing board be re-pointed to another course, silently rewriting the course attribution
  of every event already logged against it. Structural prevention, not a warning.
- **Deploy the Neon function BEFORE Vercel, always.** The reverse builds boards with `course_id` null
  that report `gamesStatus = 'ready'` and never appear to students. Silent on both sides.
- **Signup's phone/dob/gender/education are optional** — they were `required` in the DOM while the API
  coerced each to null. DOB is an **interim** default, not a ruling: `db/schema.sql:34` annotates it
  "age covariate for the research".
- **The Obsidian vault will be snapshotted, not read live** — content items are immutable once played,
  so a live vault breaks what the event log means.
- **A course-level "Recompose boards" control exists** because recomposition was triggered by an
  upload and never by an approval.

## Open questions / blocked on

- **`events` has no `course_id`, and students may be on both rosters** (user-confirmed). The event log
  — the deliverable — cannot attribute a row to a course, and `getCurrentStudentCourseId`'s
  `order by enrolled_at asc limit 1` pins a two-course student to their first course permanently.
  **This has a real deadline: it must land before any student is on two rosters, not before the
  course starts.** Nobody unblocks it; it is a design task, sketched in "Next 3 actions".
- **A student on two courses gets two independent arm draws** (`course_enrollments.experimental_arm`
  is per-enrollment). They could be `time-tight` in one course and `time-generous` in the other,
  experiencing both conditions of the manipulation. Needs Prof. Singh.
- **Snapshot vs live is settled; the ingestion design is not.** What replaces `page` as the provenance
  unit for a note? Clue minting refuses any item without one **before a model is called**, which
  presents as a silent zero-token failure (§35, §37).
- **ToS and Privacy links are `href="#"`** (5 places across login and signup). Students tick consent
  for documents that do not exist. **Needs real policy text from the user or XLRI — do not invent it.**
- **Demand characteristics:** participants will study gamification while being gamified. For the brief.
- Carried forward: the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent); no change-password
  route; pilot DB is us-east-2 (~200 ms for an Indian cohort inside a *timed* manipulation).

## Test data in the pilot DB — READ BEFORE ANALYSING ANYTHING

3 of 110 roster rows claimed, **none real**. `G25001` `aarav@gmail.com`; `G25002`
`walkthrough.g25002@example.com` (full demographics); `G25003` `walkthrough.g25003@example.com`
(**all four demographic fields null** — the regression case for the signup fix). All three drew
`time-generous`; that is chance, not a bug (`randomInt` measured 0.4984 over 20 000 draws, two arms
only). They **cannot be deleted** while their events exist.

**No real student has signed up; the point of no return has NOT passed.**

## Next 3 actions

1. **Design and build slice 4: per-request course identity + `events.course_id`.** The deadline item.
   Two halves: (a) an additive migration adding `course_id` to `events`, backfilled while exactly one
   course exists — the same closing window `db/027` and `db/030` both cite; (b) a course selector so a
   two-roster student can reach both courses, with the choice **validated server-side against their
   enrollments**, never trusted raw. Start from `getCurrentStudentCourseId` in
   `lib/auth/current-student.ts` and the five routes that call it.
2. **Bind `item_id` in the two grading routes.** `app/api/answer/route.ts:35` and
   `app/api/word/answer/route.ts:34` read `item_id` straight from the request body with no board token
   and no course check, then grade it and log a `question_answered` event. Crossword, connections and
   match are safe — they issue a signed board token at serve time and verify it at submit, so scoped
   serving protects them transitively. Quiz and word have no token concept. Severity is moderate: item
   ids are 32-hex content hashes, so this is not guessable — it becomes reachable once a student
   legitimately holds ids from two courses.
3. **Send the between-arm brief to Prof. Singh**
   (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`), now carrying four questions: the
   independent variable, the DOB covariate, the two-arm-draw problem for dual-enrolled students, and
   demand characteristics.

## Do not redo

**From this session:**

- **Do not key anything on `sources.subject`.** It is a lossy derivative of the join code. `db/027`,
  `db/030` and `lib/auth/current-student.ts` all say so now. Use `course_id`.
- **Do not deploy Vercel before `npx neonctl deploy`.**
- **Do not add `course_id` back to `formConnectionsBoard`'s `ON CONFLICT … SET`.**
- **Do not create a second instructor account.** The sole instructor `i_vCsfW_NCDgaZTr3W` /
  `sumeet.ndri@gmail.com` is the user's own and owns course 8 and all 9 sources. A new one is
  redirected out of `/instructor/courses/8` by the ownership guard and fails every check after login.
- **Do not "fix" the missing `Rebuild games` button.** Its absence is correct — `canRebuild` is true
  only for `games_failed | games_partial | games_stalled | not_attempted`.
- **Do not chase a Neon `fetch failed` on a page that rendered before.** Retry first.
- **Do not restore a bare `required` on signup's phone/dob/gender/education.**
- **Do not trust a headless harness's "the button does nothing".** Headless Chrome swallows native
  validation; a real user sees the browser's own bubble.
- **Do not run `codex-review` with course recordings in the working tree** — `--uncommitted` scopes to
  the whole tree and swept `docs/meeting/*.m4a` to an external endpoint. Move it out first.
- **Do not assume a spec naming N routes is complete.** Three specs this session were incomplete: five
  routes not three, the retirement queries as well as the insert, and `sources.course_id` already
  existed when it was priced as needing a migration. Tell a builder to run its own exhaustive sweep.
- **Do not re-verify the arm randomiser.** 0.4984 over 20 000 draws, two arms.

**Carried forward:**

- Do not re-run a whole-codebase "simplification" sweep — `lib/` is 51% comments.
- Do not send four review agents at the whole codebase in parallel — all four died on a session limit.
- Do not trust "0 tokens" as evidence a model failed — check the provenance precheck first.
- Do not run `backfill-provenance.mjs --commit` without `--from-artifact`.
- Do not expect a rebuild to recompose existing boards — rebuilds are INCREMENTAL since `c28d4e1`.
- `crossword/submit` does NOT filter on `retired_at`, deliberately.
- Do not claim "≤20% repeated" in the paper without qualification — the cap is pre-attrition.
- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`–`db/030`; all applied and idempotent.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.

## Deployment

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

`--env .env.local` is required. It **rewrites 7 variables** in `.env.local` — back it up, and confirm
`DATABASE_URL` is still the **pooled** host (`…-pooler.c-4.us-east-2.aws.neon.tech`) afterwards;
verified fine all five times. **Claude Code cannot run this** — the permission classifier blocks it.
A human runs it, prefixed with `!` in Claude Code.
