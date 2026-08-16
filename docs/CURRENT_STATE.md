# Current state — 16 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**Feature A is complete, 6 of 6 phases.** The plan lives at
`C:\Users\96sum\.claude\plans\structured-humming-goblet.md` — read it before continuing; it carries
the design reasoning, the phase order, the review gates and the per-phase verification steps. A5 (the
concurrency + ergonomics rehearsal) passed this session: verification only, no code changed, none
needed. `npm test` 458 pass, `npx tsc --noEmit` clean. See `HANDOFF.md` §31 for full detail.
Feature B (upload generation-status polling) is built, reviewed, and repaired — see below.

**What is working:** the experimental contrast is verified end-to-end in a browser (arm assigned at
signup, `events.lever`/`time_limit` derived server-side). `db/025` is applied, so `students.roll_number`
and the `course_roster` allowlist exist and are proven to work against the real schema. Session TTL is
24 hours. **The duplicate-account hole is now closed** (commit `cc002c5`, A4): signup takes a roll
number, claims it from `course_roster` in one statement that also creates the student and the
enrollment, and a second signup for the same roll under a plus-addressed email is refused — verified
live. The instructor roster UI (A3, commit `7373411`) and the signup claim (A4) are both shipped.

**Feature B (upload generation-status polling) was built by a different tool (Antigravity) this
session — B1 `0f2ebe1`, B2/B3 `303644d` — then reviewed and repaired by Claude Code.** B1 (source-scoped
review queue) reviewed clean, commit `cbc17d3`: the IDOR gate genuinely holds. B2 (status polling UI)
shipped **inert** — no `'use server'` directive on the action file it needed one on, and a poll loop
that stopped permanently after any single failed request — both fixed in commit `8142d15`. Browser
verification on the `a4-verify` branch (Playwright) confirms the failure path updates the UI within 6
seconds with no reload; the `stalled`/`queued_stale` states were never exercised on screen because they
require a fresh upload against Gemini's ~20/day free cap — see `HANDOFF.md` §32 for the full account,
including why an earlier commit (`b41fe06`) marking B1–B3 "done" was premature. `npm test` 464 pass,
`npx tsc --noEmit` clean.

**One instructor account exists** — `sumeet.ndri@gmail.com`, course "Digital Transformation", join
code `DT-2026`, course id `8` — so `/instructor` is reachable. Beyond that the pilot database is still
near-empty: no students, no enrollments, no roster rows, no content bank. Nobody can sign up as a
student until the roster is populated for that course.

## Working tree

- Branch `main`, **in sync with `origin/main`** at `8142d15`. Nothing unpushed.
- Last five commits:
  - `8142d15` fix: B2 polling was inert -- missing 'use server', and it died on one failure
  - `cbc17d3` fix: close two review findings on B1's source filter
  - `b41fe06` docs: update CURRENT_STATE.md to mark B1-B3 done (premature — corrected this session)
  - `303644d` feat: B2/B3 - generation status polling and UI hygiene (Antigravity)
  - `0f2ebe1` feat: B1 - source-scoped review queue (Antigravity)
- Working tree clean apart from `docs/meeting/Aug 11 at 4-03 PM.m4a`, untracked **deliberately**
  (the `.txt` transcript is committed; the audio is not).
- **464 tests pass** (`npm test`, up from 450 at the previous checkpoint). `npx tsc --noEmit` clean.
- **`npm run build` is NOT a type gate** — `next.config.mjs` sets `ignoreBuildErrors: true`.

## In progress right now

**Nothing is mid-edit.** Feature A is closed, Feature B is closed and reviewed (see above; the one
named gap is that `stalled`/`queued_stale` have never rendered on screen). The `a4-verify` Neon branch
(project `withered-lab-66603855`) is being kept as a playground: instructor `sumeet.ndri@gmail.com`,
course id `8`, join code `DT-2026`, five roster rolls all now claimed by five test student accounts,
every account shares one local-testing password, recorded in the gitignored `.env.a4verify`. Local env file `.env.a4verify` (gitignored)
points at it. See "Next actions" below for what remains before the pilot.

## Decisions made this session

