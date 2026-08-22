# Current state — 22 August 2026

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## READ FIRST

**1. A file was moved out of the repo and must come back.**
`docs/meeting/Aug 11 at 4-03 PM.m4a` is at
`C:\Users\96sum\Downloads\XLRI Research\_recordings_holding\Aug 11 at 4-03 PM.m4a`, moved so
`codex-review --uncommitted` (which scopes to the whole tree) could not sweep it to an external
endpoint. **It is course material and it is not in git.** One directory up from the repo root.

**2. A dev server may still be running on `:3000`** from this session (`npm run dev`, backgrounded).
Kill it if you are not using it.

**3. The round-token attempt FAILED review twice and MUST NOT be shipped.** It is parked on branch
`wip/round-token-rejected` (`1721ccb`, pushed), NOT in the working tree and NOT on
`business-gamification`. It does not close the hole it was written to close and makes it marginally
easier to exploit — its commit message spells out the exploit and what is worth salvaging. See
"In progress right now".

## Where we are

**Everything through commit `ab5b16c` is committed, pushed and deployed to production**, and verified
by real play: `events.course_id` attribution (`db/031`/`db/032`/`db/033` all applied), the three
dashboard read-path fixes, and the anonymised-row double-score fix. Production is
`https://gamification-platform-six.vercel.app`.

**The uncommitted work is an attempt to close the rotating-`session_id` scoring hole, and it does not
work.** Two full build → adversarial-review cycles both came back "needs rework", the second one
worse than the first. `tsc` is clean and 680 tests pass over code that is still exploitable. Do not
mistake the green checks for a working fix.

**`db/034` is a committed DRAFT that is NOT applied.** Its app-side gate is cleared, so it *can* be
applied; it only closes a narrow concurrent race and is optional.

## Working tree

- Branch **`business-gamification`**, synced with origin at `ab5b16c`.
- `main` is still at `52bce7b` and carries none of this session's or the last session's work. Whether
  the pivot branch merges to `main` is an open call nobody has made.
- **Working tree is CLEAN.** The failed round-token attempt was moved off this branch onto
  `wip/round-token-rejected` (`1721ccb`, pushed to origin) — 11 files, including
  `lib/auth/round-token.ts`, `app/api/round/advance/route.ts`, both round-token test files, and edits
  to the two answer routes, the two serve routes, `app/quiz/page.tsx`, `app/games/word/page.tsx` and
  `lib/game/game-context.tsx`. It is `tsc`-clean with 680 green tests **and fully exploitable**;
  neither fact proves anything. Read its commit message before reusing any of it.
- On `business-gamification`, `npx tsc --noEmit` exits 0 and `npm test` passes **641**.
- `spike-data/` is gitignored — every harness dies with a fresh clone.

## In progress right now

**Closing the rotating-`session_id` hole. Two designs attempted, both rejected by review.**

### The hole

The per-round answer dedupe keys on `(session_id, round, content_item_id)`. Both components were
client-supplied: `session_id` minted in the browser (`lib/game/game-context.tsx`, `crypto.randomUUID()`
in `sessionStorage`) and `round` computed in the browser (`app/quiz/page.tsx`,
`session.roundsPlayed + 1`). Rotate either and the same item is re-servable and re-scorable without
limit. **Quiz and choose-word only** — crossword, connections and match dedupe on a signed board-token
nonce and are not affected.

### Attempt 1 — signed round token (REJECTED)

`lib/auth/round-token.ts` minting `{ sittingId, round, studentId, gameType, iat }` via the existing
`signPayload`/`verifySignedPayload` from `lib/auth/session.ts`. Review found quiz's
`GET /api/questions` advanced the round on **every** GET with no gate, so the farm still worked at a
cost of one extra GET. Also: a missing/expired token re-minted round 1 of the *existing* sitting, and
the resulting duplicate-409 was a dead end in the quiz UI with no forward move.

### Attempt 2 — server owns `(sittingId, round)` (REJECTED, worse)

Added a fullness gate to quiz, made the no-token path mint a fresh server-side sitting, separated
per-game token slots, added `POST /api/round/advance`. Review verdict, confirmed independently by a
browser run:

- **The fresh-sitting fallback IS the exploit.** The fullness gate only runs inside `if (presented)`.
  Present **no** token and `decideQuizRoundToken` short-circuits to
  `{ sittingId: crypto.randomUUID(), round: 1 }`. Loop `GET /api/questions` (no token) →
  `POST /api/answer` with the same item: every iteration has an unseen `session_id`, so both the
  `where not exists` guard and `events_answer_commit_uidx` pass. **Easier than before** — omit a field
  rather than rotate one.
- **`POST /api/round/advance` is an unguarded loopable bypass** — authenticated and nothing else, no
  fullness check, no rate limit, no DB read.
