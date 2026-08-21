# Current state — 21 August 2026

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## READ FIRST — a file was moved out of the repo and must come back

`docs/meeting/Aug 11 at 4-03 PM.m4a` was moved to
`C:\Users\96sum\Downloads\XLRI Research\_recordings_holding\Aug 11 at 4-03 PM.m4a`
so that `codex-review --uncommitted`, which scopes to the whole working tree, could not sweep it to
an external endpoint. **It is course material and it is not in git. Move it back when you next need
it.** It is not lost — it is one directory up from the repo root.

Two OTHER recordings — `docs/meeting/Aug 4 at 3-31 PM.m4a` and `docs/meeting/Jul 27 at 3-39 PM.m4a`
— are **tracked in git history** (~12 MB). They were left alone deliberately: moving a tracked file
registers as a deletion in the very diff a reviewer reads. Whether course recordings belong in the
repo's history is a real question, unaddressed, and separate from the untracked-file rule.

## Where we are

**Slice 4a is committed: every event can now name its course.** All 15 `insert into events` sites
write a `course_id` resolved server-side from the session cookie, never from the request body — the
same rule `student_id` already followed. Commit `4271ea9`, 23 files, +1825/−117. `npx tsc --noEmit`
clean, **614 tests pass**.

**Nothing is applied and nothing is deployed.** Three migration DRAFTS are committed but not run:
`db/031` (adds `events.course_id`), `db/032` (adds the CHECK), `db/033` (adds the `group_solved`
partial unique index). The pilot DB still has no `course_id` column — verified live this session —
while every committed route now writes one. **The app must not reach Vercel before step 1 below.**

**Slice 4b, the course selector, was deliberately NOT built.** `resolveCurrentStudentCourseId` in
`lib/auth/current-student.ts` still pins a student to their earliest enrollment via
`order by enrolled_at asc limit 1`. A two-roster student still cannot reach their second course.
That was scoped out on purpose, not forgotten.

## Working tree

- Branch **`business-gamification`**. Working tree **clean**.
- `4271ea9 feat: attribute every event to a course (events.course_id), slice 4a` — **NOT PUSHED.**
  The remote is still at `6198d72`.
- 614 tests pass; `npx tsc --noEmit` exits 0. `npm run build` is NOT a type gate.
- `spike-data/` is gitignored — every browser harness dies with a fresh clone.

## In progress right now

**Nothing is mid-edit.** The session ended at a clean commit, waiting on a human to run the
migrations. The exact sequence, which the user had already agreed to run:

```
1. apply db/031 AND db/033   (order between these two does not matter)
2. deploy the app to Vercel
3. apply db/032
```

**Why the order is load-bearing, in both directions:**

- `db/032`'s CHECK is `student_id is null or course_id is not null`. The app in production *today*
  does not write `course_id`, so applying `db/032` before the deploy makes every student-attributed
  insert violate it — event logging breaks in production.
- Deploying before `db/031` is worse than the 20 Aug checkpoint assumed. Every insert fails
  `42703 undefined_column`; because the scored paths now hard-fail rather than swallow, **Connections
  becomes unplayable rather than merely lossy.** Before this session it would have silently returned
  inflated scores instead — see "Decisions".
- `db/033` must land before the deploy too, because the committed code uses
  `on conflict (question_id, group_ordinal) where event_type = 'group_solved' do nothing`, and that
  statement fails outright if the index does not exist. Its file number is higher than `db/032` but
  it runs **earlier** — file-number order is not run order here.

No `npx neonctl deploy` is required — nothing under `neon-functions/` writes to `events`, swept and
confirmed.

## Decisions made this session

- **When a course cannot be resolved, the event row is preserved anonymously — `student_id` and
  `course_id` nulled TOGETHER — rather than dropped.** Never one without the other: that is exactly
  the shape `db/032` forbids. Chosen over rejecting the request because a countable row beats a gap
  in the deliverable.
- **Exception, and it is the interesting half: fail loud where the client can retry, preserve where
  it cannot.** Crossword's `board_complete` is read back filtered on `student_id` by
  `lib/games/crossword-lever.ts:97-101` to compute the timing dose, so an anonymised row is
  permanently invisible to that student's own dose history. The interactive `'solved'` path retries,
  so it now 503s. The abandon path is `keepalive` fire-and-forget at
  `app/games/crossword/page.tsx:478` and never reads the response, so a 503 there loses the row
  outright — it retries resolution server-side and falls back to the anonymous write.
