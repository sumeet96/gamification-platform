# Current state — 21 August 2026 (end of session)

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## READ FIRST — a file was moved out of the repo and must come back

`docs/meeting/Aug 11 at 4-03 PM.m4a` was moved to
`C:\Users\96sum\Downloads\XLRI Research\_recordings_holding\Aug 11 at 4-03 PM.m4a`
so `codex-review --uncommitted`, which scopes to the whole working tree, could not sweep it to an
external endpoint. **It is course material and it is not in git. Move it back when you next need it.**
One directory up from the repo root.

Two OTHER recordings — `docs/meeting/Aug 4 at 3-31 PM.m4a` and `docs/meeting/Jul 27 at 3-39 PM.m4a`
— are **tracked in git history** (~12 MB), left alone deliberately: moving a tracked file registers as
a deletion in the very diff a reviewer reads. Whether course recordings belong in the history is a
real question, unaddressed.

## Where we are

**The event log can now name the course each row belongs to, and it is live.** `db/031`, `db/032`
and `db/033` are all APPLIED and verified against live Neon; the app is deployed to Vercel production;
and the whole path was verified by real play, not by tests alone — 48 events from one session, every
one carrying `student_id` and `course_id = 8`, exactly 4 `group_solved` rows per completed Connections
board and no duplicates.

**Four dashboard/scoring defects were found and fixed after that**, three of them one root cause: a
metric filtered to `event_type = 'question_answered'`, which Connections and Crossword never emit.
Tiles read "Not played yet", the headline Accuracy ignored board games, and "Last played" was stuck on
16 Aug. All three now share ONE definition in `lib/games/play-summary.ts`. The fourth was a genuine
double-score path in the answer routes.

**Nothing is mid-edit. Working tree clean, everything committed, pushed and deployed.**

**Slice 4b — the course selector — was deliberately NOT built.** `resolveCurrentStudentCourseId` in
`lib/auth/current-student.ts` still pins a student to their earliest enrollment via
`order by enrolled_at asc limit 1`. Scoped out on purpose, not forgotten.

## Working tree

- Branch **`business-gamification`**, clean, in sync with `origin/business-gamification`.
- `main` is still at `52bce7b` and carries none of this. Whether the pivot branch ever merges to
  `main` is an open call nobody has made.
- **641 tests pass. `npx tsc --noEmit` exits 0.** `npm run build` is NOT a type gate — the Vercel
  build log says `Skipping validation of types` in as many words.
- `spike-data/` is gitignored; every browser harness dies with a fresh clone.

Commits this session, oldest first:

| Hash | What |
|---|---|
| `4271ea9` | `events.course_id` on all 15 insert sites, + `db/031`/`db/032`/`db/033` drafts |
| `e5d3206` | checkpoint docs (superseded by this file) |
| `c5c5e5a` | tiles no longer read "Not played yet"; per-game % correct |
| `e02c152` | headline Accuracy pooled across board games |
| `b944524` | "Last played" counts board games |
| `bc05688` | double-score fix + `db/034` draft |
| `559bd91` | `db/schema.sql` made to state actual live DB state |

## Migration state — verified live, not read off a file

| Migration | State |
|---|---|
| `db/031` (`events.course_id` + index) | **APPLIED** |
| `db/032` (`events_course_attribution` CHECK) | **APPLIED and `convalidated = true`** |
| `db/033` (`events_group_solved_uidx`) | **APPLIED** |
| `db/034` (`events_answer_commit_session_uidx`) | **DRAFT, NOT APPLIED** — index confirmed absent |

`db/034`'s app-side gate is now cleared (`bc05688` deployed the `23505`-as-conflict handling), so it
CAN be applied. It only closes a narrow concurrent race — two simultaneous answers where one resolves
a course and one does not. The sequential case is already closed in application code. Applying it is
optional; **applying it BEFORE `bc05688` was deployed would have turned that race into a 500 with a
lost event**, which is why its header once said "can be applied independently, at any time" and no
longer does.

## In progress right now

**Nothing.** The session ended clean. Production is live at
`https://gamification-platform-six.vercel.app` (`/login` 200, `/` 307 into the deny-by-default gate).

Deploying is `npx vercel --prod --yes` from the repo root — the directory is linked to Vercel project
`gamification-platform`. **The CLI needs an interactive login the agent cannot do**; a human runs
`! npx vercel login` first. A CLI deploy ships the LOCAL tree, so push before deploying or production
runs code that exists nowhere else.

## Decisions made this session

