# Current state — 31 August 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## Where we are

The pilot line is green: **740 tests, 740 pass**, `npx tsc --noEmit` clean, production healthy at
`https://gamification-platform-six.vercel.app`. Three things shipped and are live: a **public
`/about` page** (the only page an unauthenticated visitor can read, carrying the consent summary and
the contact address), **multi-course support** (a student can hold more than one course; there is a
course switcher and a join flow), and **mandatory date-of-birth and gender at signup**.

The big change this session was **not** code: the experimental design was reopened and replaced. It
was a single between-subjects time-dose contrast; it is now a **2×2 factorial** — Factor A the timer
(on/off), Factor B social comparison (shown/hidden), drawn independently per enrollment and fixed for
the student's whole term. Both factors now **exist and draw correctly but are wired to nothing**:
`db/039` and `db/040` are applied to live Neon, the two pure modules are committed, and no route
draws either value, so no student is affected yet.

The pilot's real blocker is unchanged and is not technical: the **Business Gamification corpus has
zero content items in the database**. The 81 that exist are all DT-2026 (course 8), retired as
obsolete corpus.

## Working tree

Branch `main`, pushed and in sync with `origin/main`.

**PUSHING `main` DEPLOYS PRODUCTION.** The pilot Vercel project is git-connected — verified 31 Aug by
`vercel inspect`, which showed a production deployment created by the push with no `vercel --prod`
run, plus a `gamification-platform-git-main-…` alias. `docs/architecture/vault-branch-isolation.md`
said the opposite and was believed twice before anyone checked; both it and `AGENTS.md` are now
corrected. Consequence: **the "deploy the Neon function before the app" rule has no mechanism behind
it any more.** If a change touches `neon-functions/`, run `npx neonctl deploy` BEFORE `git push`.

Only uncommitted file is `app/api/questions/route.ts`, whose diff is **empty** — a CRLF/LF artifact,
confirmed again this session with `git diff --numstat` (no output). Deliberately never staged.
Note this matters beyond tidiness: `npx vercel --prod` ships the *working tree*, not the branch, so
the emptiness of this diff is what makes a deploy safe.

## In progress right now

**Package P3 of the plan — the point of no return. Not started.**

Plan file: `C:\Users\96sum\.claude\plans\let-s-estimate-social-comparison-cosmic-bachman.md`
(approved). P0b/P1/P2 are done and committed; P3 is next.

P3 wires the two draws into the routes. Files:

- `app/api/auth/signup/route.ts` (~:146, where `assignExperimentalArm()` is called and written into
  the three-CTE claim→student→enrollment chain)
- `app/api/courses/join/route.ts` (~:125) — **the second draw site, easy to miss.** A join that
  writes no `comparison_arm` produces a permanently unassigned enrollment nothing will notice.
- `lib/auth/current-student.ts` — `resolveActiveEnrollment()` at :57-103 must return `comparison_arm`
  off the **same row** (its own header explains why course and arm must be one fact about one
  enrollment); add a `getCurrentStudentComparisonArm()` wrapper beside `getCurrentStudentArm()` :124
- `app/api/auth/me/route.ts` :33-39 — **fix the latent bug found this session** (below)
- `app/dashboard/page.tsx` :48-52 — local `MeOk` interface drops `arm`; widen it

Next concrete step: extend both enrollment INSERTs to carry `comparison_arm` from
`assignComparisonArm()`, in the **same commit**. Then adversarial review (mandatory — touches auth and
randomisation), then push.

## Decisions made this session

- **The design is a 2×2 factorial, not a single contrast** — because at ~55/arm the minimum detectable
  effect on a test score is d ≈ 0.53, and Sailer & Homner (2020) report gamification at 0.49
  cognitive / 0.36 motivational / 0.25 behavioural, all below it. A single contrast would have
  produced a null nobody could interpret. Five cited notes in `docs/literature/2026-08-31_*.md`.
- **Factor A changed from dose (tight vs generous) to presence/absence (timer vs no timer)** — because
  presence/absence is the element-level question the field actually asks. **This reverses the
  no-timer ruling in `DECISIONS.md`**, which was correct when the timer was the only lever; it is not
  once untimed students still earn points and half of them carry the leaderboard.
- **Section is never the treatment** — two sections is a two-cluster design with zero degrees of
  freedom for the cluster term. Not estimable, not merely underpowered. Randomise per student,
  balanced within section, keep section in the model.
