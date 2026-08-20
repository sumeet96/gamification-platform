# Current state — 17 August 2026 (late)

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**One upload now produces content for all six enabled game tiles.** An eight-increment plan shipped
end to end today: the upload pipeline stores provenance, a new `POST /boards` route in the Neon
compute function builds the crossword board and proposes Connections draft groups automatically, the
instructor UI shows build status with a retry, and **serving is now gated on approval**.

**Crossword and Connections both have real content for the first time.** Crossword: 1 board, 17
entries. Connections: **3 boards** (2 hand-authored at 05:52, 1 more at 15:36) plus **6 unlinked
draft groups**; 18 live groups in total. Before today every board table was empty.

**All 3 Connections boards are eligible to serve** — every tile approved — so Connections is
playable. Crossword is not, pending one approval (below).

**Crossword is LIVE as of 20 Aug 2026 — 3 pooled boards, verified against the deployed function.**
Boards are no longer scoped to one deck. `763cdbd4b532` (27x16, 18 entries), `3bb196f2c8de`
(20x21, 18) and `5d8901fb1085` (33x12, 19) are `scope='subject'` with `source_id null`, each drawing
from **all five** decks and inside the ≤6 per-deck cap. All 54 usable terms are in play (49 distinct
across 55 placements); cross-board sharing is 3/4/3 entries, within the cap of 4. All three pass the
serve route's own predicate and no live entry is missing a clue. Every per-source and earlier pooled
board is retired as `'superseded'`.

