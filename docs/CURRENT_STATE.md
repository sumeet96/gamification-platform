# Current state — 1 September 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## Where we are

**Factor B is randomising in production.** Package P3 shipped and is deployed: every new signup and
every course-join now draws `comparison_arm` independently of `experimental_arm` and writes both in
one CTE. The 2×2 factorial is therefore live at the assignment layer; the exposure layer (P4–P8, the
actual leaderboard) is unbuilt and still gated on Prof. Singh. Two defect classes were found and
fixed alongside it — a multi-course ordering bug in `/api/auth/me`, and a much more serious one where
a DB error was collapsed into "student was never assigned an arm". The dashboard now shows only games
a student can open. 782 tests pass, `npx tsc --noEmit` clean, production healthy.

**The pilot's real blocker is unchanged and is not technical.** The Business Gamification course
**does not exist in the database at all** — there is exactly one course, `Digital Transformation`
(`DT-2026`, id 8), the retired corpus, holding all 81 content items. No pilot student can sign up
because there is nothing to sign up to.

## Working tree

Branch `main`, clean, in sync with `origin/main`. Last commit `9f36275`
`feat(dashboard): show only games a student can actually open`.

Nothing uncommitted. The `app/api/questions/route.ts` CRLF artifact that previous checkpoints
mentioned is gone.

**PUSHING `main` DEPLOYS PRODUCTION** (git-connected, verified again this session — the consent copy
went live on push with no `vercel --prod`). Nothing enforces the Neon-function-before-app ordering:
if a change touches `neon-functions/`, run `npx neonctl deploy` BEFORE `git push`. None of this
session's eight commits did.

### Live database inventory (verified 1 Sep)

- `course_enrollments`: **3 rows**, all course 8, all `experimental_arm = 'time-generous'` (legacy),
  all `comparison_arm` NULL. These three are why `EXPERIMENTAL_ARMS` and `LIVE_EXPERIMENTAL_ARMS`
  must never be merged.
- `course_roster`: 111 rows on course 8, 3 claimed, **108 unclaimed seats**.
- `db/039` and `db/040` both confirmed applied: `comparison_arm text`, nullable, **no default**,
  CHECK exactly `('comparison-shown','comparison-hidden')`; `experimental_arm` CHECK includes
  `'time-off'`.
- **`T808C8` (the reserved test pupil for course 8) is UNCLAIMED and ready to use.**

## In progress right now

**Nothing is interrupted.** The session completed its arc: build → review → fix → verify → push.

Verification standard reached, so a fresh session does not need to redo it: a real signup was run
against the new code on a local dev server pointed at the live pilot DB, and produced
`A=time-off  B=comparison-hidden` — both control-side values, stored as distinct strings rather than
collapsing to NULL, which is exactly the failure the work existed to prevent. `/api/auth/me` returned
`"arm":"time-off"` and did **not** leak `comparison_arm`; `/dashboard` rendered 200. The test account
was purged with `scripts/reset-test-pupil.mjs --course 8 --apply`.

The recipe, for reuse:

```bash
node --env-file=.env.local scripts/check-isolation.mjs          # confirm pilot line
npm run dev                                                     # note the port; 3000 may be taken
curl -s -X POST http://localhost:<port>/api/auth/signup -H "content-type: application/json" \
  -d '{"name":"Test","email":"t@example.com","password":"verify-local","joinCode":"DT-2026",
       "rollNumber":"T808C8","consent":true,"dob":"2000-01-15","gender":"prefer-not-to-say"}'
# then check course_enrollments, then:
node --env-file=.env.local scripts/reset-test-pupil.mjs --course 8 --apply
```

## Decisions made this session

- **`events.lever` is a three-value vocabulary, not two** — a real lever, `'none'` (genuinely
  unassigned), and `'unresolved'` (the lookup failed). Decided by the user. Failing the submission
  outright was offered and REJECTED, because it loses the student's answer *and* the event row, which
  is AGENTS.md's over-rejecting-validator rule and its recorded fifth instance. Full entry in
  `DECISIONS.md`, "`events.lever` is a three-value vocabulary".
- **The `/api/auth/me` ordering bug is fixed by deduplication, not by adding `ORDER BY`.** Adding
  `order by enrolled_at asc` to the route's own query still disagrees with `resolveActiveEnrollment`,
  which orders active/requested course FIRST then oldest — so a dual-enrolled student who switched
  courses would still get the wrong arm.