- **`scripts/reset-course-data.mjs` anonymises in lockstep before deleting courses.** `db/031`'s FK
  is `NO ACTION`, so `delete from courses` would have been refused once events carried a `course_id`
  — the tool would have broken and rolled back the whole reset. Three alternatives were rejected:
  deleting the affected events (departs from the never-delete-events habit), `ON DELETE SET NULL`
  (produces the exact row shape `db/032` forbids, so `db/032` would have to be weakened — it defeats
  the slice), and "reset now, fix later" (works once, leaves the tool broken for the next reset).
  The script's header used to claim it leaves events untouched; that became false, so it was
  rewritten rather than left lying.
- **Concurrency is enforced by a unique index, not by a lock.** See "Do not redo".
- **`23503` is no longer unambiguously a `students` FK violation** now that `events` has a second FK.
  All six sites now disambiguate on constraint name via the new `lib/db/fk-violation.ts`
  (`isEventsStudentFkViolation`, matching `events_student_id_fkey`).
- **`terminal_reason` was judged trustworthy for ONE narrow purpose** — choosing retry-vs-503 on the
  crossword abandon path. The reasoning, which a fresh session should re-examine rather than inherit
  blindly: `AGENTS.md`'s "never trust client-supplied terminal state" is a *scoring-integrity* rule,
  and a false `'abandoned'` claim can only downgrade a row's own attribution to null, never inflate a
  score or fabricate correctness. `terminal_reason` is already accepted unconditionally and stored
  as-is elsewhere in that same route. This is a live-fire reading of a rule, not a mechanical one.

## Open questions / blocked on

- **Slice 4b, the course selector, is still unbuilt** and still carries the deadline the last
  checkpoint gave it: it must land before any student is on two rosters, not before the course
  starts. Start from `resolveCurrentStudentCourseId` in `lib/auth/current-student.ts` and the five
  serving routes. Nobody unblocks it; it is a design task.
- **`app/api/word/question/route.ts:205-215` can double-score.** This is the hard exclusion of items
  already answered in this `(session_id, round)`. An anonymised row drops out of it, the item is
  re-served in the same round, and `events_answer_commit_uidx` does not catch it either because a
  null `student_id` is a different key under `NULLS NOT DISTINCT` — so the second answer commits and
  **scores again**. Needs a prior transient failure to trigger. Judged non-blocking by review; it is
  the highest-value item left in this area.
- **`lib/game/round-lever.ts:94-103` leaks dose.** One anonymised `question_answered` drops out of
  the streak fold, so the rest of that round gets a *more generous* time window than earned. Fails
  open, which is the wrong direction for a `time-tight` student. Bounded to one round.
- **Crossword's `'no-enrollment'` path still anonymises**, re-introducing the same orphaning by a
  different reason code. Near-unreachable in the pilot because `db/025` creates the enrollment in the
  same statement as the student. A real inconsistency, not worth blocking on.
- **The migrations' internals were never independently reviewed.** GPT-5.6 Sol explicitly did NOT
  address: idempotency and re-run hazards, whether `db/031`'s backfill can mis-attribute an event,
  whether the one-course guard closes the right window, `NOT VALID → VALIDATE` locking under
  concurrent writes, whether the CHECK permits exactly the shapes the app produces, or second-FK cost
  on an append-heavy log. It reproduced the files' own self-documented claims without testing them.
  **Treat those as unreviewed, not cleared.**
- Carried forward, unchanged: the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent, now carrying four
  questions); a two-course student draws two independent arms; ToS/Privacy links are `href="#"`;
  no change-password route; pilot DB is us-east-2.

## Next 3 actions

1. **Apply `db/031` and `db/033`, deploy to Vercel, then apply `db/032`** — in that order, for the
   reasons under "In progress". Run each migration's read-only preflight section first. `db/033`'s
   preflight includes a duplicate check that must return zero rows or the unique index will not
   create; it returned zero live this session.
2. **Exercise it in a browser before believing it.** `spike-data/yield-check-all-routes.mjs` after
   the deploy, then play a Connections board to completion and a crossword board — the two games
   whose write paths changed most. Static checks are not sufficient here and this session proved it:
   608 tests passed over provably dead code. Warm the route with a curl first; Playwright times out
   on a cold Turbopack recompile.
3. **Design and build slice 4b, the course selector** — per-request course identity validated
   server-side against the student's enrollments, never trusted raw.

## Do not redo

**From this session:**

