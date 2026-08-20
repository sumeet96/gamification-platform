# Current state — 20 August 2026

> **Handoff note:** written so the repo can be dropped into *any* coding agent. `AGENTS.md` is the
> tool-agnostic contract — read it first, then this file. Nothing below assumes memory of a prior
> conversation.

## Where we are

**Crossword is live for the first time, and it is now pooled across decks rather than bound to one.**
Three `scope='subject'` boards serve: `763cdbd4b532` (27x16, 18 entries), `3bb196f2c8de` (20x21, 18)
and `5d8901fb1085` (33x12, 19). Each spans all five decks, all 54 usable terms are in play, and every
per-source board is retired. Verified against the deployed function and the serve route's own
predicate — not inferred from a 200.

**What actually unblocked crossword was page provenance, not approval.** Clue minting refuses any item
with no `page` to ground a clue in, and 4 of 5 sources had none, so every item was rejected *before a
model was ever called* (0 tokens — which is why it looked like a Gemini fault). 62 provenance fields
were backfilled; coverage went 18/56 → 54/56 terms.

**Nothing has been opened in a browser. Still.** Every claim above is database- and API-level. This
project has shipped three packages that passed every static check while broken, including a board that
passed eleven live API checks while unplayable. The boards are 27, 20 and 33 columns wide — mobile
viewport is unverified and is the single largest untested risk.

Also this session: the two auth token modules were de-duplicated behind one signed envelope, and a
whole-codebase simplification sweep found the code is **not** substantially over-engineered (see
"Do not redo").

## Working tree

- Branch `main`, **in sync with `origin/main` and fully pushed**, clean apart from the deliberate
  untracked `docs/meeting/Aug 11 at 4-03 PM.m4a`.
- Last three commits:
  - `431aaab` docs: checkpoint 20 Aug — crossword pooled and live, and three wrong premises
  - `23115f7` docs: 3 pooled crossword boards live after a one-time recomposition
  - `c28d4e1` fix: maximise board count, and make rebuilds incremental instead of destructive
  - (`ac4ce11`, the system-flow diagram for professor review, is not from this session)
- **593 tests pass. `npx tsc --noEmit` clean.** `npm run build` is NOT a type gate.
- **`spike-data/` is gitignored.** Every diagnostic script written this session lives there and will
  NOT survive a fresh clone: `verify-serving.mjs`, `check-shared.mjs`, `pool-check.mjs`,
  `verify-connections-boards.mjs`, `verify-crossword-eligibility.mjs`, `page-coverage.mjs`,
  `pool-size.mjs`, `watch-boards.mjs`, `recompose-once.mjs`, `browser-walkthrough.mjs`,
  `repro-stage2.mjs`. They are worth re-reading before rewriting anything similar.
- `.env.local.bak-predeploy-18aug` exists (contains secrets, gitignored). Delete when satisfied.

## In progress right now

**Nothing is mid-edit.** The pooled-crossword package (work packages 1–6 of
`docs/architecture/pooled-crossword-boards.md`) is complete, deployed and verified.

**Work package 7 — browser verification — has never been run.** `spike-data/browser-walkthrough.mjs`
is written and its module-resolution chain is verified working: it reaches `chromium.launch()` and
drives the login page. It is blocked on exactly two things:

1. **Instructor credentials.** There is no seed account. `WALKTHROUGH_EMAIL` / `WALKTHROUGH_PASSWORD`
   must be supplied. Creating one via `/api/auth/signup` + `PROFESSOR_INVITE_SECRET` would add a
   second instructor to the pilot DB.
2. **A prod-DB-vs-branch decision** for `--writes` mode. The dev server points at the pilot database,
   so the button-clicking half writes real content. Read-only mode is safe against prod.

The chromium download is NOT a blocker any more — the script prefers `channel: 'chrome'` and uses the
installed Chrome.

## Deployment state

`neon-functions/content-processor.ts` is deployed and **current** as of `c28d4e1`. Deploy with:

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

- `--env .env.local` is **required**; neonctl does not read it on its own.
- It rewrites 7 variables in `.env.local`. Back it up, and confirm `DATABASE_URL` is still the
  **pooled** host afterwards. Verified fine all four times.
- **Claude Code cannot run this** — the permission classifier blocks it. A human must run it (in
  Claude Code, prefix with `!`).

## Decisions made this session

- **Crossword boards are pooled across the subject, replacing per-deck boards** — `db/013`'s density
  spike measured 9–33 terms/deck; the real corpus runs 7–17 against a 6-entry floor. Ruling in
  `DECISIONS.md`; design in `docs/architecture/pooled-crossword-boards.md`.
- **The justification is density and spacing, explicitly NOT interleaving.** The user's original
  pedagogical argument was checked and **does not survive**:
  `docs/literature/interleaving-and-spaced-practice.md` finds interleaving needs *confusable* items
  (Rohrer 2012) while our terms are chosen to be topically distinct, and Brunmair & Richter (2019)
  found **word-based material is the one category where blocking BEAT interleaving**. The paper must
  claim spacing, not interleaving.
- **User's constants:** 20 terms/board, ≤30% from one deck, ≤20% repeated across boards, pooled
  boards **replace** per-source ones, authored from **approved items only**.
- **One-time recomposition, 20 Aug** — retiring the legacy boards so the third could appear. **Not
  repeatable**: it darkens crossword for a rebuild (~90s) and changes every board id.
