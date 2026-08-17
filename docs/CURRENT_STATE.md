# Current state — 17 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**Crossword now has a real board in the pilot database — the first one ever.** 1 board (14×21), 17
entries, 17 distinct terms, every entry with a minted clue. Clue minting went from **0/13 to 17/17**.
The chain that unblocked it: the upload pipeline now stores provenance, a new backfill script filled
`page` on the existing items, and the crossword authoring script then had the positive-integer `page`
its `checkProvenance` backstop demands.

**What is NOT verified: that the crossword actually plays in a browser.** Nobody has opened it. This
project has three recorded cases of a package passing every API/DB check while the UI was broken
(A1, A3, A5 — `AGENTS.md`), so treat "the rows are correct" as necessary and not sufficient.

**Connections is untouched and still dead** — 0 rows in every `connection_*` table. Nothing this
session moved it, and provenance does not help it. It needs authored four-of-four groupings.

**Only one of nine sources has been backfilled.** `src_68e293780ea1874e` (Session 3 - BigData) has
23 rows filled; the other 58 items in the bank are still `page IS NULL`.

## Working tree

- Branch `main`. Clean except the deliberate untracked `docs/meeting/Aug 11 at 4-03 PM.m4a`.
- Last three commits (all pushed):
  - `fcf38c7` feat: backfill page and source_excerpt onto existing content items
  - `e9da669` feat: store page and source_excerpt on uploaded content items
  - `7a830c8` docs: point AGENTS.md at the live 16 Aug contrast brief
- **482 tests pass. `npx tsc --noEmit` clean.** `npm run build` is NOT a type gate.
- `.env.local` gained `CONTENTPROCESSOR_TOKEN` (pulled from Vercel, see below) and now has 13 vars.
  `.env.local.bak-predeploy` is a pre-deploy backup, safe to delete.
- **A real secret is sitting in the session scratchpad**: `scratchpad/vercel-prod.env`. Delete it.
- `spike-data/` (gitignored) holds `leakscan.mjs`, `resolve-collisions.mjs`, and the backfill/board
  artifacts. Throwaway, but `resolve-collisions.mjs` documents how the board's collisions were
  resolved and is worth keeping until the board is confirmed good.

## In progress right now

**Nothing is mid-edit.** The session ended on a clean commit with the board written.

The immediate open task is **browser verification of the crossword**, which is blocked on there being
no way to log in: the pilot course has **0 students and 0 roster rows** and the app is deny-by-default
in `proxy.ts`. Two options were put to the user and neither was chosen:

1. Add a roster row + test student on the pilot DB — fastest, but pollutes the deliverable dataset
   with one enrollment (carrying a randomised `experimental_arm`) and its events.
2. Create a Neon dev branch, point local dev at it, test there — clean, more setup, board data must
   be copied or re-authored on the branch.

## What was deployed (and how, because it is not obvious)

`neon-functions/content-processor.ts` runs as a **Neon compute function**. **Pushing to `main` does
NOT ship it.** It was deployed this session with:

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

- `--env .env.local` is **required** — neonctl does not read `.env.local` on its own and fails with
  "Environment variable GEMINI_API_KEY … is undefined" without it.
- `CONTENTPROCESSOR_TOKEN` is not in the repo. It lives in Vercel and — unlike almost everything else
  there — was deliberately stored `--no-sensitive` so it can be read back
  (`docs/deployment/vercel-setup.md:31-41`). Recover it with
  `npx vercel env pull --environment=production <somewhere-outside-the-repo> --yes`.
- **Claude Code cannot copy that value between files** — the permission classifier blocks reading a
  secret out of one file and writing it into another. A human must do it (`! grep '^CONTENTPROCESSOR_TOKEN=' <pulled file> >> .env.local`).
- Post-deploy check passed: `DATABASE_URL` byte-identical and still the **pooled** host, no keys lost.

## Decisions made this session

- **Gate `page` and `source_excerpt` independently** — because they have different consumers and
  different risk profiles. `scripts/author-crossword-boards.mjs:97-101` never loads `source_excerpt`
  at all; it mints clues from `content_items.clue` and needs only `page`. Only
  `scripts/calibrate-difficulty.mjs:116` needs the excerpt, and there a fabricated sentence would
  corrupt analysis. Gating them together held crossword hostage to a bar it does not need.
- **Verify excerpts against the PDF's own extracted text, not against shape heuristics** — a verbatim
  substring check actually detects invention. Shape checks (`too_short`, `caption`) are secondary.
- **Do not add `validateTerms` to the term-insert path** even though the term prompt had no
  slide-reference prohibition. Adding a rejection gate where none existed carries its own yield risk
  and needs a yield measurement first. The prompt prohibition was added instead. Still outstanding.
- **Resolve crossword collisions by "first claimant not already placed, else drop"** — a term can
  only fill one entry (`unique(board_id, content_item_id)`). 4 assigned, 3 dropped, 17 entries.

## Open questions / blocked on

- **Browser verification of the crossword** — blocked on the login problem above. Needs the user's
  call on test-student-on-pilot vs Neon dev branch.
- **The other 8 sources are un-backfilled.** Only `src_68e293780ea1874e` was committed. Slide decks
  yield much worse than prose: excerpt acceptance was 4/18 on the BigData deck vs 9/12 on the
  case-study PDF, because decks average ~62 extractable chars/page with the real content in images.
  Page coverage was 100% on both, so **crossword is unblocked on every source; calibration is not**.
- **8 content items reference their source in the visible text**, not the 5 the previous checkpoint
  recorded. `stem ilike '%slide%'` **misses three of them**: one says "Exhibit 8", two say "the case".
  **Two of the eight are already approved** (`reviewed_at` set) — editing approved content is the
  user's call. Re-scan with `spike-data/leakscan.mjs`, which checks slide/exhibit/case/figure/table.
