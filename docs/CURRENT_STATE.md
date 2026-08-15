# Current state — 15 August 2026 (evening)

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**The experimental contrast is now verified working end-to-end in a browser, and the pilot database
is empty.** `db/024_add_time_dose_arms.sql` was applied to live Neon, which unblocked student
signup (it had been failing closed with Postgres 23514 on every attempt). Two students were then
signed up through the real deployed UI, both were assigned an arm, and a played quiz round wrote
`events.lever = 'time'` and `events.time_limit = 20` — the generous dose, derived server-side, not
from the request body. That is the first end-to-end evidence the arm machinery actually works.

**Then, on explicit instruction, every table was emptied.** Instructors, courses, enrollments,
students, events, content_items, sources and all board tables are at **0 rows**. This was a
deliberate pre-pilot wipe, done in two passes, and it means there is currently no instructor
account, no course, no join code and no content bank. Nobody can sign up until an instructor
registers and creates a course.

**Still not done:** Prof. Singh has not approved the contrast. The `gemini-3.7-flash` model id is
still unverified. A real signup-form defect was found and left unfixed (see "Open questions").

## Working tree

- Branch `main`, **in sync with `origin/main`** at `98f2822`. Nothing unpushed.
- Last three commits:
  - `98f2822` chore: hard purge of all pilot content, students and events
  - `8106b2b` chore: pre-pilot reset of instructor and course data
  - `58fbe10` db: apply 024, widening the experimental_arm CHECK on live Neon
- Working tree clean apart from `docs/meeting/Aug 11 at 4-03 PM.m4a`, untracked **deliberately**
  (the `.txt` transcript is committed; the audio is not).
- **415 tests pass** (`npm test`). `npx tsc --noEmit` clean.
- **`npm run build` is NOT a type gate** — `next.config.mjs` sets `ignoreBuildErrors: true`.

## In progress right now

Nothing is half-edited. Two background research questions were dispatched and **their answers were
not yet received when this checkpoint was written** — if they are still wanted, they must be re-run:

1. **Throughput of the generation pipeline** — ANSWERED, recorded here so it is not re-derived:
   - Flow: `app/instructor/courses/[id]/upload-actions.ts:11-46` (`createUploadSession`, S3 presigned
     URL) → `:49-102` (`confirmUpload`, sets `status='processing'`, **fire-and-forget** POST to
     `CONTENTPROCESSOR_URL`) → `neon-functions/content-processor.ts:28-58` (returns 200 immediately,
     spawns background `processSource`) → `:60-279`.
   - **There is no chunking.** The whole PDF goes to the Google Files API once
     (`content-processor.ts:94`) and the file URI is reused. The per-page windowing in
     `docs/architecture/generator-spec.md:54-69` is **designed but not built**.
   - **Three sequential Gemini calls per source**, not two: MCQs, glossary/concepts, terms
     (`content-processor.ts:139, 175, 222`). The MCQ prompt asks for 5 (`:122`).
   - **No concurrency, no retry, no backoff, no rate limiting, no `maxDuration`, no AbortController.**
     Sources process one at a time; DB pool maxes at 5.
   - Real throughput reference: `Pitch_Session 12`, 26 pages → 15 MCQs
     (`docs/architecture/generator-spec.md:8`).
   - The model id is **hardcoded at `neon-functions/content-processor.ts:119`** and deliberately not
     env-configurable, because that function deploys separately from the app. Lines 115-118 carry a
     warning that a wrong id fails at request time and is swallowed.
2. **`gemini-3.7-flash`** — ANSWERED. **The id is real, current and stable**, listed verbatim on
   Google's model page (`ai.google.dev/gemini-api/docs/models`, page updated 14 Aug 2026) with its
   own doc page. 1,048,576 input / 65,536 output context. **The hardcoded id is correct** — see
   "Open questions" for what this means for the stuck source. Paid pricing $0.75/M in, $3.75/M out,
   **doubling to $1.50/$3.75 on 1 Jan 2027**. A free tier exists.
   **Free-tier limits, read off this project's own AI Studio rate-limit page on 15 Aug 2026:
   RPM 5, RPD 20, TPM ~250K** (the TPM figure is read off an unlabelled chart gridline, so treat it
   as approximate; RPM and RPD sit on labelled ticks). Google no longer publishes a static table —
   these are account- and tier-specific, so re-read `aistudio.google.com/rate-limit` rather than
   trusting these numbers after any tier change.
   **RPD 20 is the binding constraint and it is small.** The pipeline makes **3 calls per source**,
   so a day's uploads cap out at **~6 decks** (18 calls), or 5 if the Files API upload counts too.
   10 decks in one day is not possible on the free tier.
   **Free-tier input is used to train Google's models** ("Content used to improve our products");
   only the paid tier carries "Content not used to improve our products". Fine for course material,
   **never for student-derived data**.

