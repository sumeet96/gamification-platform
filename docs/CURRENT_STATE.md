# Current state — 15 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**The study now has a between-arm experimental contrast for the first time.** Every student is
randomised at signup into `time-tight` or `time-generous`, stored on
`course_enrollments.experimental_arm`, and the generous arm is a clean **2× time dilation** of the
tight one. `lever` and `time_limit` in `events` are now derived server-side in every scoring route —
previously they were read straight off the request body, so a devtools edit could forge arm
membership. Students no longer choose their own lever anywhere in the app.

**The app is deployed and live** at https://gamification-platform-six.vercel.app (demo, not the
research deployment) with all ten env vars set and the Neon compute function deployed on its own
credential.

**What is half-built / not done:** ~~`db/024` is written but NOT APPLIED~~ — **applied 15 Aug 2026**;
signup is no longer blocked at the DB level, though that has not yet been exercised in a browser.
~~Nothing is pushed.~~ Everything is pushed. The design has **not been approved by Prof. Singh**. The
content bank is nearly empty (8 approved items from one lecture), and the crossword time bonus is
knowingly arm-confounded.

## Working tree

- Branch `main`, **in sync with `origin/main`** (`e27ec19`). The two commits this checkpoint
  originally recorded as unpushed — `d7eddfa` (generation models) and `0566136` (randomised arms) —
  are pushed, along with the checkpoint commits that followed.
- Working tree clean apart from `docs/meeting/Aug 11 at 4-03 PM.m4a`, untracked **deliberately**
  (the `.txt` transcript is committed; the audio is not).
- **415 tests pass** (`npm test`). `npx tsc --noEmit` clean.
- **`npm run build` is NOT a type gate** — `next.config.mjs` sets `ignoreBuildErrors: true`. Use
  `npx tsc --noEmit`.

## In progress right now

Nothing is half-edited; the package is committed and verified.

**`db/024_add_time_dose_arms.sql` was applied on 15 Aug 2026** to `withered-lab-66603855`
(Gamification-pilot). Read-only preflight first confirmed the pre-state exactly as described here —
the original three-value CHECK (`'time'`, `'adaptive'`, `'none'`) and one `course_enrollments` row at
`'none'`. After: the five-value list, same one row, no rows moved. The applied-date is stamped in the
file header the way `db/010` and `db/023` do, and `db/schema.sql:861` already carried the widened
list. **Do not re-apply** — it is idempotent, so re-running is harmless, but it is done.

That clears the DB-level blocker that made `assignExperimentalArm()` write `'time-tight'` against a
three-value CHECK, raise 23514, and — because the student row and enrollment row share one CTE in
`app/api/auth/signup/route.ts` — fail **every student signup closed, creating nothing**. Signup has
**not** yet been exercised in a browser, so treat it as unblocked-in-the-database, not verified.

## Decisions made this session

- **The contrast is a TIME DOSE, not timer-vs-no-timer** — a no-timer control risks differential
  attrition: the less engaging arm drops out, so the arms differ in *who remained*, which is
  self-fulfilling and unfixable at analysis.
- **Generous is a clean 2× dilation** (base, min AND step all scaled) — scaling base and min alone
  would confound dose with the rate of tightening. Item 10/5/2 → 20/10/4; board 90/45/15 →
  180/90/30; grid 360/180/30 → 720/360/60. Both arms floor at the same streak.
- **The arm lives on `course_enrollments`, not `students`** — it is per-enrollment, which is what
  "randomise at student level, within section" needs. (A migration agent caught this; the brief it
  was given said `students.experimental_arm`, which does not exist.)
- **`lever`/`time_limit` are server-derived, never from the request body** — `GameConfig` rehydrates
  from `sessionStorage` and `configBelongsTo` only checks `ownerGameId`, so a devtools edit could
  claim an arm and have it logged as truth. Arm membership is exactly what this project never trusts
  from a client.
- **An unassigned student plays inert and logs `lever: 'none'`** — excludable at analysis, never
  silently seated in a live arm, never locked out.
- **Adaptive difficulty leaves the UI, its engine code stays** — it had nothing to adapt on
  (`difficulty` null across the bank, `empirical_p` zero). Does not reverse the "parked, not dead"
  ruling.
- **Crossword's arm-confounded time bonus is accepted** (~19 points/board) — it cannot be fixed
  without removing the manipulation, since the window's only effect is bonus decay. The analysis
  plan must arm-adjust crossword net.
- **Generation models changed** to `gemini-3.7-flash` (deployed pipeline) and `gpt-5-mini` (scripts).
- **Provenance records were deliberately NOT rewritten** — `scripts/import-terms.mjs`'s
  `GENERATOR_MODEL`, the bake-off tables, and dated `HANDOFF.md` entries still say `gpt-4.1-mini`
  because they record what actually generated existing rows.

Full rationale for all of the above: `DECISIONS.md`, section "The experimental contrast".

## Open questions / blocked on

- **Prof. Singh has not approved the contrast.** Three things need his sign-off because they shape
  what the paper can claim: dose rather than presence/absence, the 2× magnitude, and that crossword
  net is arm-confounded so primary outcomes must be timer-independent. The brief at
  `docs/meeting/2026-08-10_between-arm-contrast-brief.md` **must be corrected first** — it still
  calls reviving the adaptive arm "cheapest", which is false.
