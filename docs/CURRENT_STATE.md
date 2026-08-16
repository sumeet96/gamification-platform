# Current state — 16 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**Mid-way through a two-feature package that is planned in full and approved.** The plan lives at
`C:\Users\96sum\.claude\plans\structured-humming-goblet.md` — read it before continuing; it carries
the design reasoning, the phase order, the review gates and the per-phase verification steps.
Feature A (roll-number identity + roster allowlist) is **3 of 6 phases done**. Feature B (upload
generation-status polling) is **0 of 3 done**.

**What is working:** the experimental contrast is verified end-to-end in a browser (arm assigned at
signup, `events.lever`/`time_limit` derived server-side). `db/025` is applied, so `students.roll_number`
and the `course_roster` allowlist exist and are proven to work against the real schema. Session TTL is
24 hours.

**What is half-built:** nothing is mid-edit, but the roster is **schema-only** — no UI writes to it and
signup does not consult it yet, so the duplicate-account hole is still fully open in the running app.

**The database is empty** (0 rows in every table except one anonymous `events` row). No instructor, no
course, no join code, no content bank. Nobody can sign up until an instructor registers and creates a
course.

## Working tree

- Branch `main`, **in sync with `origin/main`** at `cc1ef79`. Nothing unpushed.
- Last three commits:
  - `cc1ef79` db: apply 025, roll-number identity and the roster allowlist (A2)
  - `46289ed` feat: roll-number normalisation module (A1)
  - `4635fdf` fix: cut session TTL from 30 days to 24 hours
- Working tree clean apart from `docs/meeting/Aug 11 at 4-03 PM.m4a`, untracked **deliberately**
  (the `.txt` transcript is committed; the audio is not).
- **432 tests pass** (`npm test`). `npx tsc --noEmit` clean.
- **`npm run build` is NOT a type gate** — `next.config.mjs` sets `ignoreBuildErrors: true`.

## In progress right now

**Feature A, phase A3: the instructor roster UI.** Nothing is written yet — A2 was committed and the
next phase had not started.

Build `app/instructor/courses/[id]/roster/` with three files: `page.tsx` (server), `roster-actions.ts`
(server actions), `roster-form.tsx` (client). Paste-a-textarea → `parseRosterPaste` → receipt showing
added / already-present / unreadable with rejected lines **verbatim and 1-based** → roster table with
claim status → single-entry removal that refuses when `claimed_by is not null`. No "replace roster"
button. Follow `actions.ts`'s `{success, error}` return convention, **not** `upload-actions.ts`, which
throws. Ownership-check the course exactly as `upload-actions.ts:19-20` does.

**The paste column order is unknown and is NOT a blocker** — resolved by design rather than by asking.
`parseRosterPaste` currently assumes roll-first; change it to **detect** the roll-number column (if
field 1 fails `isPlausibleRollNumber` and field 2 passes, field 2 is the roll and field 1 is the name).
That handles roll-first and name-first alike. Do this in `lib/identity/roll-number.ts` with tests
before building the UI on top of it.

The insert is already designed:

```sql
insert into course_roster (course_id, roll_number, full_name, added_by)
select ${courseId}, r.roll, r.name, ${instructorId}
from unnest(${rolls}::text[], ${names}::text[]) as r(roll, name)
on conflict (course_id, roll_number) do nothing
returning roll_number
```

`do nothing`, never `do update` — re-pasting a list after adding three names must never touch
`claimed_by`/`full_name` on a row a student has already claimed.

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

