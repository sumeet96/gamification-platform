# Current state — 17 August 2026 (early hours)

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**Features A and B are complete, reviewed and deployed**, plus this session's additions: instructors
can **edit** a generated question, there is an **Approved** tab that sends items back to pending, and
the review queue is **scoped per instructor and per course**. The generation prompt no longer cites
slides and that fix is deployed to the Neon compute function.

**Two of the six game tiles do not work, and the reason is structural, not a bug.** Crossword and
Connections are `enabled: true` and clickable, but every board table is empty, so both return 409 and
show "No … boards are ready yet". Quiz, match-the-following and choose-the-right-word work because
they read `content_items` directly. **This was diagnosed but not fixed** — the session ended on the
diagnosis and a proposed change that has not been made.

**The pilot database has content but no students:** 1 instructor, 1 course, 9 sources, 81 content
items (56 terms / 25 MCQs, 68 approved), **0 students and 0 roster rows**. The point of no return is
uncrossed. The deployed Vercel app runs on this database.

## Working tree

- Branch `main`, in sync with `origin/main` at `a15e50f` before this checkpoint's own commit.
- Last three commits:
  - `a15e50f` docs: checkpoint 16 Aug -- editing, scoping, and a prompt that cited slides
  - `5d5fce0` feat: scope the review queue per instructor and course, and add an approved view
  - `9030574` feat: instructors can edit generated questions; stop the prompt citing slides
- Only untracked file is `docs/meeting/Aug 11 at 4-03 PM.m4a`, deliberate. **Stage by name — never
  `git add -A`.**
- **482 tests pass**. `npx tsc --noEmit` clean. `npm run build` is NOT a type gate.
- **No code changed this session** — it was diagnosis only. `spike-data/crossword-board-src_68e293780ea1874e.json`
  was written by a dry-run (gitignored, harmless).

## In progress right now

**Nothing is mid-edit.** The session ended on a diagnosis with a proposed fix awaiting a decision.

**The proposed change:** make `neon-functions/content-processor.ts` store `page` and `source_excerpt`
on the rows it inserts. It currently stores neither, and that single omission blocks two separate
things — crossword clue minting and difficulty calibration. The prompt must keep forbidding any
reference to the slide *in the question text*; the point is to capture provenance as **metadata**,
which is what it should always have been.

## Why crossword and Connections are broken (diagnosed this session — do not re-derive)

Board tables are all 0 rows: `crossword_boards`, `crossword_entries`, `connection_boards`,
`connection_groups`, `connection_group_members`, `connection_board_groups`. The 15 Aug purge deleted
them and **board authoring is a separate script step that the PDF upload pipeline does not perform**.

Evidence from dry-runs (both scripts default to `--dry-run`; `--commit` is the only way to write):

- **Crossword** (`node --env-file=.env.local scripts/author-crossword-boards.mjs --source-id
  src_68e293780ea1874e --dry-run`): placement succeeds — 18 terms → 22 fragments, 22/22 placed, a
  14×21 grid. **Clue minting fails 0/13**, every entry landing on
  `needs_review (backstop "provenance") -- page=null`. It refuses to write a clue it cannot ground in
  the source, which is correct behaviour.
- **Connections** (`--boards b1-data-ai,b2-change-process --dry-run`): shape validation passes,
  then **all 32 tiles fail to resolve**. The curated `spike-data/connections-boards-v1.json` was
  authored against the *pre-purge* bank — it wants "Volume", "Veracity", "Six Thinking Hats",
  "Kotter's steps"; the current bank is DevOps/Agile/cloud/blockchain terms. `b3-ai-systems` is not
  authorable at all: the script refuses it because one group's source deck has no row in `sources`.

**The root cause under both:** of 56 `term_definition` rows, **0 have `page`, 0 have `source_excerpt`,
0 have `difficulty`**. `content-processor.ts` stores none of them; `scripts/generate-questions.mjs`
(the CLI path) stores all three. So uploaded content is "thin" — enough for quiz/match/choose, not
enough for crossword clues or for `scripts/calibrate-difficulty.mjs`, which skips any item with no
`source_excerpt`.

Connections needs more than provenance: four groups of four sharing a hidden relationship is an
authored judgement, not something derivable from a flat list of approved terms.

## Decisions made this session

- **Diagnose before fixing** — the user asked why two games were dead; running both authoring scripts
  in dry-run answered it with evidence instead of a guess, and cost nothing.
- **Do not re-add `slide` to the prompt's question text.** The field caused the "According to Slide 2"
  defect and was rightly removed from the stem. Provenance belongs in the `page` / `source_excerpt`
  columns as metadata. Requesting it, leaking it into the stem, then discarding it on insert was the
  worst of all three options.

## Open questions / blocked on

