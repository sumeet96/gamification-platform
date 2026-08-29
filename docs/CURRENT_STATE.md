# Current state — 29 August 2026

## Where we are

The Obsidian-vault → question-generation pipeline is **working end to end and measured against the
real corpus**. Slices 1, 2, 2b, 2c and 3 are done and committed: link resolution by full relative
path, reverse-adjacency BFS clustering with a token budget, corpus filtering on YAML frontmatter,
strict locator provenance, zip extraction bounds, a rate limiter, and the Turbo/S3/migration defect
fixes. A real generation run against `vault-dev` produced **53 accepted questions from 25 clusters
at 98.15% validator yield** — the assumed 60% was far too pessimistic.

**Half-built: the Google Batch track.** It is scaffolding, not a feature — six independent breaks
(see "Do not redo"). Turbo is the only working generation path.

**The binding constraint is corpus, not code.** *Business Gamification for Dummies* is ~15% written
(4 chapters). Today's corpus yields ~53 questions; the 250 target needs the finished book.

## Working tree

- Branch `feat/vault-ingestion`, worktree `../Gamification-vault`, Neon branch `vault-dev`
  (`.neon` confirms; isolation check passes).
- Last commit **`7bc1a7d`** — `fix: harden the two scripts that could destroy data by reflex`.
  Before it, `9e82f51` (Slice 3 + the uncommitted 2b/2c work) and `3a8ee99` (Slice 1).
- Uncommitted: **only `docs/CURRENT_STATE.md`** (this file).
- ~40 untracked scratch files (`scratch.js`, `before.txt`, `measure.txt`, `scripts/rewrite-*.py`,
  `roster_paste.*`, `yt_transcript*`, `scripts/get-*.ts`, `scripts/measure-vault.ts`, …). None are
  imported by app code. **Never `git add -A`** — course-material PDFs live in this tree.

## In progress right now

Nothing is mid-edit. The session ended at a clean commit. The next scoped piece of work is the
**Batch track**, which has a worked-out plan but no correct implementation.

**Also live but OUTSIDE this repo:** `C:\Users\96sum\Desktop\Research\.scripts\populate-definitions.mjs`
— fills concept definitions using local Ollama. It is finished and tested but **has never been run
with `--write`**. Three dry runs were killed part-way by the environment, never by the script. Run
it from a terminal, not from an agent background task:

```
cd "C:\Users\96sum\Desktop\Research" && node .scripts/populate-definitions.mjs
```

## Decisions made this session

- **Question target is 250, not 500** — measured corpus cannot support 500. At ~167 clusters
  (finished book) × 2.12 accepted/cluster ≈ 354. `MCQS_PER_CLUSTER = 3`.
- **`k = 2`** for `minInDegree` — k=1 gives 5.79× character overlap (duplicate-question generator),
  k=3 leaves only 4 hubs so 15 of 19 clusters degrade to folder composites. k=2: 25 clusters, 2.02×.
- **`literature/` stays in the vault but is excluded from ingestion** — it is 73% of the vault's text
  and is research-paper annotation, not course material. It is needed for the literature review later.
- **Provenance is recorded, not enforced, for definitions** — the user chose model-authored
  definitions over verbatim-only. Every model-written definition carries
  `definition_source: model` + `verified: false` so it stays distinguishable.
- **Cost is not a design constraint** — a full run on the real corpus costs well under $1 on
  `gemini-3.7-flash`. Optimise for question quality and count instead. Prompt merging is justified by
  coherence and request count, not spend.
- **content_items are retired, never deleted** — enforced in `cleanup-vault-source.js` now, not just
  documented.

## Open questions / blocked on

- **The book itself.** ~15% written. Nothing downstream can hit 250 questions until more chapters
  exist. Blocked on the user.
- **Duplicate concept notes** — `churn` ↔ `attrition rate` (declared aliases, two notes) and five
  case-variant pairs (`Game mechanics`/`game mechanics`, `identity`/`Identity`,
  `Business objective`/`business objective`, `Consumer-Related`/`Consumer-related objective`,
  `personal accomplishment`/`Personal Accomplishment`). Reported, deliberately not auto-merged.
  Blocked on the user.
- **`gemini-3.7-flash` pricing is unverified.** Rates used ($0.075/M in, $0.30/M out) came from the
  builder agent and were never confirmed against published pricing.
- **`N4 = 0` (no invented citations) is weaker evidence than it looks** — the prompt hands the model
  the locators verbatim, so it measures copying, not grounding. Keep the upstream filter.

## Next 3 actions

1. **Finish or remove the Batch track.** Registration in `neon.ts`, a sweep endpoint, result
   ingestion, bearer auth, terminal-state handling. Submission must use the **Gemini Files API**
   (`genai.files.upload`), not GCS — `lectures` is Neon S3-compatible storage and the project uses
   the Developer API, not Vertex. Start at `neon-functions/batch-resolver.ts`.
2. **Run the definition populator with `--write`** from a real terminal (command above), review the
   three buckets, then `--upgrade` after each new chapter lands.
3. **Delete or `.gitignore` the ~40 untracked scratch files** so `git status` stops hiding real
   changes among them.

## Do not redo

- **Do not measure against `Ideaverse Lite 1.5.zip`.** It is a generic starter vault, not the corpus.
  Its numbers (1,076 chunks / 221 clusters / O=4.23) leaked into real-corpus arithmetic three separate
  times. **The real corpus is 206 chunks → 25 clusters at k=2.** A cluster count in the 200s is wrong
  by construction.
- **Report overlap by CHARACTERS, not chunk count.** Billing is by characters and duplicated chunks
  skew large. This was corrected three times (1.83 vs 2.68; 2.58 vs 4.23; 1.47 vs 5.79).
- **Do not run `apply-migrations.mjs` expecting the old behaviour.** It now requires `--files=` and
  refuses DRAFT files. Three are marked DRAFT — `036a`, `036b`, `037` — and two of them drop indexes.
- **Do not trust a "tsc passes" claim without running it.** It was reported as 0 errors twice while
  failing (`uuid` import). Same for "already fixed" claims — 3.5 was reported resolved when it was not.
- **Long-running jobs die in agent background tasks.** Three `populate-definitions` runs were killed
  at 25, 1 and 10 terms with no pattern. Not a script bug. Run them from a terminal.
- **Rejected: the "enumeration-only" heuristic** for deciding whether a term is a real concept.
  Structural position fails both ways (`Design` escapes it; `LTV` is wrongly caught). Replaced by a
  model **classification** call (a/b/c/d) — small models cannot refuse but can pick a category.
- **Rejected: verbatim-only definition extraction.** The substring guard blocks fabrication but
  passes echoes of the heading (`Inspiring loyalty → "Inspiring loyalty"`) and cannot define terms
  the book only mentions (`LTV`, `customer retention`).
- **Rejected: classifying concept provenance from outbound links alone.** Chapters link *to*
  concepts as well; ignoring inbound links mis-tagged 5 notes. Both directions are needed.