- **Preserve anonymously, don't drop.** When a course cannot be resolved, `student_id` and `course_id`
  are nulled TOGETHER and the row is kept. Never one without the other — that is the shape `db/032`
  forbids. A countable row beats a gap in the deliverable.
- **Exception: fail loud where the client can retry, preserve where it cannot.** Crossword's
  `board_complete` is read back filtered on `student_id` by `lib/games/crossword-lever.ts:97-101` for
  the timing dose, so an anonymised row is invisible to that student's own history. The interactive
  `'solved'` path retries, so it 503s; the abandon path is `keepalive` fire-and-forget at
  `app/games/crossword/page.tsx:478` and never reads the response, so it retries server-side and falls
  back to the anonymous write rather than losing the row.
- **Concurrency by unique index, never by a lock.** See "Do not redo".
- **One definition of correctness.** `correctRatioForGame` in `lib/games/play-summary.ts` returns
  `{numerator, denominator}`; tiles round it, the headline pools it. The headline cannot drift from
  the tiles because both read the same function. "% correct" means *proportion of available items
  answered correctly*, which differs in expression per game: `is_correct` over `question_answered`
  for quiz/word/match; `groups_solved / (4 * boards)` for connections;
  `entries_correct / (correct + wrong + not_attempted)` for crossword. Crossword counts UNATTEMPTED
  cells against you — a deliberate choice the user was offered and did not overturn.
- **`round_stop` is not play.** It fires one second AFTER `board_complete`; counting it would report
  when a student declined another round, not when they last played.
- **`scripts/reset-course-data.mjs` anonymises in lockstep** before deleting courses, because
  `db/031`'s FK is `NO ACTION`. Rejected: deleting the events, `ON DELETE SET NULL` (produces the shape
  `db/032` forbids, so `db/032` would have to be weakened), and "reset now, fix later".
- **`23505` is classified as `'conflict'`, not `'error'`,** in `insertAnswerAtomic`. Unlike `23503` —
  ambiguous since `events` gained a second FK — a `23505` on that one fixed statement has exactly one
  meaning.
- **`terminal_reason` was judged trustworthy for ONE narrow purpose** (retry-vs-503 on crossword
  abandon). The argument, which a future session should re-examine rather than inherit: `AGENTS.md`'s
  "never trust client terminal state" is a *scoring-integrity* rule, and a false `'abandoned'` can only
  downgrade a row's own attribution, never inflate a score. This is a live-fire reading of a rule.

## Open questions / blocked on

- **`session_id` is client-generated and the entire per-round answer dedupe rests on it.**
  `lib/game/game-context.tsx:123` makes it with `crypto.randomUUID()` in `sessionStorage` and sends it
  as an unvalidated string — no signature, no cookie tie, no format check. **A client that rotates its
  `session_id` per request can re-answer and re-score the same item without limit.** Confirmed
  pre-existing and NOT widened by this session's work, but it is a larger scoring hole than the
  double-score bug that was closed, and it undermines the dataset that is the deliverable. **This is
  the top item.** Fixing it means server-issued or signed session ids, touching every answer path, and
  it needs its own review plus a browser run — which is why it was not attempted as a wrap-up.
- **Slice 4b, the course selector.** Still unbuilt, still carries its deadline: it must land before any
  student is on two rosters, not before the course starts. Start from `resolveCurrentStudentCourseId`
  and the five serving routes.
- **`lib/game/round-lever.ts:94-103` leaks dose.** An anonymised `question_answered` drops out of the
  streak fold, so the rest of that round gets a *more generous* window than earned. Fails open, wrong
  direction for a `time-tight` student, bounded to one round.
- **Crossword's `'no-enrollment'` path still anonymises**, re-introducing the orphaning by another
  reason code. Near-unreachable because `db/025` creates the enrollment in the same statement as the
  student.
- **The migrations' internals were never independently reviewed.** GPT-5.6 Sol explicitly did NOT
  address idempotency, whether `db/031`'s backfill can mis-attribute, `NOT VALID → VALIDATE` locking,
  or second-FK cost. It reproduced the files' own claims without testing them. They are applied and
  working, but that review gap is real.
- Carried forward: the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent, four questions); a
  two-course student draws two independent arms; ToS/Privacy links are `href="#"`; no change-password
  route; pilot DB is us-east-2.

## Next 3 actions

1. **Close the rotating-`session_id` hole** — the top item above. Make `session_id` server-issued or
   signed so the per-round dedupe rests on something the client cannot forge. Review pass + browser
   run before believing it.