## Decisions made this session

- **`db/024` applied to `withered-lab-66603855` (Gamification-pilot) on 15 Aug 2026** after a
  read-only preflight confirmed the pre-state (three-value CHECK, one enrollment at `'none'`).
  Applied-date stamped in the file header per the `db/010` / `db/023` pattern. `db/schema.sql:861`
  already carried the widened five-value list, so there was no mirror drift.
- **The pre-pilot reset was done as a committed, guarded script, not ad-hoc SQL** —
  `scripts/reset-course-data.mjs`, transactional, dry-run by default, with guards asserting it never
  touches protected tables. Ad-hoc SQL against live Neon leaves no record of what ran.
- **Then the retire decision was explicitly overridden and everything was hard-deleted** —
  `scripts/purge-pilot-data.mjs`, same shape, `--with-students` opt-in. The first pass retired 8
  content items with `'pre-pilot-reset'`; the second pass deleted all 47 outright. **This override
  was for pre-pilot test data only. The `AGENTS.md` retire rule still stands for real data.**
- **All 12 events were deleted along with the 3 students** — chosen over the alternative of nulling
  `events.student_id` to keep the rows. `events.student_id` is a real FK with `NO ACTION`, so there
  is no way to drop a student and keep their events; a choice was unavoidable.
- **Two students both drawing `time-generous` is not a bug** — `assignExperimentalArm()`
  (`lib/game/experimental-arm.server.ts:19`) is a uniform `crypto.randomInt` draw. Checked rather
  than assumed: 2000 draws gave 1029/971, and 7 arm unit tests pass.

## Open questions / blocked on

- **RESOLVED, and the original diagnosis here was WRONG.** This entry previously claimed both consent
  checkboxes in `app/signup/page.tsx` were uncontrolled and that clicking them double-toggled. That is
  false. The research-consent box was always correctly controlled (`checked={consent}` + `onChange`).
  The trouble seen while testing by hand was a **browser-automation artifact** — `form_input` sets the
  DOM property, which React reverts on a controlled input — compounded by the page scrolling between
  screenshot and click. **There was no double-toggle bug.**
  The real defect next to it: the **Terms** checkbox was uncontrolled, absent from React state, and
  never checked by `handleSubmit`, resting only on native `required`. Fixed in `1776ab1` — bound to a
  `termsAccepted` state with a guard alongside the password and consent checks. Verified in a browser
  with real clicks. Adversarial review confirmed `consent` is *also* enforced server-side at
  `app/api/auth/signup/route.ts:31,34`, so the client was never the only gate.
  **Still open, from that review:** `termsAccepted` is never sent or persisted (no column), so ToS
  acceptance leaves no record for any of the 110 students, while research consent does via
  `students.consented_at`; and both policy links are `href="#"`, so the agreed-to documents do not
  exist. Also `error` is not cleared on role switch (`page.tsx:159-163`).