- **Do not use `pg_advisory_xact_lock` inside a CTE to serialise anything.** Postgres prunes an
  unreferenced non-data-modifying CTE at plan time, so it never executes. Proven on the pilot DB:
  `pg_sleep(5)` inside such a CTE returned in **378 ms** versus 5741 ms bare, and `EXPLAIN VERBOSE`
  showed no lock node in the plan. A same-statement advisory lock is the wrong instrument anyway —
  under READ COMMITTED the statement snapshot predates execution, so a waiter can never see the
  winner's just-committed row. The right instrument is a partial unique index plus
  `ON CONFLICT DO NOTHING`, which is what `db/033` is. **608 tests and a clean `tsc` passed over this
  while it was dead code.**
- **Do not "fail closed" by dropping an event row when attribution fails.** It was tried and it
  inverted the deliberate FK-retry design that exists to preserve the row. It also 503'd a student's
  already-graded answer on a transient Neon blip. Preserve anonymously instead — with the
  client-can-retry exception above.
- **Do not add a recovery path without making the write idempotent first.** Adding a retry-recovery
  block for `group_solved` created a *second* concurrent writer, turning a silent-omission bug into a
  double-count bug: two `group_solved` rows gives `groupsSolved = 5`, which inflates accrual, loses
  `perfect`, and makes `deriveTerminalReason` fall through to return `'abandoned'` on a fully solved
  board.
- **Do not name call sites in a spec and expect the list to be complete.** Twice more this session: a
  spec naming 2 FK sites when there were 6, and one naming 3 as a "floor" that missed
  `app/api/events/route.ts`. Both were caught only because the builder was told to run its own
  exhaustive sweep. That instruction is mandatory for this codebase, and it applies to specs written
  by the orchestrator too, not just inherited ones.
- **Do not re-call `resolveCurrentStudentCourseId` as a retry.** It is wrapped in React's `cache()`,
  so a second call inside the same request replays the cached failure. Query `course_enrollments`
  independently if you need a genuine retry.
- **Do not expect `sol-consult` to exist as an agent.** `CLAUDE.md` documents it but it is not
  registered in the agent list. The working path is the `codex-review` agent with an explicit
  instruction to escalate to `gpt-5.6-sol`; the model id is confirmable in the run's output header.
- **Do not treat a clean codex/terra pass as evidence.** Terra reviewed this diff and returned "no
  discrete correctness issues" in a single sentence. Sol, on the same diff, returned three findings,
  one of which — the reset-tool breakage — nothing else had caught. Unsteered silence means
  unreviewed, not cleared.
- **Do not move the two tracked `.m4a` files to make a reviewer safe.** Moving a tracked file shows up
  as a deletion in the diff being reviewed. Only the untracked one needed moving.
- **Do not trust a subagent's "another process is concurrently editing these files".** One reported
  this; it was reading the *previous* agent's completed work, already in the tree. Agents ran
  strictly in sequence throughout.

**Carried forward (still true):**

- Do not key anything on `sources.subject` — a lossy derivative of the join code. Use `course_id`.
- Do not deploy Vercel before `npx neonctl deploy` when the Neon function changed.
- Do not add `course_id` back to `formConnectionsBoard`'s `ON CONFLICT … SET`.
- Do not create a second instructor account. Do not "fix" the missing `Rebuild games` button.
- Do not chase a Neon `fetch failed` on a page that rendered before — retry first.
- Do not restore a bare `required` on signup's phone/dob/gender/education.
- Do not trust a headless harness's "the button does nothing".
- Do not run `codex-review` with course recordings untracked in the working tree.
- Do not re-run a whole-codebase simplification sweep — `lib/` is 51% comments.
- Do not send four review agents at the whole codebase in parallel — all four died on a session limit.
- Do not run `backfill-provenance.mjs --commit` without `--from-artifact`.
- Do not expect a rebuild to recompose existing boards — rebuilds are INCREMENTAL since `c28d4e1`.
- `crossword/submit` does NOT filter on `retired_at`, deliberately.
- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`–`db/030`; all applied and idempotent.
- Do not re-verify the arm randomiser — 0.4984 over 20 000 draws, two arms.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.

## Deployment

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

`--env .env.local` is required; it **rewrites 7 variables** in `.env.local` — back it up and confirm
`DATABASE_URL` is still the **pooled** host (`…-pooler.c-4.us-east-2.aws.neon.tech`) afterwards.
**Claude Code cannot run this** — the permission classifier blocks it. A human runs it, prefixed with
`!`. Not needed for the current package.