2. **Design and build slice 4b, the course selector** — per-request course identity validated
   server-side against the student's enrollments, never trusted raw.
3. **Decide whether to apply `db/034`** (optional, gate cleared) and whether
   `business-gamification` merges to `main`.

## Do not redo

**From this session:**

- **Do not use `pg_advisory_xact_lock` inside a CTE to serialise anything.** Postgres prunes an
  unreferenced non-data-modifying CTE at plan time, so it never executes. Proven live: `pg_sleep(5)`
  inside such a CTE returned in **378 ms** vs 5741 ms bare, and `EXPLAIN VERBOSE` showed no lock node.
  A same-statement advisory lock is the wrong instrument regardless — under READ COMMITTED the
  statement snapshot predates execution, so a waiter never sees the winner's just-committed row.
  **608 tests and a clean `tsc` passed over this while it was dead code.** Use a partial unique index
  plus `ON CONFLICT DO NOTHING`.
- **Do not "fail closed" by dropping an event row when attribution fails.** Tried; it inverted the
  FK-retry design that exists to preserve the row, and 503'd a student's already-graded answer on a
  transient blip.
- **Do not add a recovery path without making the write idempotent first.** A retry-recovery block for
  `group_solved` became a SECOND concurrent writer, turning a silent-omission bug into a double-count
  bug: two rows gives `groupsSolved = 5`, inflating accrual, losing `perfect`, and making
  `deriveTerminalReason` return `'abandoned'` on a fully solved board.
- **Do not name call sites in a spec and expect the list to be complete.** Wrong three more times this
  session: 2 FK sites named when there were 6; 3 named as a "floor" that missed
  `app/api/events/route.ts`; and 13 insert sites reported when a sweep found 15. Every one was caught
  only because the builder was told to sweep. **This applies to specs the orchestrator writes too.**
- **Do not re-call `resolveCurrentStudentCourseId` as a retry** — it is wrapped in React's `cache()`
  and replays the cached failure. Query `course_enrollments` independently.
- **Do not trust `db/schema.sql`'s status comments as evidence.** Six were wrong until `559bd91`.
  Probe `pg_indexes` / `pg_constraint` / `information_schema` instead.
- **Do not expect `sol-consult` to exist as an agent.** `CLAUDE.md` documents it; it is not registered.
  Use the `codex-review` agent with an explicit instruction to escalate to `gpt-5.6-sol`; the model id
  is confirmable in the run's output header.
- **Do not treat a clean codex/terra pass as evidence.** Terra returned "no discrete correctness
  issues" in one sentence on a diff where Sol then found three real defects, including one nothing else
  caught. Unsteered silence means unreviewed.
- **Do not move the two tracked `.m4a` files** to make a reviewer safe — that registers as a deletion
  in the diff under review. Only the untracked one needed moving.
- **Do not trust a subagent's "another process is concurrently editing these files".** One reported it;
  it was reading a previous agent's completed work. Agents ran strictly in sequence all session.
- **A subagent died mid-task on a session limit and wrote NOTHING** — verified by grepping for the
  edits it claimed to plan, rather than assuming. Always check what a dead agent actually wrote.

**Carried forward (still true):**

- Do not key anything on `sources.subject` — a lossy derivative of the join code. Use `course_id`.
- Do not deploy Vercel before `npx neonctl deploy` when the Neon function changed.
- Do not add `course_id` back to `formConnectionsBoard`'s `ON CONFLICT … SET`.
- Do not create a second instructor account. Do not "fix" the missing `Rebuild games` button.
- Do not chase a Neon `fetch failed` on a page that rendered before — retry first. It happened twice
  this session and both were transient.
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
- Do not re-apply `db/026`–`db/033`; all applied and idempotent.
- Do not re-verify the arm randomiser — 0.4984 over 20 000 draws, two arms.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.

## Test data in the pilot DB

3 dummy students, none real; `s_nRRI3O8-QB-xzxMc` (roll `G25001`) is the most active with 137+ events
and is the account used for this session's browser verification. **No real student has signed up; the
point of no return has NOT passed.** Zero `(session_id, round, content_item_id)` groups have more than
one `question_answered` row — the double-score defect never fired, so the dataset is clean.

## Deployment

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

`--env .env.local` is required; it **rewrites 7 variables** — back it up and confirm `DATABASE_URL` is
still the **pooled** host afterwards. **Claude Code cannot run this** — the permission classifier
blocks it; a human runs it prefixed with `!`. **Not needed for any current work** — nothing under
`neon-functions/` writes to `events`.