- **`gemini-3.7-flash` is VERIFIED REAL** (15 Aug 2026, Google's official model page). The repo's
  long-standing "unverified model id" warning is closed. **This invalidates the assumed cause of the
  stuck source.** `src_fe2d738baaac7ecd` sat in `processing` forever and that was blamed on a bad
  model id; the id is fine, so **the real cause is unknown and still present**.
  **Leading hypothesis, not yet confirmed: a 429 from the free-tier RPD cap of 20.** The pipeline has
  no retry, no backoff and no timeout, and `upload-actions.ts` swallows the trigger error, so a rate
  limit would present as exactly what was seen — an upload wedged in `processing` forever, with no
  visible error. Two sources were uploaded on 14 Aug in the same session as other generation work,
  which is plausibly over 20 requests. **Test this by uploading one deck on a fresh day and watching
  it reach `ready`**, before concluding anything about the pipeline itself. Other candidates, none
  investigated: the fire-and-forget POST never arriving, or the Files API upload hanging. The source
  itself was deleted in the purge.
- **The retire rule's stated justification is FALSE.** `AGENTS.md` says content items are retired
  rather than deleted "because `events` holds a foreign key into them". **There is no such FK.**
  Verified against `information_schema` on 15 Aug: `events` FKs to `students` only. Deleting 47
  content items succeeded silently rather than erroring. The rule is still worth keeping — dangling
  `events.content_item_id` would wreck analysis — but the database will not enforce it for you.
- **Prof. Singh has not approved the contrast.** Three items need sign-off because they shape what
  the paper can claim: dose rather than presence/absence, the 2× magnitude, and that crossword net
  is arm-confounded so primary outcomes must be timer-independent. The brief at
  `docs/meeting/2026-08-10_between-arm-contrast-brief.md` **must be corrected first** — it still
  calls reviving the adaptive arm "cheapest", which is false.
- **The point of no return is the FIRST REAL STUDENT SIGNUP, not the course start.** Arm assignment
  is one-shot per enrollment; re-randomising after collection begins destroys the contrast. The
  database being empty means that line has not been crossed.
- **Ethics/IRB** — the user has said it is being consulted and is not a blocker.
- **Instructor content actions are not ownership-scoped** — `retireItem`/`submitReviews` in
  `app/instructor/courses/[id]/actions.ts` take client ids with no course constraint. The obvious
  fix does not work: `sources` has no `course_id`. Needs an additive migration.
- **No session revocation, and it is structural — not an oversight to patch in one line.**
  Investigated 15 Aug 2026 after a deleted instructor's session was observed still rendering
  `/instructor` with "Create New Course" available.
  - `lib/auth/session.ts:1-3` states the design: a **stateless signed cookie with no server-side
    session store**. `readSession` (`:51-73`) verifies HMAC signature and `exp` and nothing else.
  - **No code path in the auth chain does a DB existence check.** `getCurrentInstructor`
    (`lib/auth/current-instructor.ts:4-14`) checks the signature and an `i_` id prefix.
    `getCurrentStudent` (`lib/auth/current-student.ts:10-14`) checks the signature. `proxy.ts:24`
    gates the whole app on `readSession` alone.
  - **Therefore deleting a user does not log them out**, and there is no revocation mechanism of any
    kind. The only lever is rotating `SESSION_SECRET`, which invalidates **every** session at once.
  - **Partially mitigated 15 Aug 2026: `SESSION_MAX_AGE_SECONDS` cut from 30 days to 24 hours.**
    That bounds the exposure window; it is not revocation, and the gap above is still open.
  - **Blast radius is limited by foreign keys, not by auth.** `courses.instructor_id` FKs to
    `instructors` and `events.student_id` FKs to `students`, so a deleted user's *writes* fail at the
    database. They get an authenticated but broken UI. **How that failure surfaces to the user is
    untested.**
  - **The ethics angle is the sharp one:** a participant exercising the right to withdraw cannot have
    access revoked without logging out the whole cohort or waiting out the 24-hour TTL.
  - **Any fix has a research-validity cost to weigh:** adding a DB lookup per request puts a round
    trip on the hot path of a *timed* manipulation, and region latency is already a known concern.
    Prefer shortening the TTL, or checking only on instructor/sensitive paths, over a blanket check.
- **Region** — us-east-2 costs an Indian cohort ~200 ms round-trip inside a timed manipulation.
  Provision the real research database in ap-southeast-1.
- **`AGENTS.md` still has the "1 Aug" date error** for the dropped adaptive lever (the only sourced
  quote is 4 Aug, `HANDOFF.md` §20).
- **`HANDOFF.md` ends §24 on a dangling mid-sentence fragment** from the 7 Aug agent death.

## Next 3 actions

1. **Fix the signup consent checkboxes** in `app/signup/page.tsx` — make them controlled inputs bound
   to React state via `onChange`, or stop the label from double-firing. Then verify **in a browser**,
   not by unit test: the failure is a click-handling bug that static checks cannot see.
2. **Recreate a working environment**, since the database is empty: register an instructor, create a
   course with a join code, upload one deck, and confirm items reach the review queue. This also
   settles the `gemini-3.7-flash` question empirically — if the id is wrong, the source will sit in
   `processing` forever rather than erroring visibly.
3. **Correct and send the contrast brief**
   (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`) to Prof. Singh — fix the false
   "cheapest" claim about the adaptive arm first, and add the three items needing sign-off.

## Do not redo

**From this session:**

- **Do not re-apply `db/024`.** Applied 15 Aug 2026, header stamped. It is idempotent so a re-run is
  harmless, but it is done.
- **Do not go looking for the content bank, the test students, or the event history.** They were
  deliberately deleted on 15 Aug. Every table is at 0 rows. This is not data loss to investigate.
- **Do not re-verify the arm randomisation by signing up students in pairs.** Two students landing
  in the same arm is a coin flip (p=0.25). It was checked properly: 2000-draw distribution plus the
  unit tests in `tests/experimental-arm.test.ts`.
- **Do not trust the claim that `events` has a foreign key into `content_items`.** It does not.
- **Do not use `form_input` to tick the signup consent checkboxes when testing** — it sets the DOM
  property without notifying React, and submit then fails with the research-consent error. Only a
  real click reaches React state. Related: the page silently jumps to 200% browser zoom mid-session,
  so **re-screenshot immediately before every coordinate click** — several "submit" clicks landed on
  the consent row instead and toggled it back off.
- **Do not treat a Neon `ENOTFOUND` as a real failure.** DNS to
  `ep-flat-base-axz2j4d8-pooler.c-4.us-east-2.aws.neon.tech` failed intermittently three times and
  resolved fine on retry. Scripts should be re-run, not debugged.
- **Do not put the DB helper scripts in the scratchpad** — `pg` resolves from the repo's
  `node_modules`, so a script run from elsewhere dies with `Cannot find module 'pg'`.

**Carried forward:**

- Do not make the arm a client choice again. The picker was removed from `/game-setup`,
  `app/games/match/page.tsx` and `app/games/word/page.tsx` on purpose — confirmed still absent in the
  browser on 15 Aug; the page now shows a fixed "Time Pressure".
- **Do not read `lever` or `time_limit` from the request body** in any scoring route. Use
  `getCurrentStudentArm()` + `resolveArmLever`/`resolveArmTimeDose` + `lib/game/round-lever.ts`.
  `app/api/answer/route.ts` is the reference implementation.
- **Do not scale only `TIME_BASE`/`TIME_MIN` and leave `TIME_STEP`** — that confounds dose with ramp
  rate. All three scale together.
- **Do not "fix" crossword's time bonus to be dose-independent** — decided and recorded.
- **Do not delete `resolveLever`'s `'adaptive'` branch or `LeverSupport`'s `'both'`.**
- **Do not rewrite `scripts/import-terms.mjs`'s `GENERATOR_MODEL`** or the measured bake-off tables
  to the new model ids — they are provenance, not configuration.
- **Do not put `experimental_arm` on `students`.** It is per-enrollment by design.
- **Do not try to write route-level execution tests** — routes import `next/server` and `npm test` is
  plain `node --test` with no resolver.
- Do not reopen crossword's difficulty lever; do not rebuild the check mechanic as always-auto-correct.
- **Do not "improve" the atomic check claim back into a read-then-write with a smarter index key.**
- Do not re-widen check scoping to the token TTL. **Do not add `'timeout'` to `terminal_reason`.**
- **Do not treat LLM-simulated difficulty as calibrated** without the validation study.
- **Do not trust "static checks pass" as evidence a change works.** **Open a browser.** This session
  is the proof: 415 green tests and a clean `tsc` said nothing about signup being dead, and nothing
  about the consent checkbox being unclickable.
- **Do not re-investigate the "missing" 192 content items** — settled: two Neon projects.
- **Do not read `.env.local`** — denied in `.claude/settings.local.json`. Use
  `node --env-file=.env.local` to run things without seeing values.
- **Do not pipe a generated secret into `vercel env add` without recording it** — CLI 59 defaults to
  `Sensitive`, which is write-only. Use `--no-sensitive`. `vercel env pull` also defaults to the
  **development** environment; pass `--environment=production`.
- Do not rewrite the 2-stage generation prompts in `content-processor.ts`, the O(N) batch selection
  loop in `review-queue.tsx`, or remove the `disabled` cascades in the review UI.
- Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild Connections. Do not
  force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit in the working tree.