- **`gemini-3.7-flash` is unverified.** Confirm the id in Google AI Studio. A wrong id fails at
  request time and `upload-actions.ts` swallows the error, so it looks like an upload stuck in
  `processing` forever — which is what source `src_fe2d738baaac7ecd` ("Competing through joint
  innovation HBR") is currently showing.
- **The point of no return is the FIRST REAL STUDENT SIGNUP, not the course start.** Arm assignment
  is one-shot per enrollment; re-randomising after collection begins destroys the contrast.
- **Ethics/IRB** — the user has said it is being consulted and is not a blocker. Noted here only
  because it is the one item that cannot be fixed retroactively if collection has already started.
- **Instructor content actions are not ownership-scoped** — `retireItem`/`submitReviews` in
  `app/instructor/courses/[id]/actions.ts` take client ids with no course constraint. The obvious
  fix does not work: `sources` has no `course_id`. Needs an additive migration. Nil blast radius
  today (one instructor).
- **No session revocation**, and `SESSION_MAX_AGE_SECONDS` is still 30 days.
- **Region** — us-east-2 costs an Indian cohort ~200 ms round-trip inside a timed manipulation.
  Provision the real research database in ap-southeast-1.
- **`AGENTS.md` still has the "1 Aug" date error** for the dropped adaptive lever (the only sourced
  quote is 4 Aug, `HANDOFF.md` §20).
- **`HANDOFF.md` ends §24 on a dangling mid-sentence fragment** from the 7 Aug agent death.

## Next 3 actions

1. ~~Apply `db/024`~~ — **done 15 Aug 2026.**
2. **Exercise the arm end-to-end in a browser** (`db/024` unblocked this): sign up two students on
   join code `CST-2026`, confirm signup now succeeds at all, confirm they land in different arms
   (`select student_id, experimental_arm from course_enrollments`), and confirm `events.lever` and
   `events.time_limit` match their assigned arm rather than anything the client sent. API-level
   checks do not substitute here.
3. **Correct and send the contrast brief** (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`)
   to Prof. Singh — fix the false "cheapest" claim about the adaptive arm first, and add the three
   items needing his sign-off listed above.

## Do not redo

**From this session:**

- **Do not make the arm a client choice again.** The picker was removed from `/game-setup`,
  `app/games/match/page.tsx` and `app/games/word/page.tsx` on purpose.
- **Do not read `lever` or `time_limit` from the request body** in any scoring route. Use
  `getCurrentStudentArm()` + `resolveArmLever`/`resolveArmTimeDose` +
  `lib/game/round-lever.ts`. `app/api/answer/route.ts` is the reference implementation.
- **Do not scale only `TIME_BASE`/`TIME_MIN` and leave `TIME_STEP`** — that confounds dose with
  ramp rate. All three scale together.
- **Do not "fix" crossword's time bonus to be dose-independent** — the window is crossword's only
  lever effect, so that would silently drop crossword out of the contrast. Decided, recorded.
- **Do not delete `resolveLever`'s `'adaptive'` branch or `LeverSupport`'s `'both'`.**
- **Do not rewrite `scripts/import-terms.mjs`'s `GENERATOR_MODEL`** or the measured bake-off tables
  to the new model ids — they are provenance, not configuration.
- **Do not put `experimental_arm` on `students`.** It is per-enrollment by design.
- **Do not try to write route-level execution tests** — routes import `next/server` and `npm test` is
  plain `node --test` with no resolver; adding one means adding tooling `AGENTS.md` forbids.
- **Subagents died twice mid-package this session** (connection loss, then session limit), once
  leaving a route with added imports above code still trusting the client — type-clean and
  test-green. **Audit the tree after any agent failure; static checks will not catch this.**

**Carried forward:**

- Do not reopen crossword's difficulty lever; do not rebuild the check mechanic as always-auto-correct.
- **Do not "improve" the atomic check claim back into a read-then-write with a smarter index key.**
- Do not re-widen check scoping to the token TTL. **Do not add `'timeout'` to `terminal_reason`.**
- **Do not treat LLM-simulated difficulty as calibrated** without the validation study.
- **Do not trust "static checks pass" as evidence a change works.** **Open a browser.**
- **Do not re-investigate the "missing" 192 content items** — settled: two Neon projects, the docs
  described the archived `ancient-brook-62806105`. Nothing was deleted.
- **Do not read `.env.local`** — denied in `.claude/settings.local.json`. Use
  `node --env-file=.env.local` to run things without seeing values.
- **Do not pipe a generated secret into `vercel env add` without recording it** — CLI 59 defaults to
  `Sensitive`, which is write-only. Use `--no-sensitive` for anything a human must later type.
  `vercel env pull` also defaults to the **development** environment; pass `--environment=production`.
- Do not rewrite the 2-stage generation prompts in `content-processor.ts`, the O(N) batch selection
  loop in `review-queue.tsx`, or remove the `disabled` cascades in the review UI.
- Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild Connections. Do not fix
  board layout markup without killing the dev cache. Do not render `distractors` as board tiles. Do
  not force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit in the working
  tree; stage by name.