- **`SESSION_MAX_AGE_SECONDS` cut 30 days → 24 hours** — sessions are stateless signed cookies with no
  server-side store, so there is **no revocation mechanism at all** and the TTL is the only bound on a
  leaked or withdrawn participant's cookie. A per-request DB existence check was rejected: it puts a
  round trip on the hot path of a *timed* manipulation.
- **Identity is solved with a roll number, not email verification** — `students` is already unique on
  `lower(email)`, so the hole is not reused addresses but *plus-addressing*: `me+1@gmail.com` is a
  distinct string that passes the index and draws its own experimental arm. Email verification does not
  close that, because each duplicate is a real deliverable address.
- **`roll_number` lives on `students`, globally unique, not on `course_enrollments`** — a per-course
  claim looks sufficient with one course and silently stops being sufficient the moment a second
  course exists.
- **`roll_number` is nullable on purpose** — presence is guaranteed structurally by the signup CTE
  (the student row is inserted `select ... from claim`), so `NOT NULL` adds only a way for a future
  seed/demo account to fail hard.
- **Validation is deliberately loose** — no programme-letter allowlist and no requirement that a letter
  be present (a numeric-only roster would otherwise be rejected wholesale). It *does* require one
  digit, which is what separates a roll number from a pasted spreadsheet header.
- **Roster paste, not CSV upload** — one instructor, ~110 rows, once a term. CSV costs encoding
  detection, BOM handling and a quoting-aware parser for no benefit.
- **Error copy distinguishes "not on roster" from "already claimed"** — a class roster is not a
  credential and roll numbers are enumerable, so the confidentiality case for merging is weak; the case
  against is that "already claimed" is the **account-takeover signal** and the remedies are disjoint.
- **The pre-pilot purge deleted everything, overriding the retire rule on explicit instruction** —
  47 content_items, 11 sources, 12 events, 3 students, plus the roster of instructors/courses.

## Open questions / blocked on

- **Prof. Singh has not approved the experimental contrast, and the independent variable itself is
  still open.** The 11 Aug transcript (`docs/meeting/Aug 11 at 4-03 PM.txt`, read in full this
  session) shows it surfaced once — "we have just kept it as timer or like time" and "like test
  group… I was still wondering about that, how would we distribute?" — and the conversation moved on
  without resolving it. Confirmed by the user on 16 Aug to remain unfixed, with instruction to keep
  building around it rather than waiting. `docs/meeting/2026-08-16_between-arm-contrast-brief.md` is
  the corrected brief (four options, not a settled choice; the false "cheapest" claim about reviving
  adaptive difficulty removed; a dedicated sign-off section; power caution re-derived against the real
  110-student cohort). **It is revised and still unsent.** The 10 Aug draft is marked superseded in
  place, kept for the record.
- **The point of no return is the FIRST REAL STUDENT SIGNUP.** Arm assignment is one-shot per
  enrollment. The database being empty means that line has not been crossed — which is also why the
  identity work is worth finishing before the pilot rather than after.
- **The cause of the wedged upload is still unknown, but now has human corroboration.**
  `src_fe2d738baaac7ecd` sat in `processing` forever. `gemini-3.7-flash` was blamed and is **verified
  real**, so that explanation is dead. Leading hypothesis is a **429 against the free-tier cap of 20
  requests/day** (~6 decks/day at 3 calls each) — the 11 Aug transcript has Prof. Singh saying "Gemini
  rate limits hit quite fast this time, so I was using this openai chief models", a person hitting the
  limit in practice, not just the documented numbers. The pipeline has no retry, no backoff and no
  timeout, and `upload-actions.ts:97-98` says outright that a swallowed trigger error leaves the user
  seeing it "stuck in processing". The wedge itself is still not root-caused; test with one upload on a
  fresh day before touching pipeline code.
- **Gemini free-tier limits, read off AI Studio 15 Aug 2026: RPM 5, RPD 20, TPM ~250K.** Free-tier input
  **is used to train Google's models**; only the paid tier carries the no-training guarantee. Fine for
  course material, disqualifying for anything student-derived. **Prof. Singh offered his paid Gemini
  Pro key** (~₹20,000/yr, says he barely uses it) at the 11 Aug meeting — beyond quota relief, only the
  paid tier carries the no-training guarantee that currently disqualifies Gemini for student-derived
  data. Open option, needs the user's approval before any action — a paid-service decision, not
  something to act on unprompted.