- **Roster paste column order is UNKNOWN, and is explicitly NOT a blocker** (user, 16 Aug: "paste
  column order not yet known... continue building"). Do not stall on it. Build A3 so the parser
  **detects which column looks like a roll number** rather than assuming position — for each line, if
  the first field fails `isPlausibleRollNumber` and the second passes, use the second and treat the
  first as the name. That handles roll-first and name-first with no configuration and no question to
  answer. `parseRosterPaste` in `lib/identity/roll-number.ts` currently assumes **roll-first**, so this
  is a change to that function plus tests, not a new module.
- **A4 carries a HIGH review finding that must not be lost.** The three-write CTE **returns zero rows
  rather than raising** when the roll is unrostered or already claimed. The signup route must consume
  `returning student_id` and reject `rows.length !== 1` **before** setting the session cookie.
  Otherwise a student gets a valid cookie for a `students` row that does not exist:
  `getCurrentStudent()` is cookie-only with no existence check, the app renders normally, every event
  fails the FK and `app/api/events/route.ts:120-132` retries with `student_id = null` — captured but
  unattributable — and nothing surfaces until analysis.
- **A4 must also branch 23505 on `err.constraint`.** `app/api/auth/signup/route.ts:84` currently maps
  *any* 23505 to "An account with that email already exists.", so a roll collision would show a message
  about an email address that is fine. The spike confirmed `.constraint` carries the index name.
- **Prof. Singh has not approved the experimental contrast.** Three items need sign-off: dose rather
  than presence/absence, the 2× magnitude, and that crossword net is arm-confounded so primary outcomes
  must be timer-independent. `docs/meeting/2026-08-10_between-arm-contrast-brief.md` **must be corrected
  first** — it still calls reviving the adaptive arm "cheapest", which is false.
- **The point of no return is the FIRST REAL STUDENT SIGNUP.** Arm assignment is one-shot per
  enrollment. The database being empty means that line has not been crossed — which is also why the
  identity work is worth finishing before the pilot rather than after.
- **The cause of the wedged upload is still unknown.** `src_fe2d738baaac7ecd` sat in `processing`
  forever. `gemini-3.7-flash` was blamed and is **verified real**, so that explanation is dead. Leading
  hypothesis is a **429 against the free-tier cap of 20 requests/day** (~6 decks/day at 3 calls each).
  The pipeline has no retry, no backoff and no timeout, and `upload-actions.ts:97-98` says outright that
  a swallowed trigger error leaves the user seeing it "stuck in processing". Test with one upload on a
  fresh day before touching pipeline code.
- **Gemini free-tier limits, read off AI Studio 15 Aug 2026: RPM 5, RPD 20, TPM ~250K.** Free-tier input
  **is used to train Google's models**; only the paid tier carries the no-training guarantee. Fine for
  course material, disqualifying for anything student-derived.
- **ToS acceptance leaves no record.** `termsAccepted` is never sent or persisted and there is no
  column, while research consent is stored via `students.consented_at`. Both policy links are `href="#"`
  — the agreed-to documents do not exist.
- **No instructor account exists**, so `/instructor` cannot be reached at all until one is registered.
- **Ethics/IRB** — being consulted, not a blocker.
- **Region** — us-east-2 costs an Indian cohort ~200 ms inside a timed manipulation. Provision the real
  research database in ap-southeast-1.
- **`AGENTS.md` still has the "1 Aug" date error** for the dropped adaptive lever (sourced quote is
  4 Aug, `HANDOFF.md` §20). **`HANDOFF.md` ends §24 on a dangling fragment** from the 7 Aug agent death.

## Next 3 actions

1. **Build A3** (column order is not a blocker — make the parser detect the roll-number column) — `app/instructor/courses/[id]/roster/`
   (`page.tsx`, `roster-actions.ts`, `roster-form.tsx`), using `parseRosterPaste` from
   `lib/identity/roll-number.ts` and the `on conflict do nothing` insert above. Browser-verify: paste
   110 rolls with 2 duplicates, a blank and a junk line → receipt reads 108/2/1; re-paste identical →
   0 added and no `added_at` changes; remove an unclaimed row; a second instructor is refused.
2. **A4, the signup wiring — the review gate.** `rollNumber` state beside `joinCode`
   (`app/signup/page.tsx:13`) and into the payload (`:73-81`); route normalises, advisory precheck
   before `hashPassword`, the three-write CTE, `rows.length !== 1` guard, 23505 branched on
   `err.constraint`. **Mandatory adversarial review before commit.** Browser-verify with **real clicks**.
3. **B1, source-scoped review queue** — `app/instructor/courses/[id]/page.tsx` takes
   `searchParams: Promise<{source?: string | string[]}>`, validates `/^[A-Za-z0-9_]{1,64}$/`, and
   **ownership-checks `sources.uploaded_by = instructor.id`**; without that check the parameter is a
   straight IDOR into another instructor's items with live approve/reject buttons. Invalid or foreign
   param falls back to the full queue with a note, never errors.

## Do not redo

**From this session:**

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
  `handleSubmit` — was fixed in `1776ab1`.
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