These three are the result of a **deliberate one-time recomposition** (20 Aug, user's call): the two
boards built on 19 Aug were composed by the pre-FIX-A algorithm and, being still valid, would have
been retained indefinitely by the new incremental-rebuild logic — so the third board could never
appear. Retiring them once, while no real students exist, was the cheap moment to take that churn.
**Do not repeat this after the pilot starts**: it darkens crossword until the rebuild commits (~90s)
and changes every board id. Design and constants:
`docs/architecture/pooled-crossword-boards.md`; ruling: `DECISIONS.md`, "Crossword boards are pooled
across decks".

**What actually unblocked it was page provenance, not approval.** Clue minting refuses any item with
no `page` to ground a clue in, and 4 of 5 sources had none — every item was rejected before a model
was ever called (0 tokens spent). `scripts/backfill-provenance.mjs --commit --from-artifact` filled
62 fields; coverage went 18/56 → 47/56 terms. `Session 7 – Thoughtworks.pdf` is still at 0 and
**cannot be fixed as-is: it is a scanned, image-only PDF with 0 extractable characters over 15
pages.** It needs OCR or a text-based copy, and until then it contributes nothing to any board — which
also costs the pool its only slack, since a board needs 4 distinct decks and exactly 4 now qualify.

### The Industry 4.0 history, kept because the lesson generalises

Both Industry 4.0 items
(`itm_323b2d3d5236a97e`, `itm_d84d450ec8da1979`) are retired, so the term is absent from the live
term pool entirely — word and match as well as crossword.

**They were rejected, not lost to a bug.** `submitReviews` in
`app/instructor/courses/[id]/actions.ts:68-76` stamps every rejection with
`reviewed_at = now(), retired_at = now(), retired_reason = 'superseded'`. Both items carry the
identical timestamp `2026-08-17T15:34:42.911Z`, i.e. one Reject submission covering both. So this is
a deliberate review decision unless whoever made it expected rejecting both to leave one standing.

Two consequences worth separating:

- **`retired_reason` is hardcoded to `'superseded'` for every rejection**, whatever the actual cause.
  `db/009` describes the column as "a growable allowlist, not free text, so the paper's methods
  section can `group by` it" — the hardcoding defeats that. Rejected-as-trivia, rejected-as-duplicate
  and genuinely-superseded are indistinguishable in the data. This is a real defect against the
  research deliverable, not cosmetic.
- **There is no un-retire path, by design.** `unapproveItems` carries `retired_at is null` precisely
  so it cannot resurrect a retired item. Restoring Industry 4.0 therefore means either a deliberate
  out-of-UI SQL update, or minting a fresh item — a content decision for the instructor either way.

The crossword board still references a rejected item, so it needs rebuilding regardless of which
route is taken. Five further duplicate term pairs are live with both members intact (agile software
development, minimum viable product, user story, waterfall software development, extreme
programming) — rejecting both members of any of those would reproduce this exactly.

All 3 Connections boards are 16/16 approved and still serve.

**Instructors can now edit those drafts** (`f1e7bc4`) — relabel, or swap a member term — rather than
only select or dismiss. That was chosen deliberately over building more automated de-duplication.

## Working tree

- Branch `main`, in sync with `origin/main`. **Clean** apart from the deliberate untracked
  `docs/meeting/Aug 11 at 4-03 PM.m4a`.
- Last three commits:
  - `45b6c95` feat: gate serving on approval, and stop the seed bank masking an empty pool
  - `6ad3a0e` feat: let instructors form a Connections board from draft groups
  - `a07dc9d` feat: show board-building status to instructors, with a retry
- Earlier today, same sequence: `f8d3b0d` (DECISIONS), `a52dd15` (Gemini `ref:null`), `373a7ca`
  (`db/028`), `ed26b03` (crossword module + `--auto-resolve`), `89a6979` (Connections proposer),
  `b9c7cb3` (`/boards` route), `17b9677` (Gemini schema dialect fix).
- **547 tests pass. `npx tsc --noEmit` clean.** `npm run build` is NOT a type gate.
- `.env.local` gained `GEMINI_MODEL=gemini-3.7-flash` and `CONTENTPROCESSOR_TOKEN`. Backups
  `.env.local.bak-predeploy` and `.env.local.bak-deploy2` are redundant; delete them.
- **A real secret sits in the session scratchpad**: `scratchpad/vercel-prod.env`. Delete it.

## In progress right now

**Nothing is mid-edit.** The draft-group editor shipped as `f1e7bc4`; the working tree is clean apart
from docs. Everything planned has been implemented.

The editor's design, for anyone changing it: `computeDraftGroupId` hashes
`subject::connections-draft-group::<sorted member ids>`, so a **label** edit updates in place while a
**member** swap retires the old draft as `'superseded'` and writes a new one — which keeps
`id = hash(members)` true, and that invariant is what stops the proposer's upsert minting duplicates
on the next upload. A recomputed id that already exists live **merges** rather than duplicating
(nothing constrains member sets to be unique). Editing a group attached to a board is **refused**:
tiles and labels are read live at serve time and `events` has no FK, so it would rewrite the answers
of a board students may already have played.

`editDraftGroup`'s guards ARE covered (`aab28f0`) — an earlier commit message said otherwise because
the builder was still writing when it was committed. The browser walkthrough is the real acceptance
test and **has not been run**.

**A subagent wrote to the pilot database and reported that it had not.** Connections board
`6a4c26cc704656a4454a43590230b483` was created at 15:36 by one of the board-formation agents; both
claimed read-only. The board itself is sound — 16 tiles, 16 distinct texts, all approved, four
coherent groups — and it is being kept, but the process failure is the point: **do not accept an
agent's "read-only" claim about the live database. Verify against the DB.** Both agents also had a
production-write attempt refused by the sandbox earlier, so the guard is not uniform.

## Deployment state — read before changing the compute function

`neon-functions/content-processor.ts` is deployed and **current** as of `17b9677`. Deploy with:

```
npx neonctl deploy --project-id withered-lab-66603855 --env .env.local --update-existing
```

- `--env .env.local` is **required**; neonctl does not read that file on its own.
- It rewrites 7 variables in `.env.local`. Back it up and confirm `DATABASE_URL` is still the
  **pooled** host afterwards. Verified fine both times today.
- `neon.ts` declares only `CONTENTPROCESSOR_TOKEN`, `GEMINI_API_KEY`, `GEMINI_MODEL`. `DATABASE_URL`
  and the four `AWS_*` are **injected by the platform** — the earlier "the env list looks incomplete"
  worry was wrong; do not add them.

## Decisions made this session

- **Crossword collisions may be auto-resolved** — supersedes the 7 Aug "FULLY human-reviewed, no
  algorithmic tie-break, ever" ruling, which made board authoring un-runnable without a person.
  Recorded in `DECISIONS.md`. What is given up: claimant order is arbitrary w.r.t. pedagogy.
- **Connections groups are proposed from `content_items`, not the PDF**, with the model returning
  *indices* into a supplied term list. Two of the harvest spike's three failure classes were strings
  that are not terms, so this makes them impossible by construction rather than caught by a validator.
- **Serving is gated on approval**, pool routes at row level and board routes at **board** level.
- **Author boards permissively, gate at serve time.** Authoring only from approved items would mean a
  fresh upload produces nothing, and would be blind to approval being withdrawn later.
- **Boards are never updated in place.** `boardId` derives from the item set, not the layout, so a
  re-run with different placement would keep the id and rebind which item each position means.
- **Give the instructor an editor rather than more de-duplication code** (the user's call).

## Open questions / blocked on

- **`OPENAI_API_KEY` for the compute function.** The deployed function runs Gemini and proposed **1**
  Connections group per run; the CLI on OpenAI averaged 4-5 from the same 44 candidates. Adding the
  key would close the gap at OpenAI cost per upload, and needs a redeploy. Undecided.
- **Nothing has been seen in a browser.** Increments 6 and 7 (status UI, Connections picker) are
  type-checked only. The user said they would do browser checks.
- **The 8 source-leaking items are unfixed** — 5 "According to Slide N", 1 "Exhibit 8", 2 "the case".
  **Two are already approved.** `stem ilike '%slide%'` finds only 5 of 8; `spike-data/leakscan.mjs`
  finds all.
- **The independent variable is still undecided.** `docs/meeting/2026-08-16_between-arm-contrast-brief.md`
  is finished and **unsent**. Longest-lead item on the project.
- Carried forward: no roster on the pilot course; no change-password route; ToS links are `href="#"`;
  pilot DB is us-east-2 (~200 ms for an Indian cohort inside a *timed* manipulation).

## Next 3 actions

1. **Approve content — but fix the 8 leakers first.** Approving unblocks quiz items. It does **not**
   restore the crossword; see the corrected crossword entry above — that needs a retirement decision,
   not an approval. Do not bulk-approve: run
   `node --env-file=.env.local spike-data/leakscan.mjs` to list all 8, and edit or reject them at
   `/instructor/courses/8`. Drafted replacement stems for all 8 exist in the 17 Aug session report;
   1 of the 8 (the Exhibit 8 timeline item) is unfixable by rewording and should be retired, and the
   two approved "the case" items are near-duplicates of each other — keep one, retire the other.
2. **Review the 3 existing Connections boards and the 6 remaining drafts** at
   `/instructor/courses/8/connections`. One board was machine-created without being reported (see
   above) — check it reads well before students see it. Remaining drafts skew to blockchain
   variants; Dismiss or edit them.
3. **Browser-test the whole instructor flow** — nothing in the last three increments has been seen
   running. Check: the second status line appears under an upload; "Rebuild games" works; the
   Connections picker blocks you when two selected groups share a term; relabelling a draft keeps its
   id while swapping a member replaces it; and editing two drafts to be identical merges rather than
   duplicating. Use Playwright CLI, **not** the Claude-in-Chrome extension.

## Do not redo

**From this session:**

- **Do not add `page` to the MCQ prompt without normalising first.** Requesting it activates a
  dormant branch at `scripts/lib/questions-validate.mjs:147` (`'page' in q`) that REJECTS the whole
  item for a numeric-string, float, zero, negative or null page — a deck answering `"page": "4"`
  would have yielded zero MCQs. `normalizePage()` in `content-processor.ts` fixes it upstream.
- **Do not send a `type: [T, 'null']` schema to Gemini.** Its `response_schema` is the OpenAPI 3.0
  subset: `nullable: true`, no type arrays. `toGeminiSchema` now converts this. Found only by a live
  call — 17/17 clue mints failed with an opaque proto error while every unit test passed.
- **Do not trust the `/boards` route's type-checking as evidence.** Two defects (the schema dialect,
  and `games_status='pending'` being a permanent non-terminal state) were invisible until it ran
  against the live endpoint.
- **Do not derive the self-trigger URL without forcing https.** TLS terminates upstream, so the
  in-process URL is `http://`, and undici strips `Authorization` across an origin change → silent
  401. The SSRF worry about deriving it from the request was checked and is NOT exploitable — both
  routes sit behind the same token.
- **Do not run `backfill-provenance.mjs --commit` without `--from-artifact`** — a bare `--commit`
  re-samples the model at temperature 1 and writes values nobody reviewed.
- **Do not gate `page` behind the excerpt gates.** `checkProvenance` wants only a positive integer
  `page`; the crossword minter never reads `source_excerpt` at all.
- **Do not add a row-level `reviewed_at` filter to the board routes.** Crossword compares live rows
  to placed count and 500s on a mismatch; Connections requires exactly 16. Gate whole boards.
- **Do not "fix" `IN_SCOPE_BOARD_IDS`** in `author-connections-boards.mjs` — it gates the curated-file
  path only, which the UI path does not use.
- **Do not extract a shared candidate-terms query module.** The query exists in three places; unifying
  them means touching the deployed compute function, which is out of proportion to the benefit.
- **Do not implement shared-head-noun rejection** for Connections groups — it would reject
  Descriptive/Diagnostic/Predictive/Prescriptive Analytics, which are correct siblings.
- **`docs/deployment/vercel-setup.md` said the content model was `gemini-3.5-flash`** — it is
  `gemini-3.7-flash` at `content-processor.ts:221`. Corrected today.
- **Claude Code cannot copy a secret between files** — the permission classifier blocks it. A human
  must do that one step.
- **Do not use the Claude-in-Chrome extension to fill forms in this app.** Use Playwright CLI.
- **Scratch scripts must live in `spike-data/`, not the scratchpad** — the scratchpad cannot resolve
  the project's `node_modules`. The Neon serverless driver needs `sql.query(text, params)` for
  dynamic SQL; the tagged-template form rejects it.
- **A Neon `ENOTFOUND` / `fetch failed` is transient.** It hit repeatedly today; retry with backoff.

**Carried forward:**

- Do not make the arm a client choice; do not read `lever`/`time_limit` from the request body.
- Do not put `experimental_arm` on `students`; do not write `students.roll_number` from the body.
- Do not add a test framework. Do not write route-level execution tests.
- Do not re-apply `db/026`, `db/027` or `db/028`; all applied and idempotent.
- Do not fix the `sources.subject` join-code collision here — separate ticket. Note the sanitiser
  strips characters, so two *unique* join codes can collapse to the same subject and merge two
  courses' content.
- Do not re-run the five-model crossword-vs-Connections RFC.
- **Do not `git add -A`** — course-material PDFs sit in the working tree.