- **Should `content-processor.ts` start storing `page` and `source_excerpt`?** Proposed and not yet
  approved. It would unblock crossword clue minting and difficulty calibration together.
- **Connections needs new curated boards** built from terms that actually exist, or minting via
  `scripts/mint-connections-tiles.mjs` (`--provider openai`). Neither is started. The old
  `connections-boards-v1.json` cannot be used as-is.
- **The independent variable is still undecided.** The rewritten brief at
  `docs/meeting/2026-08-16_between-arm-contrast-brief.md` is finished and **unsent**; it needs
  Prof. Singh and is the longest-lead item on the project.
- **The content bank is partial and quota-limited** — 4 of 9 uploads failed. Prof. Singh offered his
  paid Gemini Pro key; only the paid tier carries the no-training guarantee. Needs the user's
  approval as a paid service.
- **The pilot course has no roster**, so no student can sign up there yet.
- **No change-password route exists** anywhere in the app.
- **ToS acceptance leaves no record**; both policy links are `href="#"`.
- **Region**: pilot DB is us-east-2, ~200 ms penalty for an Indian cohort inside a *timed* manipulation.

## Next 3 actions

1. **Decide on the provenance change**, then make it: have `neon-functions/content-processor.ts`
   write `page` and `source_excerpt`, keeping the standalone-question rule in the prompt. Redeploy with
   `npx neonctl deploy --project-id withered-lab-66603855` (pushing to `main` does NOT ship it), then
   re-run the crossword dry-run above and confirm clue minting rises above 0/13.
2. **Fix the 5 slide-referencing MCQs** with the Edit control at `/instructor/courses/8`. They are
   unreviewed with no events, so they edit in place. Find them:
   `select id, stem from content_items where stem ilike '%slide%'`.
3. **Send the brief** — `docs/meeting/2026-08-16_between-arm-contrast-brief.md`, ready as written.
   The binding deadline is the first real student signup, not the September course start.

## Do not redo

**From this session:**

- **Do not claim crossword or Connections authoring is LLM-free.** Both call a model —
  crossword for clue minting, Connections for tile minting — and both default to
  `--provider openai`, so they miss the *Gemini* quota but are not free. This was stated wrongly
  once already.
- **Do not try to author Connections from `connections-boards-v1.json` as-is.** All 32 tiles fail to
  resolve against the current bank, and `b3-ai-systems` is refused outright for a missing source deck.
- **Do not "fix" crossword clue minting by loosening the provenance backstop.** Returning
  `needs_review` with no excerpt is correct — the alternative is a model inventing clues, which the
  script exists to prevent. Fix the missing provenance instead.
- **Do not re-apply `db/026` or `db/027`**; both applied and header-stamped, both idempotent.
- **Do not remove the `uploaded_by is not null` guard from `db/027`'s backfill** — a bare
  `where course_id is null` would, on re-run after CLI content exists, silently stamp it course 8.
- **Do not "simplify" retire-and-replace into two statements**, and do not move the events guard out
  of the UPDATE's WHERE. Both were review findings.
- **Do not carry `empirical_p` / `p_responses` onto a replacement row** — deliberate and commented.
- **Do not re-measure validator yield naively** — mapping raw DB rows in rejects all 25 MCQs because
  `content_items` never stores `difficulty`. The real figure was 8 of 25.
- **Do not use the Claude-in-Chrome extension to fill forms in this app** — it reports success while
  no value lands and no request reaches the server. Use Playwright CLI.
- **Do not name a variable `URL` in a `node -e` one-liner**; use single-quoted `node -e '…'` so `$$`
  is not expanded to the shell PID. **Heredocs (`<<'EOF'`) fail in this shell** — write the file with
  the Write tool and append with node instead.
- **Do not assume `neonctl deploy` leaves `.env.local` alone** — it rewrites 7 variables. Back it up
  and confirm `DATABASE_URL` is still the **pooled** host afterwards.
- **Do not try to read production's `DATABASE_URL` or `CONTENTPROCESSOR_URL`** — both are *Sensitive*
  Vercel vars; `vercel env pull` writes the literal `[SENSITIVE]`. Establish facts by probing.
- **`retireItem` has zero call sites** — dead code, pre-existing, left alone deliberately.
- **Keep the four column lists in `page.tsx` identical** — the duplication is deliberate, because the
  Neon HTTP driver cannot infer a bare nullable parameter's type.

**Carried forward:**

- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students`; do not write `students.roll_number` from the body.
- Do not tighten the roll-number validator.
- Do not treat a Neon `ENOTFOUND` / `fetch failed` as real. Re-run; it resolves.
- Do not add a test framework. Do not write route-level execution tests.
- Do not fix the `sources.subject` join-code collision here — separate ticket.
- Do not re-run the five-model crossword-vs-Connections RFC; do not rebuild Connections.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.
