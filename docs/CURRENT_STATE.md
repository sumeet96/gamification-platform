# Current state — 12 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

The **Instructor Journey** (previously deferred) has now been partially built. A dual-role signup system is in place, and a **Professor Dashboard** exists at `/instructor`. This includes isolated course creation, where an instructor signs up via a `.env.local` secret (`PROFESSOR_INVITE_SECRET`) and generates courses with unique `join_code`s.
The student signup path has been securely rebuilt to require a `join_code` (resolving item A from the deployment package) and defaults to `experimental_arm = 'none'` since the contrast is still undecided. The auth routes passed an adversarial security review, patching a hash-exhaustion DoS vector and a timing attack.

## Working tree

- Branch `main`, clean, up to date with `origin/main`.
- Migrations `db/001`–`db/022` exist. `022_add_instructors_and_courses.sql` has been folded into `schema.sql` and manually applied to the Neon database by the user.

## In progress right now

- **Content Management Interface:** The professor dashboard allows creating a course, but clicking "Manage Content" leads to an unbuilt `/instructor/courses/[id]` route. This is where lecture slide upload and AI-generated question review will go.

## The research design — the top blocker, unchanged

**There is still no between-arm experimental contrast.** Without one there is no experiment, only an
instrumented app. A decision brief for Prof. Singh was written this session at
`docs/meeting/2026-08-10_between-arm-contrast-brief.md` — read it before touching this topic.

Findings from this session that sharpen it:

- **`AGENTS.md` has a date error.** It says the adaptive lever "was reportedly dropped on 1 Aug." The
  only sourced quote ("adaptive difficulty… I have shelved for now") is in `HANDOFF.md` §20, cited to
  the **4 Aug** transcript. `HANDOFF.md` §16 (1 Aug) does not mention it. **This has not been fixed in
  `AGENTS.md` yet** — it needs correcting, carefully, without softening the entry.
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
  experimental data** — that was a deliberate decision, not an oversight.
- **The time manipulation differs in kind across games**: quiz is a per-item countdown (~10s) and
  match a per-board countdown (~90s) — both can *fail* the student; crossword counts *up*, never
  terminates, and only decays a bonus. Pooling these as one treatment has a construct-validity
  problem. Recommendation: analyse per game, and compare arms on timer-independent outcomes
  (accuracy, continues taken, abandonment rate, time-on-task, items per session, return sessions).
  Do **not** convert crossword to a countdown — that needs a `'timeout'` terminal reason, which
  `DECISIONS.md` forbids.
- **A plain no-timer control risks differential attrition** — if the control arm is less engaging they
  play less and drop out, so the arms end up differing in *who remained*, which is self-fulfilling and
  unfixable at analysis time. Two better options were put to the user and are in the brief:
  **(A) dose rather than presence/absence** — both arms get a clock, one tight and one generous
  (cheap: `resolveLever()` already returns a `timeLimit`, so it is a different constant); and
  **(B) crossover** — each group gets the timer in a different half of term.
- **Pre/post testing is an outcome measure, not a contrast.** With one group, ~20 sessions of the
  course sit between the tests and explain gains at least as well as the games do. Splitting by
  *course section* does not fix it — with few sections the unit of assignment becomes the section, so
  time of day, teaching staff and cohort composition are all confounded, plus contamination between
  sections. **Randomise at student level, within section.**

## Content pipeline — measured, not asserted

- **192 content items live (151 active, 41 retired).** Only **17 have `difficulty`** (all MCQs, all
  *simulated*). **Zero have `empirical_p`.** Term-definition rows have neither.
- Only one end-to-end yield figure has ever been measured: the 2 Aug calibration run kept **33 of 50
  (66%)**, 10 repairable, 7 rejected as chart-title terms, binned d1–d5 as [6, 7, 5, 7, 8].
  **Generation itself has never had an acceptance rate measured.**
- The four over-rejecting-validator incidents `AGENTS.md` refers to, with real numbers: a clue-leak
  rule rejected 5 of 8 valid items (yield 3 → 13 after fix); caption detection failed (9 pages → 6
  drafts + 3 captions); an item-gap screen found 5 of 50 broken (regenerated 29, 1 broken); and
  glossary-sourced distractors paired near-synonyms, so generation-only was adopted. **All four were
  caught post-hoc by play-testing or screening — there is no standing quality gate.**
- **Two deadlocks worth naming.** (i) Calibration results were deliberately never written to the
  database because "the write waits until the experimental contrast is settled", while reviving the
  adaptive arm depends on that write. (ii) `empirical_p` requires a cohort, and the first cohort *is*
  the pilot — so an adaptive arm at pilot could only ever run on simulated difficulty covering ~9% of
  the bank. **Sequencing that resolves both: pilot 1 collects `empirical_p` as a byproduct; a later
  term can run a genuine adaptive arm on real calibration.**
- **The user intends to scrap and regenerate the entire question bank.** Note the split: regeneration
  runs on **Gemini** (cheap, non-student data, `gemini-bulk` agent exists) — it is *difficulty
  simulation* that needs the local LLM and is infrastructure-heavy. If the contrast is time-based,
  difficulty calibration is **off the critical path for the pilot entirely**.
- **Before building anything on LLM-simulated difficulty, validate the instrument** (agreed as
  worthwhile, not yet specced): ~40 items including known-easy and known-hard controls, Prof. Singh
  rates them blind into the 5 levels, then compute weighted kappa / Spearman against the simulation.
  Repeat against `empirical_p` after the pilot. Caution recorded: instructors are poor predictors of
  item difficulty (expert blind spot), so agreement with the professor is a weaker target than
  agreement with observed facility.