- **Session 7's scanned PDF gets page-only provenance** behind `--allow-ungated-pages`, accepting that
  its 13 pages are model-claimed and range-checked but NOT corroborated against source text.

## Open questions / blocked on

- **The independent variable is still undecided.** `docs/meeting/2026-08-16_between-arm-contrast-brief.md`
  is finished and **unsent**. Longest-lead item on the project. Only Prof. Singh unblocks it.
- **The 8 source-leaking items are still unfixed.** Replacement stems were drafted this session but
  **never applied** — they exist only in the conversation, not in the repo. Run
  `node --env-file=.env.local spike-data/leakscan.mjs` to re-list. Two are already approved. One
  (`itm_1c3fd8fe53e0d069`, "Exhibit 8" timeline) is unfixable by rewording; one
  (`itm_4b27c8573c4b1fc2`, Industry 4.0 "NOT listed") is keyed to Quantum Computing and becomes
  arguable without the slide; and `itm_c8d245bd3d1115cd` / `itm_ae4c0d7c87975890` are near-duplicates
  of each other — keep one.
- **`retired_reason` is hardcoded to `'superseded'` for every rejection**
  (`app/instructor/courses/[id]/actions.ts:68-76`). `db/009` describes that column as groupable for
  the paper's methods section; the hardcoding defeats it. Cheap to fix, and **unrecoverable
  retroactively** — every item rejected before the fix is mislabelled.
- **Concurrent uploads in one subject can each leave their board set live** — the lease is per-source
  while the crossword work is subject-wide. Needs a subject-level advisory lock. Known, unfixed.
- **6 Connections drafts remain**, one (`76532cf7c99c`, "Analytics types") duplicating a group already
  live on a board; the rest are blockchain permutations.
- Carried forward: no change-password route; ToS links are `href="#"`; pilot DB is us-east-2 (~200 ms
  for an Indian cohort inside a *timed* manipulation).

## Next 3 actions

1. **Browser-test the instructor flow and a crossword board.** The largest untested risk, and every
   other item is smaller. Supply credentials, then:
   `WALKTHROUGH_EMAIL=… WALKTHROUGH_PASSWORD=… node spike-data/browser-walkthrough.mjs`
   (read-only; add `--writes` only against a disposable Neon branch). Then open a crossword as a
   student and check the 33-column board on a phone viewport.
2. **Fix the 8 leakers, then approve content.** `spike-data/leakscan.mjs` lists them; edit or reject at
   `/instructor/courses/8`. Withdraw approval on the two already-approved ones first.
3. **Send the between-arm brief to Prof. Singh.** `docs/meeting/2026-08-16_between-arm-contrast-brief.md`.
   Mid-September is close and the point of no return is the first real student signup.

## Do not redo

**From this session:**

- **Do not re-run a whole-codebase "simplification" sweep.** It was done. `lib/` is **51% comments**
  (2345 comment lines vs 1942 code); real code is ~17.5k lines, not 27k. What looks like a 76-line
  function is usually 6 lines under a 70-line rationale. The only genuine duplication found was the
  auth envelope, now fixed (`be8f9da`). `scoreBoard` ×3 is per-game polymorphism; `insertBestEffort`
  ×2 genuinely diverges (crossword has an extra 23505 branch); `DIFFICULTY_MIN`/`scoreDelta`/
  `SESSION_MAX_AGE_SECONDS` look unused but are internal or the parked lever.
- **Do not send four review agents at the whole codebase in parallel.** All four died on a session
  limit having read the same files and produced nothing.
- **Do not trust "0 tokens" as evidence a model failed.** Wholesale `clue-mint-failed` was a
  precondition check (`no-provenance`), not a Gemini fault. Check `spike-data/repro-crossword-stage.mjs`
  before blaming the provider.
- **Do not run `backfill-provenance.mjs --commit` without `--from-artifact`** — a bare `--commit`
  re-samples at temperature 1 and writes values nobody reviewed.
- **Do not expect a rebuild to recompose existing boards.** Since `c28d4e1` rebuilds are INCREMENTAL:
  valid live boards are retained untouched. A better partition does not displace a valid worse one.
- **Do not assume the serving path cares about `source_id`** — it does not. No code in
  `app/api/crossword/` or `lib/games/crossword*` references it; pooled boards served with no change.
- **`crossword/submit` does NOT filter on `crossword_boards.retired_at`** — an in-flight submission
  against a just-retired board still grades correctly.
- **Do not claim "≤20% repeated" in the paper without qualification** — the cap is enforced
  pre-attrition, so an 18-entry board with 4 shared is at 22%.
- **A Neon `ENOTFOUND` / `fetch failed` is transient.** It hit constantly; retry with backoff.
- **Claude Code cannot run `neonctl deploy`, and cannot copy a secret between files** — the permission
  classifier blocks both. A human must.

**Carried forward:**

- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students`; do not write `students.roll_number` from the body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`–`db/029`; all applied and idempotent.
- Do not extract a shared candidate-terms query module; do not implement shared-head-noun rejection;
  do not "fix" `IN_SCOPE_BOARD_IDS`.
- Do not add a row-level `reviewed_at` filter to the board routes — gate whole boards.
- Do not fix the `sources.subject` join-code collision here — separate ticket.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.