- **Lifecycle events and answers now carry different `session_id` permanently.** `/api/events` writes
  the client's id; `question_answered` writes the server `sittingId` the client never learns. They
  never match, so there is no join key between the persistence events and the answers they describe —
  and persistence is the study's primary outcome.
- A word `mode` switch (normal→rapid) forces a re-scorable advance; `count(distinct session_id)` in
  `app/api/stats/route.ts:121` inflates; and sitting rotation pins `time_limit` at the most generous
  base (so "MED 6 resolved" was wrong).

**Browser evidence:** `spike-data/quiz-round-token-walkthrough.mjs` observed two serves inside ONE
round returning two different `sittingId`s, both round 1, with the client holding no token. That is
the defect, not a harness artefact — the second review reached the same conclusion independently.

### The design conclusion (this is the thing worth keeping)

**A server-minted sitting id is worthless if the server mints an unlimited number on demand.**
Freshness has to be bounded by something the student cannot rotate or withhold. The next design should
derive the key from `student_id` (which comes from the session cookie and cannot be forged) plus a
round the server computes from that student's own `events` history — not from any token the client
presents or omits. Do not attempt a third variation of "trust a token the client may simply not send".

### Next concrete step

Re-design per the conclusion above, then rebuild. Before committing anything: adversarial review, then
run the harness (below). Two builds have passed `tsc` + full tests while fully exploitable.

## Decisions made this session

- **`session_id` and `round` must both be server-controlled, or neither is fixed** — the dedupe key is
  only as strong as its weakest component. Fixing `session_id` alone was explicitly considered and
  rejected once `round` was found to be client-derived too.
- **HMAC-signing the client's own id was rejected** at design time: if the server signs any value the
  client presents, the client just requests a signature per new id and the hole stays open.
- **An HttpOnly cookie holding a server-minted session id was rejected** — viable for `session_id`
  (nothing client-side reads it) but does nothing for `round`, so a second mechanism would be needed
  anyway, and it introduces a session concept competing with the existing auth cookie.
- **Migrations must state what is true.** `db/schema.sql` misstated live state in six places and was
  corrected in `559bd91` against read-only catalogue probes, never against its own comments.
- **`23505` is `'conflict'`, not `'error'`,** in `insertAnswerAtomic` — unlike `23503` (ambiguous since
  `events` gained a second FK), it has exactly one meaning on that one fixed statement.

## Open questions / blocked on

- **The rotating-`session_id`/`round` hole is OPEN.** Quiz and choose-word only. Nobody unblocks it;
  it is a design task, and the design conclusion above is the starting point.
- **`POST /api/round/advance` should probably not exist.** If the next design keeps it, it must gate on
  the same condition as the serve path. Deleting it is the simpler answer.
- **Slice 4b, the course selector**, still unbuilt. `resolveCurrentStudentCourseId` in
  `lib/auth/current-student.ts` still pins a student to `order by enrolled_at asc limit 1`. Deadline is
  the first student on two rosters, not the course start.
- **`lib/game/round-lever.ts:94-103` leaks dose** — an anonymised `question_answered` drops from the
  streak fold, granting a more generous window than earned. Fails open; wrong direction for a
  `time-tight` student.
- **The migrations' internals were never independently reviewed.** GPT-5.6 Sol explicitly did not
  address idempotency, backfill mis-attribution, `NOT VALID → VALIDATE` locking, or second-FK cost.
  They are applied and working, but that review gap is real.
- Carried forward: the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent, four questions); a
  two-course student draws two independent arms; ToS/Privacy links are `href="#"`; no change-password
  route; pilot DB is us-east-2.

## Next 3 actions

1. **Re-design the dedupe key around `student_id` + a server-derived round**, then rebuild. Start from
   `lib/auth/round-token.ts` and `app/api/questions/route.ts` / `app/api/word/question/route.ts`.
   Either fix `app/api/round/advance/route.ts` to gate like the serve path, or delete it. Restore a
   single `session_id` shared by `/api/events` lifecycle rows and `question_answered`.
   **Decide first whether to start clean or cherry-pick from `wip/round-token-rejected`** — that
   branch is two rejected iterations deep, so take the signing/binding helpers and the quiz
   duplicate-409 handling if useful, and leave the rest.
2. **Verify in a browser before believing anything.**
   `npm run dev`, warm with `curl -s -o /dev/null http://localhost:3000/quiz`, then
   `STUDENT_EMAIL=walkthrough.g25002@example.com STUDENT_PASSWORD='WalkthroughTest!2026' node spike-data/quiz-round-token-walkthrough.mjs`
   The harness path is dashboard tile → `/game-setup?mode=normal` → "Start Round" → `/quiz`. It decodes
   the server-minted token payloads and fires a forged-body probe. Its option-click selector was fixed
   but **has not been re-run since**; expect one more iteration on it.