## Instructor journey — Active

**A Professor Dashboard is now live.**
- Instructors sign up at `/signup` using `PROFESSOR_INVITE_SECRET`.
- The dashboard lives at `/instructor` and allows creating courses with unique join codes.
- `proxy.ts` ensures strict role isolation (instructors cannot access `/dashboard`, students cannot access `/instructor`).

**Next up:** Building the content upload and question review loop. The previous "cheap middle option" (exporting for Prof. Singh to mark up offline) has been upgraded by the user to a real UI within the newly built Professor Dashboard.

## Deployment — assessed this session, nothing deployed yet

### Decisions the user made this session

1. **Signup becomes invite-code based.** (BUILT - Student join codes active)
2. **Build an Instructor Dashboard.** (BUILT)
3. **`secure: true` cookie flag is now unconditional.** (BUILT)
4. **Experimental arm is temporarily hardcoded to `'none'` until decided.** (BUILT)

### Deployment work package (Remaining)

**B. Domain restriction, built but off.** Cleanest pattern: an env var (e.g. `SIGNUP_ALLOWED_DOMAINS`)
that is empty by default, meaning no restriction. No code change needed later — just set the value.

**C. Session / shared-device fix** — *this is a research-data problem, not only a security one*.
`lib/auth/session.ts` issues a 30-day cookie and there is **no logout control**. On a shared lab
machine, student B plays on student A's session and **B's answers are logged as A's**, silently
corrupting the per-question attribution the whole study rests on. Three cheap layers, all
recommended: a visible **logout control**; **shorten the session** from 30 days to ~12 hours; and a
persistent **"playing as <name>"** indicator with a switch-account affordance.

**D. Database separation** — see the step-by-step below.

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
  bandwidth headroom for 60–120 students inside one timetabled hour.
- Neon **scale-to-zero** means the first student of a session eats a cold start — harmless, but do not
  misread it as a bug during class.
- **Rehearse on the live URL**, not localhost, with 3–4 real people on their own devices, a week
  before session one. Every failure in this project was found by using the thing.
- **Bus factor of one.** Decide the fallback if it breaks mid-session and you are unreachable.
- **Ethics / institutional approval is not recorded anywhere in this repo.** Signup does capture a
  consent tick, which is more than nothing, but a checkbox is not IRB clearance. Per-question
  behavioural data on identifiable students in a graded course usually requires it, lead times run to
  weeks, and the pilot is mid-September. **Confirm this before anything else on this list.**

## Open questions / blocked on

- **The between-arm contrast** — blocked on Prof. Singh. Brief is written and ready.
- **Ethics approval** — blocked on the user / institution. Possibly the most time-critical item here.
- **Enrollment policy detail** — single-use vs capped invite codes; whether codes carry arm/section.
- **Neon topology** — separate project or branch (see step 1 above).
- **`AGENTS.md`'s 1 Aug date error** — needs correcting without softening the entry.
- **Residual stale-anchor bug** (from the crossword work, low severity): a *second* page refresh in
  one round can leave a stale `board_served` row that becomes round 2's anchor, inflating elapsed time
  and deflating the time bonus. Fix direction: in `resolveServeAnchor`'s `completed` determination,
  match by `board_complete.created_at >= board_served.created_at` rather than exact nonce equality.
- **`db/012`** (Connections' mistake-budget race) — still unwritten, but `claimCrosswordCheckSlot` in
  `lib/games/crossword-serve-anchor.ts` is now a proven atomic-claim template for exactly that shape.
- **Production data hygiene** — the verification account and test rows must be excluded before
  analysis. Prefer an analyst-time exclusion query over deleting rows.

## Next 3 actions

1. **Confirm ethics/IRB status.** Nothing else on the deployment path matters if this blocks, and it
   has the longest lead time. Not a coding task.
2. **Build the Content Management & AI Review UI** at `/instructor/courses/[id]`.
3. **Send the brief** (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`) to Prof. Singh and get
   the contrast decided. Note the brief still describes option 1 (revive adaptive) as "cheapest" —
   **that is now known to be wrong** (no calibrated difficulty exists, `empirical_p` is zero) and
   should be corrected before sending.

## Do not redo

- **Do not reopen crossword's difficulty lever**, and do not rebuild the check mechanic as
  always-auto-correct — built, reviewed, rejected on both design and security grounds.
- **Do not "improve" the atomic check claim back into a read-then-write with a smarter index key.**
  Five answer-key extraction paths were found across five review rounds; three were variants of that
  mistake. No index key can lock a read-then-write.
- **Do not re-widen check scoping to the token TTL** — it breaks the keep-going round loop.
- **Do not add `'timeout'` to `terminal_reason`.**
- **Do not convert crossword's clock to a countdown** to make the arms uniform — see above.
- **Do not build an instructor upload platform before the pilot.** Deliberately deferred; do the
  export/review loop instead if anything. (Note: Being explicitly overridden by user currently).
- **Do not treat LLM-simulated difficulty as calibrated** without running the validation study first.
- **Do not trust "static checks pass" as evidence a change works** — four packages here passed every
  static check while broken. **Open a browser.**
- **Constrain verification agents explicitly**: read-only SELECTs, no secrets printed, existing dev
  login only. One agent this session ran a raw `UPDATE` against live Neon and created a production
  account. A read-only integrity check confirmed no timestamps were actually mutated.
- *(Carried forward)* Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild
  Connections or assemble a second Connections board from the existing bank. Do not fix board layout
  markup without killing the dev cache (`rm -rf .next/dev .next/cache`). Do not render `distractors`
  as board tiles. Do not force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit
  in the working tree; stage by name.