- **`comparison_arm` is deliberately kept off `/api/auth/me` and every client payload.** Factor A is
  on that route only because `app/game-setup/page.tsx` is a client component. The dashboard is a
  Server Component, so Factor B never needs to cross a client boundary — which removes the whole
  "control student curls the endpoint and learns they are a control" class. The asymmetry is the
  point; there is a comment saying so.
- **`fill-blanks` and `wordle` are hidden from the dashboard but KEPT in the registry.**
  `GuessCountPoints` exists solely for wordle's scoring shape, and `LeverSupport`'s doc comment cites
  wordle's `'none'` entry as the precedent crossword's `'time'` case generalises from. Deleting them
  would orphan a type and dangle an explanation. Filtered on `entry.enabled` ALONE, not `playable` —
  an enabled game with no route is a misconfiguration that must stay visible as a dead tile.
- **Pushed despite the consent copy being unapproved**, because production was describing a study
  that no longer exists, which is strictly worse than unapproved-but-accurate copy.
- **The crossword `503` gap (formerly action 3 here) is closed, `8e60821`, 1 Sep 2026.** Not by the
  anonymous-downgrade pattern this file previously pointed to — that would have corrupted the
  time-dose record and check-budget gate on read-back — but by a retry via
  `resolveActiveCourseIdUncached()` before the 503, working around `resolveCurrentStudentCourseId()`'s
  `cache()` memoization. Residual: the row is still dropped if the retry also fails. Detail:
  `DECISIONS.md` § "`events.lever` is a three-value vocabulary"; `HANDOFF.md` § 49.

## Open questions / blocked on

- **The consent copy is LIVE and Prof. Singh has not seen it.** It is the text students will consent
  under. `/about#data` now describes Factor A as timer-vs-no-timer and discloses Factor B as "may not
  run at all". Unblocked only by him.
- **The course-join route has never executed.** `app/api/courses/join/route.ts` is the second draw
  site. It was reviewed twice and is structurally identical to signup's insert, but it cannot be
  tested until a second course exists. **Test it the day the Business Gamification course is created,
  before any student joins.**
- **The Business Gamification course does not exist.** Blocked on Prof. Singh's decks arriving.
- **R7's drop-dead date needs the term calendar.** Only "at least 20 sessions" is on record.
- **Prof. Singh has approved none of the 2×2 design.** Randomisation may ship without him (it now
  has); the exposure may not.

## Next 3 actions

1. **Send Prof. Singh the consent copy and the 2×2 design.** This is now the critical path — the copy
   is already live and students will consent under it. `/about#data` is the text; the design is
   `DECISIONS.md` § "The experimental design is a 2×2 factorial".
2. **When his decks arrive: create the Business Gamification course and roster, then immediately test
   the join route** using the recipe above against the new course, and confirm `comparison_arm` is
   non-NULL on a joined enrollment. This is the last unexercised path in P3.

## Do not redo

- **Do not test signup against PRODUCTION and conclude the local code works.** This trap was hit this
  session: a signup on the live site claimed `T808C8` and returned `comparison_arm` NULL, which looked
  like a bug but was simply production running the last pushed commit. Test unpushed code against a
  LOCAL dev server pointed at the same DB.
- **Do not fail the submission when the arm cannot be resolved.** Considered and rejected — see the
  decision above. Keep the row, mark it `'unresolved'`.
- **Do not delete the `wordle` or `fill-blanks` registry entries.** Hidden is not the same as deleted;
  see the decision above.
- **Do not "fix" the `/api/auth/me` asymmetry by adding `comparison_arm` to it.** It is deliberate.
- **Do not filter the dashboard tile grid on `playable`.** Only on `enabled`. A test pins this.
- **Do not merge `EXPERIMENTAL_ARMS` and `LIVE_EXPERIMENTAL_ARMS`**, and do not add a `default` to
  `course_enrollments.comparison_arm`. Both destroy a cell of the factorial silently.
- **Do not trust a green test run on this code as evidence the SQL executes.** Most of the new tests
  are source-text regex assertions and were called out as such by two reviews. The end-to-end run
  described above is the actual evidence.
- Everything in the previous checkpoint's "Do not redo" still stands: no crossover, no section-level
  assignment, no stepped wedge, no artifact-evaluation-primary framing, no leaderboard ranked on
  points, no `events.net_after` as a real measure.