3. **Then** commit, deploy (`npx vercel --prod --yes`; needs `! npx vercel login` first, interactive),
   and re-verify in production.

## Do not redo

**From this session:**

- **Do not mint a fresh sitting/session id when no token is presented.** That is not a fallback, it is
  the exploit — it hands out an unlimited supply of fresh dedupe keys to anyone who omits a field.
- **Do not put a security gate inside `if (presented)`.** Both rejected designs gated only the path an
  honest client takes.
- **Do not add a client-callable endpoint that advances a round** without gating it exactly as the
  serve path is gated. `POST /api/round/advance` re-exposed as an endpoint the very condition the
  fullness gate had just closed.
- **Do not let lifecycle events and `question_answered` carry different `session_id`s.** It destroys
  the join between the persistence measure and the answers it describes.
- **Do not trust `tsc` + a green test suite on this class of change.** Both rejected builds were clean
  and fully exploitable. Seven packages have now passed every static check while broken.
- **Do not write a harness whose checks pass on empty data.** The first run of
  `quiz-round-token-walkthrough.mjs` reported four PASSes having exercised nothing. Assertions must
  fail when no data was collected.
- **`/quiz` is not directly reachable** — it bounces to `/dashboard`. A round starts from a game tile →
  `/game-setup?mode=…` → "Start Round".
- **Do not use `pg_advisory_xact_lock` inside a CTE.** Postgres prunes an unreferenced
  non-data-modifying CTE at plan time; proven live (`pg_sleep(5)` returned in 378 ms vs 5741 ms, and
  `EXPLAIN VERBOSE` showed no lock node). Use a partial unique index + `ON CONFLICT DO NOTHING`.
- **Do not "fail closed" by dropping an event row when attribution fails** — it inverts the FK-retry
  design that exists to preserve the row. Preserve anonymously (`student_id` and `course_id` nulled
  TOGETHER), except where the client can genuinely retry.
- **Do not add a recovery path without making the write idempotent first.**
- **Do not name call sites in a spec and expect the list to be complete.** Wrong five times; applies to
  specs the orchestrator writes too.
- **Do not re-call `resolveCurrentStudentCourseId` as a retry** — it is `cache()`-wrapped and replays
  the cached failure. Query `course_enrollments` independently.
- **Do not trust `db/schema.sql` status comments as evidence** — probe `pg_indexes` / `pg_constraint`.
- **Do not expect `sol-consult` to exist as an agent.** Use `codex-review` with an explicit instruction
  to escalate to `gpt-5.6-sol`; the model id is confirmable in the run's output header.
- **Do not treat a clean codex/terra pass as evidence** — terra returned "no issues" on a diff where
  Sol then found three real defects.
- **Do not trust a subagent's "another process is concurrently editing these files"**, and **always
  check what a dead subagent actually wrote** — one died on a session limit having written nothing.

**Carried forward (still true):**

- Do not key anything on `sources.subject` — a lossy derivative of the join code. Use `course_id`.
- Do not deploy Vercel before `npx neonctl deploy` when the Neon function changed.
- Do not add `course_id` back to `formConnectionsBoard`'s `ON CONFLICT … SET`.
- Do not create a second instructor account. Do not "fix" the missing `Rebuild games` button.
- Do not chase a Neon `fetch failed` on a page that rendered before — retry first.
- Do not restore a bare `required` on signup's phone/dob/gender/education.
- Do not run `codex-review` with course recordings untracked in the working tree.
- Do not re-run a whole-codebase simplification sweep — `lib/` is 51% comments.
- Do not send four review agents at the whole codebase in parallel — all four died on a session limit.
- Do not expect a rebuild to recompose existing boards — rebuilds are INCREMENTAL since `c28d4e1`.
- `crossword/submit` does NOT filter on `retired_at`, deliberately.
- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`–`db/033`; all applied and idempotent.
- Do not re-verify the arm randomiser — 0.4984 over 20 000 draws, two arms.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.

## Test data in the pilot DB

3 dummy students, none real. `s_nRRI3O8-QB-xzxMc` (roll `G25001`) is the user's own, most active.
`walkthrough.g25002@example.com` / `WalkthroughTest!2026` is the harness account (roll `G25002`).
**No real student has signed up; the point of no return has NOT passed.** Zero
`(session_id, round, content_item_id)` groups have more than one `question_answered` row — the
double-score defect never fired in the pilot data.

## Deployment

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing   # Neon fn
npx vercel --prod --yes                                                                    # app
```

`neonctl` **cannot be run by Claude Code** (permission classifier); a human runs it prefixed with `!`.
Not needed for current work — nothing under `neon-functions/` writes to `events`. Vercel needs an
interactive `! npx vercel login` first; a CLI deploy ships the LOCAL tree, so push before deploying.