- **Prof. Singh explicitly asked for the instructor question-review dashboard** at the 11 Aug meeting,
  describing the failure mode directly: the generator picks up a chart heading and produces questions
  like "How much does industry matter really?" with options such as "McMahon and Porter". Feature B
  (B1–B3) answers this request and is now built, reviewed and verified — see "Where we are" above.
- **Multi-course / multi-instructor enrolment was named as a future want** at the 11 Aug meeting, but
  explicitly scoped down to one course for the pilot — consistent with what the plan already defers.
- **ToS acceptance leaves no record.** `termsAccepted` is never sent or persisted and there is no
  column, while research consent is stored via `students.consented_at`. Both policy links are `href="#"`
  — the agreed-to documents do not exist.
- **Ethics/IRB** — being consulted, not a blocker.
- **Region** — us-east-2 costs an Indian cohort ~200 ms inside a timed manipulation. Provision the real
  research database in ap-southeast-1.
- **`AGENTS.md` still has the "1 Aug" date error** for the dropped adaptive lever (sourced quote is
  4 Aug, `HANDOFF.md` §20). **`HANDOFF.md` ends §24 on a dangling fragment** from the 7 Aug agent death.

## Next actions

1. **Send the between-arm contrast brief** — `docs/meeting/2026-08-16_between-arm-contrast-brief.md`
   is written and revised but still unsent. Blocked on Prof. Singh's sign-off; the point of no return
   is the first real student signup.
2. **Fill the content bank** — the pilot database has 0 sources and 0 content items. This is the
   largest unestimated pre-pilot item.
3. **Populate the pilot course roster** — course id 8 has no `course_roster` rows, so no student can
   sign up there yet.
4. **Fix the review-queue scoping bug** — separate ticket, needs `db/026` (add `sources.course_id`)
   plus a `createUploadSession` change. Named repeatedly (§29–32 of `HANDOFF.md`) and not part of
   B1–B3.

## Do not redo

**From this session:**

- **Do not use the Claude-in-Chrome extension on the signup or login forms.** Two full attempts on
  signup reported every click and keystroke as successful while the form silently discarded its React
  state, the page flipped between 100% and 200% zoom mid-sequence, and no POST ever reached the
  server. The same failure — reported success, no request reaching the server — recurred on the login
  form this session. Playwright CLI drives both forms deterministically; use it for any future browser
  verification.
- **Do not re-apply `db/025` or `db/024`.** Both applied and header-stamped. Idempotent, so a re-run is
  harmless, but they are done.
- **Do not re-run the A0 spike.** All four questions are settled and recorded in `db/025`'s header:
  the same-statement FK works with `deferrable initially deferred`; `insert ... select ... from claim`
  infers parameter types correctly through the Neon HTTP driver; a concurrent double claim **blocks on
  the row lock then returns zero rows** rather than erroring; and `NeonDbError.constraint` carries the
  unique **index** name.
- **Do not add an application-level "is it claimed?" check to the decision path.** `where claimed_by is
  null` in the UPDATE *is* the lock. A precheck may exist but must be commented **advisory only**.
- **Do not write `students.roll_number` from the request body.** It comes from `c.roll_number` in the
  claim CTE; the body appears only in a `WHERE`. Same discipline as `lever`/`time_limit`.
- **Do not tighten the roll-number validator.** No letter requirement, no programme-letter allowlist,
  no strict `^[A-Z]{1,3}\d{5}$`. The roster is the arbiter; the validator only stops garbage. Tests in
  `tests/roll-number.test.ts` are weighted toward **yield** on purpose, including a 110-row cohort in
  mixed spellings that must survive intact.
- **Do not put literal invisible characters in the normaliser's regex.** It is
  `[\u200B-\u200D\uFEFF\u00A0]` written as escapes. The first draft used literal characters — the exact
  hazard the module exists to warn about.