- **The off-by-one on derived pages.** On the case-study source, 4 of 9 derived pages disagreed with
  the model's claim, all by exactly 1 in the same direction (cover page). Zero disagreements on the
  BigData deck. Spot-check before trusting derived pages on a new source.
- **The independent variable is still undecided.** `docs/meeting/2026-08-16_between-arm-contrast-brief.md`
  is finished and **unsent**. Longest-lead item on the project. The 10 Aug draft is superseded.
- Carried forward: content bank partial (4 of 9 uploads failed on Gemini quota; Prof. Singh's paid key
  needs the user's approval as a paid service); no roster on the pilot course; no change-password
  route; ToS links are `href="#"`; pilot DB is us-east-2 (~200 ms for an Indian cohort in a *timed*
  manipulation).

## Next 3 actions

1. **Verify the crossword plays.** Decide test-student-vs-dev-branch first. Then open
   `/dashboard` → crossword tile and actually solve an entry. `AGENTS.md` forbids calling this done
   on API evidence. **Do not use the Claude-in-Chrome extension to fill forms in this app** — it
   reports success while nothing lands. Use the Playwright CLI.
2. **Backfill the remaining sources**, two commands per source, dry-run first then replay:
   ```
   node --env-file=.env.local scripts/backfill-provenance.mjs --source-id <id> --dry-run
   node --env-file=.env.local scripts/backfill-provenance.mjs --source-id <id> \
     --from-artifact spike-data/backfill-provenance-<id>.json --commit
   ```
   **Always commit via `--from-artifact`.** A bare `--commit` re-queries the model at temperature 1
   and writes a different sample than the one reviewed — see "Do not redo".
   Then author each board: `scripts/author-crossword-boards.mjs --source-id <id> --dry-run`, resolve
   collisions into a review file, re-run with `--review-file`, then `--commit`.
3. **Fix the 8 source-leaking items** at `/instructor/courses/8`, after deciding what to do about the
   two approved ones.

## Do not redo

**From this session:**

- **Never run `backfill-provenance.mjs --commit` without `--from-artifact`.** The commit path used to
  take the same route as the dry-run through `client.generateJSON`, and `gpt-5-mini` runs at
  temperature 1 — so `--commit` wrote a *fresh sample*, not the reviewed proposals, and overwrote the
  approval artifact in the same run. Found by review, fixed in `fcf38c7`. The replay re-runs every
  gate against the live PDF and writes to its own `-replay-committed.json` path.
- **Do not gate `page` behind the excerpt gates.** See the decision above. `checkProvenance`
  (`scripts/lib/terms-validate.mjs:249-254`) wants only a positive integer `page`.
- **Do not "fix" crossword by loosening the provenance backstop** — still true, and now moot.
- **Do not assume a partial backfill helps crossword.** `author-crossword-boards.mjs:465-471` refuses
  the **entire run** if any entry is `clueStatus !== 'ok'`. Page coverage must be effectively total.
- **`--from-artifact` was left half-built by a subagent that died on a session limit.** The flag was
  parsed but the replay path did not exist, so it would have silently re-queried the model. It is
  fully implemented now, but this is the second time a subagent has died mid-edit here — **check what
  an interrupted agent actually wrote.**
- **Do not re-derive why the upload path stored no provenance**: neither prompt asked for it and
  neither insert wrote it. Both now do (`e9da669`).
- **Do not re-add a `page` field to the MCQ prompt without normalising first.** Requesting `page`
  activates a dormant branch at `scripts/lib/questions-validate.mjs:147` (`'page' in q`) that
  REJECTS the whole item for a numeric-string, float, zero, negative or null page. A deck answering
  `"page": "4"` would have yielded zero MCQs. `normalizePage()` in `content-processor.ts` fixes this
  upstream of the validator — do not "simplify" it away, and do not loosen `questions-validate.mjs`.
- **`content-processor.ts` uses a `pg` `Pool`, not the Neon HTTP driver** — bare `null` binds as SQL
  NULL with no cast needed. The "keep the four column lists identical" note applies to `page.tsx`.
- **`content-processor.ts` has no test coverage** and no exported pure functions; do not invent a
  route-level execution test for it. Its real verification is an upload.
- **The upload pipeline has no structured-output schema enforcement** (unlike `generateJSON` in the
  CLI scripts) — provenance fidelity from uploads is inherently shakier than from the CLI path.
- **Do not re-investigate where `CONTENTPROCESSOR_TOKEN` lives** — see the deploy section above.
- **Do not use the Claude-in-Chrome extension to fill forms in this app.** Use Playwright CLI.
- **Do not name a variable `URL` in a `node -e` one-liner**; single-quote `node -e '…'`. A script
  placed in the scratchpad **cannot resolve the project's `node_modules`** — put throwaway scripts in
  `spike-data/` (gitignored) instead. The Neon serverless driver needs `sql.query(text, params)` for
  a dynamic table name; the tagged-template form rejects it.

**Carried forward:**

- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students`; do not write `students.roll_number` from the body.
- Do not tighten the roll-number validator.
- Do not treat a Neon `ENOTFOUND` / `fetch failed` as real. Re-run; it resolves.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026` or `db/027`; do not remove the `uploaded_by is not null` guard.
- Do not fix the `sources.subject` join-code collision here — separate ticket. Related: the S3 key is
  independently reconstructed in two places (`upload-actions.ts:37-46` uses `safeJoinCode`,
  `content-processor.ts:82-89` uses `source.subject`); they agree only because `subject` is seeded
  with the join code.
- Do not carry `empirical_p` / `p_responses` onto a replacement row.
- Do not re-run the five-model crossword-vs-Connections RFC; do not rebuild Connections.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.