- **The comparison set is stratified by time arm** — see "things I got wrong" below.
- **Standings refresh at fixed times (09:00/14:00/20:00 IST), not live** — user's own call, and a good
  one: it deletes the realtime layer `PROJECT_MAP` §L1 flagged as L1's dominant cost. Implemented by
  bucketing the clock to the last boundary, so **no cron is needed**.
- **`time-off` ≠ `none`, and `comparison-hidden` ≠ NULL.** In each pair the first is a student drawn
  into a control condition; the second was never randomised and is excluded. Collapsing either
  destroys the control group silently.
- **Two-phase delivery**: randomisation before first signup, exposure in weeks 3–5, with a drop-dead
  date (end of teaching week 6 or the course midpoint) after which Factor B is abandoned as an
  unanalysed covariate.

## Open questions / blocked on

- **Prof. Singh has approved none of this.** The randomisation may ship without him (an unused
  randomised column harms nothing); the **exposure may not** — `docs/PROJECT_MAP.md:466-473` records
  leaderboard design as his SDT territory. A drafted email and WhatsApp message exist in the session
  transcript but **were never sent**. Unblocked only by him.
- **The Business Gamification corpus is empty.** Unblocked only by his decks arriving.
- **The R7 drop-dead date needs a real date**, which needs the term calendar. Only "at least 20
  sessions" is on record.
- **Consent copy is not yet updated for Factor B.** `/about#data` says nobody outside the research and
  the instructor sees a student's data; a peer-derived standing changes that. `students.consented_at`
  stores no text version, so a student who signs up under the old wording cannot be distinguished
  later. **This shares P3's deadline, not the leaderboard's.**
- **`T808C8` is still unclaimed** on course 8 and the site is publicly reachable. Only one account can
  ever hold it. Claim it.

## Next 3 actions

1. **Build P3** (see "In progress"). Extend both enrollment INSERTs — `app/api/auth/signup/route.ts`
   and `app/api/courses/join/route.ts` — to draw and write `comparison_arm`, thread it through
   `resolveActiveEnrollment`, fix the `/api/auth/me` ordering bug, widen `MeOk`. Then `reviewer` for
   the mandatory adversarial pass before commit — and note that committing then pushing SHIPS it.
2. **Update `/about#data` consent copy** for Factor B, before any real student signs up.
3. **Decide whether the pilot project should stay git-connected.** Every push now deploys, and P3
   touches the auth path. Either disconnect it and go back to a manual `vercel --prod` gate, or
   accept that push-is-deploy and treat the function-before-app ordering as a discipline.

## Do not redo

- **Do not propose a crossover.** Rejected by the user on student-experience grounds — generous→tight
  reads as punishment and risks abandonment, tight→generous inflates period-2 scores. The literature
  backs the rejection (behavioural carryover, Shi & Ye 2024, *Biometrics* 80(2)).
- **Do not propose section-level assignment**, in any form — "A treated, B not, then swap, then both"
  included. Two clusters, zero degrees of freedom. Difference-in-differences does not rescue it
  (Bertrand, Duflo & Mullainathan 2004: false positives in up to 45% of placebo tests with few
  groups).
- **Do not propose stepped wedge.** At one-section-per-condition scale it collapses into a weaker
  crossover.
- **Do not propose framing the study as artifact-evaluation-primary with the experiment secondary.**
  Rejected by the user; the experiment is the primary contribution.
- **Do not rank the leaderboard on points.** `lib/games/registry.ts:6-8` — every points value is a
  placeholder pending Prof. Singh's sign-off — and crossword's time bonus is confounded with Factor A
  (`DECISIONS.md`). Do not use `events.net_after`: it is derived from a client-supplied value and is
  informational only.
- **Do not merge `EXPERIMENTAL_ARMS` and `LIVE_EXPERIMENTAL_ARMS` back together.** They look
  redundant and are not: the first is what the database accepts (including legacy `time-generous`,
  which three live rows carry), the second is the two-way draw. Merged, the draw silently becomes
  three-way and every cell count is wrong with all tests still green.
- **Do not add a `default` to `course_enrollments.comparison_arm`.** It would enrol every pre-pilot
  row and every T-808 test pupil into the control group with no draw behind them.
- **Do not add `required` attributes to the signup form's date-of-birth or gender controls.** A bare
  `required` there made the whole form silently unsubmittable until 20 Aug. `tests/student-profile.test.ts`
  guards this.
- MRT / micro-randomised trials were researched and set aside: strongest statistically, but estimates
  only proximal effects and cannot run alongside the crossover-style manipulation. Notes exist in
  `docs/literature/2026-08-31_within-subject-and-staged-designs.md` if it is ever revisited.
