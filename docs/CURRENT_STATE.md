# Current state — 13 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

The **Instructor Journey** is now largely built. A dual-role signup system is in place and a
**Professor Dashboard** exists at `/instructor`: an instructor signs up via a `.env.local` secret
(`PROFESSOR_INVITE_SECRET`) and creates courses with unique `join_code`s. The student signup path
requires a `join_code` (item A of the deployment package) and defaults to `experimental_arm = 'none'`
because the contrast is still undecided. The auth routes passed an adversarial security review that
patched a hash-exhaustion DoS vector and a timing attack.

**Content management and review are now built too** (an Antigravity session on 12 Aug, while Claude
limits were exhausted — commit `06e5314`):

- `/instructor/courses/[id]` exists and is populated: `pdf-uploader.tsx`, `review-queue.tsx`,
  `review-item.tsx`, plus `actions.ts` and `upload-actions.ts`.
- The review queue has tabs separating **Multiple Choice** from **Terms & Definitions**. Batch
  `Select All` / `Approve Selected` / `Reject Remaining` scope strictly to the active tab. An O(N·M)
  render-time lookup was reduced to O(N) with Sets, and `disabled` cascades were added to freeze
  interaction during pending mutations.
- `neon-functions/content-processor.ts` now runs a **2-stage generation pipeline for terms** as well
  as MCQs, mirroring `scripts/generate-terms.mjs`: stage 1 derives a concept glossary from the
  lecture PDF (excluding dates and data points), stage 2 expands each concept into the four-game
  study fields (`clue`, `example_sentence`, `distractors`, variants). MCQs and terms are written to
  `content_items` inside a single Postgres transaction (`BEGIN`/`COMMIT`/`ROLLBACK`).

Full narrative in `HANDOFF.md` §25.

## Working tree

- Branch `main`. Commit `06e5314` is the head; the code above is committed and pushed.
- Migrations `db/001`–`db/022` exist; nothing new was added by the 12 Aug work.
  `022_add_instructors_and_courses.sql` is folded into `schema.sql` and was manually applied to Neon.
- **Untracked scratch files sit in the working tree** from the 12 Aug session: `check-db.ts`,
  `check-constraint.ts`, `check-title.ts`, `test-ai.ts`, `trigger.ts`. Decide whether to keep,
  move to `scripts/`, or delete. Also untracked: `docs/meeting/Aug 11 at 4-03 PM.{m4a,txt}`.
- `HANDOFF.md` still ends §24 on a dangling mid-sentence fragment
  (`(rewritten this session) and DECISIONS.md's crossword entries.`) — damage from the subagent that
  died mid-edit on 7 Aug, never repaired. §25 was appended after it.

## The 11 August supervisor meeting

Transcript: `docs/meeting/Aug 11 at 4-03 PM.txt`. **Read it, not this summary, before acting on it.**

**Transcription quality is poor and speaker diarization is unreliable** — Speakers 1 and 3 are clearly
mixed and both act as supervisors; Speaker 2 is the builder. Treat 1 and 3 collectively. Several
exchanges degrade into unintelligible fragments, and the section on group assignment is one of them.

What is legible and sourced:

- **Enrollment is 110 students, confirmed by the course owner** ("120 students" → corrected → "108 or
  110, 110"). `AGENTS.md` still says "~60–120" and should be tightened to 110.
- **The course runs in September**, confirming the mid-Sept pilot window.
- **Join-code enrollment was endorsed by the supervisors, not just chosen by us.** Students sign up
  against an instructor/course code; a student should eventually be able to join more than one
  course, but for the pilot "one course only, at max one or two" is accepted.
- **Domain restriction is explicitly not the chosen approach** — "I was not restricting the domain."
  Course codes serve that purpose instead. This downgrades deployment item B below.
- **The instructor approve/reject review dashboard was requested by the supervisor**, with a concrete
  reason: slides containing images or charts produce questions that merely quote the chart heading
  ("How much does industry matter really?" with options like "McGrahan and Porter"). This is the same
  failure the 2 Aug calibration found (7 of 50 rejected as chart-title terms) — now independently
  confirmed by a domain expert. The 12 Aug review queue is the response to this.
- **The word/term games were praised** — "the work has been good in terms of the terms it picks" for
  the Digital Transformation material.
- **Gemini rate limits were hit during generation and OpenAI models were used instead.** A supervisor
  offered their personal Google Gemini Pro annual key (₹20,000/yr) for the project. Note the
  standing rule: non-student calls may use cheap providers; student-derived data may never go to
  Chinese-hosted endpoints. A shared personal key needs a decision on handling before it goes in
  `.env.local`.
- **Hosting is expected next** — "if you can host it, that will be good. I'll host it first thing
  once it comes back."
- **Ethics / IRB was not mentioned at all.** Third consecutive meeting with no mention.

## The research design — the top blocker, still unresolved

**There is still no decided between-arm experimental contrast.** Without one there is no experiment,
only an instrumented app. The decision brief is at
`docs/meeting/2026-08-10_between-arm-contrast-brief.md` — read it before touching this topic.

**What the 11 Aug meeting did and did not settle.** The time lever was raised and not objected to —
"we have just kept it as… timer… time", answered with "which is fine". That is consistent with the
user's decision to scrap the difficulty arm and keep time. But the very next exchange raises
assignment — "like test group… I was still wondering about that… how would we distribute?" — and the
transcript degrades into fragments with no legible answer. **So: the lever is tacitly agreed, the
assignment design is not.** Nothing in the transcript indicates the 10 Aug brief was sent or
discussed; none of its options (dose, crossover, presence/absence) appear.

Findings that sharpen the question, carried forward:

- **`AGENTS.md` has a date error.** It says the adaptive lever "was reportedly dropped on 1 Aug." The
  only sourced quote ("adaptive difficulty… I have shelved for now") is in `HANDOFF.md` §20, cited to
  the **4 Aug** transcript. `HANDOFF.md` §16 (1 Aug) does not mention it. **Still not fixed** — it
  needs correcting, carefully, without softening the entry.
  Consequence: Prof. Singh *has* heard that adaptive difficulty is off; he has never heard that this
  removes the independent variable.
- **The user has decided to scrap the difficulty arm entirely and keep the time arm.** Not yet
  executed. When it is: `lever: 'both'` becomes `'time'` on four registry entries, `LeverSupport`
  collapses to `'time' | 'none'`, and — importantly — `DECISIONS.md` currently records the adaptive
  lever as "parked deliberately, not dead", with an explicit carve-out in `AGENTS.md`'s
  delete-obsolete-machinery rule. **Scrapping it reverses that and needs a superseding
  `DECISIONS.md` entry before the machinery in `lib/game/engine.ts` is deleted.**
- **The time lever is not available on all games.** Of six enabled tiles, five can carry it (quiz
  normal + rapid, match, choose-word, crossword). **Connections ships `lever: 'none'` and produces no
  experimental data** — a deliberate decision, not an oversight.
- **The time manipulation differs in kind across games**: quiz is a per-item countdown (~10s) and
  match a per-board countdown (~90s) — both can *fail* the student; crossword counts *up*, never
  terminates, and only decays a bonus. Pooling these as one treatment has a construct-validity
  problem. Recommendation: analyse per game, and compare arms on timer-independent outcomes
  (accuracy, continues taken, abandonment rate, time-on-task, items per session, return sessions).
  Do **not** convert crossword to a countdown — that needs a `'timeout'` terminal reason, which
  `DECISIONS.md` forbids.
- **A plain no-timer control risks differential attrition** — if the control arm is less engaging they
  play less and drop out, so the arms end up differing in *who remained*, which is self-fulfilling and
  unfixable at analysis time. Two better options are in the brief:
  **(A) dose rather than presence/absence** — both arms get a clock, one tight and one generous
  (cheap: `resolveLever()` already returns a `timeLimit`, so it is a different constant); and
  **(B) crossover** — each group gets the timer in a different half of term.
- **Pre/post testing is an outcome measure, not a contrast.** With one group, ~20 sessions of the
  course sit between the tests and explain gains at least as well as the games do. Splitting by
  *course section* does not fix it — with few sections the unit of assignment becomes the section, so
  time of day, teaching staff and cohort composition are all confounded, plus contamination between
  sections. **Randomise at student level, within section.** With 110 students confirmed, a
  student-level split gives ~55 per arm.

## Content pipeline — measured, not asserted

- **The baseline database now has 0 active content items.** On 14 Aug `db/023` was applied and all
  22 remaining active MCQs were retired with reason `pre-pilot-reset`, leaving 35 rows all retired
  (22 `pre-pilot-reset`, 13 `superseded`). This was deliberate: the bank is to be re-seeded through
  the instructor review UI. **Consequence: every game tile has nothing to serve until a lecture is
  uploaded and approved** — there were already zero `term_definition` rows, so match,
  choose-the-right-word, crossword and Connections were empty before this too.
- **These item counts are now known to be wrong for the live database — see the warning below.**
  Historically recorded: 192 content items (151 active, 41 retired), only **17 with `difficulty`**
  (all MCQs, all *simulated*), **zero with `empirical_p`**, term-definition rows with neither.
- **⚠ Those numbers describe a different Neon project from the one the app now connects to.** A
  14 Aug preflight found the connected database holds **35 items (22 active, all `mcq`), zero term
  rows, zero students, zero events**. Cause established: there are **two** Neon projects, and
  `.env.local` points at `Gamification-pilot` (`withered-lab-66603855`, **us-east-2**), which the
  user created on 12 Aug to separate pilot work from the original project. **It is the baseline
  environment for the pilot, not the pilot database** — and it is the correct target for the demo
  deployment. The historical data lives in `Gamification` (`ancient-brook-62806105`,
  **ap-southeast-1**), whose only branch is now **archived**. Nothing was deleted. Every item count
  in the docs written before 14 Aug refers to the archived project. Full entry in `DECISIONS.md`.
- **⚠ Region is an open item for the real pilot.** us-east-2 adds ~200 ms round-trip for an Indian
  cohort versus ap-southeast-1, and the manipulation under study is *time pressure*. Fine for a
  baseline; provision the actual pilot database in ap-southeast-1.
- Only one end-to-end yield figure has ever been measured: the 2 Aug calibration run kept **33 of 50
  (66%)**, 10 repairable, 7 rejected as chart-title terms, binned d1–d5 as [6, 7, 5, 7, 8].
  **Generation itself has never had an acceptance rate measured** — and the new 2-stage term pipeline
  in `content-processor.ts` has no measured yield at all.
- The four over-rejecting-validator incidents `AGENTS.md` refers to, with real numbers: a clue-leak
  rule rejected 5 of 8 valid items (yield 3 → 13 after fix); caption detection failed (9 pages → 6
  drafts + 3 captions); an item-gap screen found 5 of 50 broken (regenerated 29, 1 broken); and
  glossary-sourced distractors paired near-synonyms, so generation-only was adopted. **All four were
  caught post-hoc by play-testing or screening.** The instructor review queue is now the standing
  quality gate that did not previously exist — but it is human review, not an automated gate, and it
  has not yet been used on a real batch.
- **Two deadlocks worth naming.** (i) Calibration results were deliberately never written to the
  database because "the write waits until the experimental contrast is settled", while reviving the
  adaptive arm depends on that write. (ii) `empirical_p` requires a cohort, and the first cohort *is*
  the pilot — so an adaptive arm at pilot could only ever run on simulated difficulty covering ~9% of
  the bank. **Sequencing that resolves both: pilot 1 collects `empirical_p` as a byproduct; a later
  term can run a genuine adaptive arm on real calibration.**
- **The user intends to scrap and regenerate the entire question bank.** Regeneration runs on
  **Gemini** (cheap, non-student data, `gemini-bulk` agent exists) — it is *difficulty simulation*
  that needs the local LLM and is infrastructure-heavy. If the contrast is time-based, difficulty
  calibration is **off the critical path for the pilot entirely**. Note the 11 Aug rate-limit problem:
  a bulk regeneration of the whole bank will hit Gemini free-tier limits.
- **Before building anything on LLM-simulated difficulty, validate the instrument** (agreed as
  worthwhile, not yet specced): ~40 items including known-easy and known-hard controls, Prof. Singh
  rates them blind into the 5 levels, then compute weighted kappa / Spearman against the simulation.
  Repeat against `empirical_p` after the pilot. Caution recorded: instructors are poor predictors of
  item difficulty (expert blind spot), so agreement with the professor is a weaker target than
  agreement with observed facility.

## Deployment — nothing deployed yet

### Decisions already made and built

1. **Signup is invite-code based.** (BUILT — student join codes active, supervisor-endorsed 11 Aug)
2. **Instructor Dashboard.** (BUILT — `/instructor`, role-isolated in `proxy.ts`)
3. **`secure: true` cookie flag is unconditional.** (BUILT)
4. **Experimental arm hardcoded to `'none'` until decided.** (BUILT — and still the case)
5. **Content upload + AI question review UI.** (BUILT 12 Aug — `/instructor/courses/[id]`)

### Remaining deployment work

**B. Domain restriction — deprioritised.** The 11 Aug meeting explicitly chose course codes over
domain restriction. If wanted later, the cheap pattern is an env var (`SIGNUP_ALLOWED_DOMAINS`) empty
by default. Not a blocker.

**C. Session / shared-device fix — partially done.** A **logout control now exists**
(`components/LogoutButton.tsx`, wired into both `/dashboard` and `/instructor`, with
`app/api/auth/logout/route.ts`). Still outstanding: `lib/auth/session.ts:11` remains
`SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30` (**30 days**) — shorten to ~12 hours; and there is no
persistent **"playing as \<name\>"** indicator with a switch-account affordance. This is a
research-data problem, not only a security one: on a shared lab machine, student B plays on student
A's session and **B's answers are logged as A's**, silently corrupting the per-question attribution
the whole study rests on.

**D. Database separation** — see below.

### Database separation, step by step

Today a **single Neon project (`ancient-brook-62806105`) serves dev, verification and what will be the
research dataset**, and it already contains a throwaway verification account
(`crossword.verify.8aug@example.com`, student id `s_gmQsM1_Z49UrPjzS`) plus test event rows.

1. Decide **separate Neon project** (cleanest — supports a plain "research data was isolated"
   statement in the methods) **or a branch** of the existing project (easier, shares quota, weaker
   isolation claim). Verify current free-tier project/branch limits in the Neon dashboard first.
2. Create it. Do **not** clone the existing data — the point is a clean database.
3. Apply `db/001` … `db/022` **in order**. They are additive and ordered. Check whether a migration
   runner exists; if not, apply them in sequence manually. Run the read-only preflight first, as this
   repo always does.
4. Generate a **fresh `SESSION_SECRET`** for production. **It must differ from the dev one** — sharing
   it lets dev sessions authenticate against live data.
5. Seed content: the question bank is to be regenerated anyway, so seed the new database from the
   regenerated bank rather than copying the current 192 rows.
6. Point Vercel's `DATABASE_URL` at the new database (pooled connection string). Keep the existing
   project as dev.
7. Smoke-test signup → login → play, and confirm event rows land in the **production** database.

### Other pre-pilot items

- Check Vercel **Hobby non-commercial terms** as they apply to a university study, and function /
  bandwidth headroom for **110 students** inside one timetabled hour.
- Neon **scale-to-zero** means the first student of a session eats a cold start — harmless, but do not
  misread it as a bug during class.
- **Rehearse on the live URL**, not localhost, with 3–4 real people on their own devices, a week
  before session one. Every failure in this project was found by using the thing.
- **Bus factor of one.** Decide the fallback if it breaks mid-session and you are unreachable.
- **Ethics / institutional approval is not recorded anywhere in this repo**, and has now gone
  unmentioned in three consecutive supervisor meetings. Signup captures a consent tick, which is more
  than nothing, but a checkbox is not IRB clearance. Per-question behavioural data on identifiable
  students in a graded course usually requires it, lead times run to weeks, and the pilot is
  mid-September. **Confirm this before anything else on this list.**

## Open questions / blocked on

- **The between-arm contrast** — lever tacitly agreed (time), **assignment design still undecided**.
  Blocked on Prof. Singh. Confirm whether the 10 Aug brief was ever sent; the 11 Aug transcript
  suggests not.
- **Ethics approval** — blocked on the user / institution. Probably the most time-critical item here.
- **The shared Gemini API key** offered on 11 Aug — accept it or not, and where it lives.
- **Enrollment policy detail** — single-use vs capped invite codes; whether codes carry arm/section.
- **Neon topology** — separate project or branch (see step 1 above).
- **`AGENTS.md` corrections** — the 1 Aug date error, and the "~60–120 students" figure now confirmed
  at 110.
- **Untracked scratch scripts** — keep, relocate, or delete.
- **Residual stale-anchor bug** (from the crossword work, low severity): a *second* page refresh in
  one round can leave a stale `board_served` row that becomes round 2's anchor, inflating elapsed time
  and deflating the time bonus. Fix direction: in `resolveServeAnchor`'s `completed` determination,
  match by `board_complete.created_at >= board_served.created_at` rather than exact nonce equality.
- **`db/012`** (Connections' mistake-budget race) — still unwritten, but `claimCrosswordCheckSlot` in
  `lib/games/crossword-serve-anchor.ts` is a proven atomic-claim template for exactly that shape.
- **Production data hygiene** — the verification account and test rows must be excluded before
  analysis. Prefer an analyst-time exclusion query over deleting rows.

## Next 3 actions

1. **Confirm ethics/IRB status.** Nothing else on the deployment path matters if this blocks, it has
   the longest lead time, and it has now been skipped in three meetings. Not a coding task.
2. **Send the brief** (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`) and get the
   *assignment* design decided — the lever itself is effectively settled as time. Note the brief still
   describes option 1 (revive adaptive) as "cheapest" — **that is now known to be wrong** (no
   calibrated difficulty exists, `empirical_p` is zero) and should be corrected before sending.
3. **Exercise the new instructor pipeline against a real lecture PDF, in a browser.** Upload → 2-stage
   generation → review queue → approve → items land active in `content_items`. Nothing about the
   12 Aug work has been verified against real data, and this repo's rule is that static checks are
   structurally blind to the failures that actually happen here.

## Do not redo

- **Do not reopen crossword's difficulty lever**, and do not rebuild the check mechanic as
  always-auto-correct — built, reviewed, rejected on both design and security grounds.
- **Do not "improve" the atomic check claim back into a read-then-write with a smarter index key.**
  Five answer-key extraction paths were found across five review rounds; three were variants of that
  mistake. No index key can lock a read-then-write.
- **Do not re-widen check scoping to the token TTL** — it breaks the keep-going round loop.
- **Do not add `'timeout'` to `terminal_reason`.**
- **Do not convert crossword's clock to a countdown** to make the arms uniform — see above.
- **Do not treat LLM-simulated difficulty as calibrated** without running the validation study first.
- **Do not trust "static checks pass" as evidence a change works** — four packages here passed every
  static check while broken. **Open a browser.**
- **Constrain verification agents explicitly**: read-only SELECTs, no secrets printed, existing dev
  login only. One agent ran a raw `UPDATE` against live Neon and created a production account. A
  read-only integrity check confirmed no timestamps were actually mutated.
- **Do not rewrite the 2-stage generation prompt architecture in `content-processor.ts`.** It is
  structured to mirror `scripts/generate-terms.mjs` deliberately. *(from the 12 Aug session)*
- **Do not rewrite the batch UI selection loop** in `review-queue.tsx` — it is O(N) Set-based on
  purpose. *(from the 12 Aug session)*
- **Do not remove the `disabled` prop cascades in the review UI** — they prevent submit-desync bugs.
  *(from the 12 Aug session)*
- *(Carried forward)* Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild
  Connections or assemble a second Connections board from the existing bank. Do not fix board layout
  markup without killing the dev cache (`rm -rf .next/dev .next/cache`). Do not render `distractors`
  as board tiles. Do not force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit
  in the working tree; stage by name.

## Superseded note

The 12 Aug Antigravity session replaced this file with a 21-line summary of its own work, dropping
~200 lines of accumulated project state. That content is restored above and merged with the 12 Aug
build and the 11 Aug meeting. `HANDOFF.md` §25 is the correct record of that session and is unchanged.