- **Do not claim the signup consent checkboxes "double-toggle".** That diagnosis was **wrong**. The
  research-consent box was always correctly controlled; the trouble was a browser-automation artifact
  (`form_input` sets the DOM property, which React reverts on a controlled input) plus page scroll
  moving click targets. The real defect — an uncontrolled **Terms** checkbox never checked by
  `handleSubmit` — was fixed in `1776ab1`. **The plan file still carries the stale version** —
  `structured-humming-goblet.md` line ~293 ("Consent checkboxes double-toggle — already logged as a
  top next action") predates this correction and was not updated when it was overturned. Treat that
  line as stale, not as a live task.
- **Do not re-add an application-level "does this route return the right number of rows?" check as new
  work.** A4 (`cc002c5`) already consumes `returning student_id` from the three-write CTE and rejects
  `rows.length !== 1` **before** the session cookie is set — this was the HIGH review finding carried
  forward from A2/A3 checkpoints, and it is closed.
- **Do not re-add 23505-branching on roll collisions as new work.** A4 already branches on
  `err.constraint` so a roll collision reports "already claimed", not "email already exists" — this
  was the second carried-forward A4 item, and it is closed.
- **Do not test the composite FK within one course.** `course_roster_claimed_by_idx` fires first
  (23505) and masks it entirely. The FK's case is **cross-course**, and it returns 23503.
- **Do not use `form_input` on the consent checkboxes when browser-testing.** It sets the DOM property
  without notifying React. Use real clicks, and re-screenshot immediately before every coordinate click
  — the page silently jumped to 200% zoom mid-session and several clicks landed on the wrong row.
- **Do not treat a Neon `ENOTFOUND` as a real failure.** DNS to the pooler host failed intermittently
  several times and resolved on retry. Re-run, don't debug.
- **Do not put DB helper scripts in the scratchpad** — `pg` resolves from the repo's `node_modules`, so
  a script run from elsewhere dies with `Cannot find module 'pg'`.
- **Do not fold the unfiltered-review-queue fix into B1.** `page.tsx:31-37` is unfiltered by course
  *and* instructor, and its sibling is the already-logged `retireItem`/`submitReviews` scoping gap. The
  honest fix needs `db/026 alter table sources add column course_id` plus a `createUploadSession`
  change — a migration bolted onto a UI change, needing its own review. One separate ticket.

**Carried forward:**

- Do not make the arm a client choice again; the picker was removed on purpose and is confirmed gone.
- **Do not read `lever` or `time_limit` from the request body** in any scoring route. Use
  `getCurrentStudentArm()` + `resolveArmLever`/`resolveArmTimeDose` + `lib/game/round-lever.ts`.
- **Do not scale only `TIME_BASE`/`TIME_MIN` and leave `TIME_STEP`** — that confounds dose with ramp rate.
- **Do not "fix" crossword's time bonus to be dose-independent** — decided and recorded.
- **Do not delete `resolveLever`'s `'adaptive'` branch or `LeverSupport`'s `'both'`.**
- **Do not rewrite `scripts/import-terms.mjs`'s `GENERATOR_MODEL`** or the bake-off tables — provenance.
- **Do not put `experimental_arm` on `students`.** It is per-enrollment by design.
- **Do not try to write route-level execution tests** — routes import `next/server` and `npm test` is
  plain `node --test` with no resolver. Source-text tests are the precedent; see
  `tests/signup-route-invite-gate.test.ts` and copy its "what this cannot prove" header.
- **Do not add a test framework.** No vitest, no jest.
- **Do not trust "static checks pass" as evidence.** 432 green tests said nothing about signup being
  dead or a checkbox being unclickable. **Open a browser.**
- Do not reopen crossword's difficulty lever; do not rebuild the check mechanic as always-auto-correct.
- **Do not "improve" the atomic check claim back into a read-then-write.** Do not re-widen check
  scoping to the token TTL. **Do not add `'timeout'` to `terminal_reason`.**
- **Do not treat LLM-simulated difficulty as calibrated** without the validation study.
- **Do not re-investigate the "missing" 192 content items** — settled: two Neon projects.
- **Do not read `.env.local`** — denied in `.claude/settings.local.json`. Use `node --env-file=.env.local`.
- **Do not pipe a generated secret into `vercel env add` without recording it** — CLI 59 defaults to
  `Sensitive` (write-only). Use `--no-sensitive`. `vercel env pull` defaults to **development**; pass
  `--environment=production`.
- Do not rewrite the 2-stage generation prompts in `content-processor.ts`, the O(N) batch selection loop
  in `review-queue.tsx`, or remove the `disabled` cascades in the review UI.
- Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild Connections. Do not
  force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit in the working tree.
