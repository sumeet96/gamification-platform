# Vault ingestion — build specification

**Status: SPECIFICATION ONLY. No code has been written. Revision 3, 24 Aug 2026.**

This document is written to be executed by an agent arriving cold at this repository. It is
self-contained: it states what to build, what was already decided, what is verified fact versus
assumption, and what still needs a human answer before that part can be built.

---

## 0. How to use this document

1. Read `AGENTS.md` first (project-wide rules). This document does not repeat them, and several of
   them bind here — deploy ordering, additive-only migrations, no broad `git add`, no keying on
   `sources.subject`.
2. Read §2 (Decisions already ruled). **Do not re-litigate these.** They were decided by the project
   owner on 24 Aug 2026.
3. Read §9 (Open questions) BEFORE starting a package. Some packages are blocked on a human answer
   and are marked as such. Building them on a guess produces work that has to be thrown away.
4. Read Appendix A before proposing a cheaper approach. Two cheaper approaches were designed and
   both failed review for the same reason. Appendix A exists so you do not spend a third cycle
   rediscovering it.

**Verification convention used below.** Claims marked **[V]** were verified against the code by an
adversarial review pass on 24 Aug 2026, with file:line cited. Claims marked **[A]** are assumptions
that have NOT been checked. Do not promote an [A] to a fact without checking it.

---

## 1. Context and requirement

The pilot subject is an elective on **Business Gamification** (changed 20 Aug 2026; `HANDOFF.md`
§39). Content must come from **two source kinds feeding one course**:

- Prof. Singh's own PDF decks.
- The project owner's Obsidian vault, built from *Business Gamification for Dummies*. The book
  itself cannot be uploaded; the vault is the derived, legally-usable artifact.

Both must combine to build all six tiles in `GAME_REGISTRY`.

**Today the platform assumes exactly one uploaded PDF per source.** There is no knowledge-repository
ingestion path. **[V]**

**A fallback exists and is declared in `AGENTS.md`:** a vault can always be compiled to a PDF and
uploaded through the existing path. This makes native vault ingestion a lead-time risk, not an
existential one. See §9.1 — the choice between the fallback and this build is unresolved and is the
single most consequential open question here.

---

## 2. Decisions already ruled — do not re-litigate

Both were ruled by the project owner on 24 Aug 2026.

### 2.1 Snapshot, not live read

A vault ingest is a **dated, immutable `source` row**. Re-ingesting the vault creates a NEW source
alongside the old; the old is never mutated.

**Why:** this project's data discipline assumes content is immutable once played. Items are retired,
never deleted, because `events.content_item_id` must not dangle and must not come to mean something
different after the fact — the event log is the research deliverable. A live vault mutates under
boards students have already played, and events referencing a note that has since changed stop
meaning what they meant.

### 2.2 A generic provenance locator, not a relaxed gate

Vault items get a **citable** provenance string. The cheaper option — simply allowing page-less items
through the gates — was explicitly rejected, because provenance is the paper's audit trail and a
null is not citable.

---

## 3. The core problem

Every generated content item currently carries `content_items.page`, an integer. A markdown note has
no page.

**This is not a nullable-column problem.** The unit of generation is itself a page range:

```
for (let from = firstPage; from <= lastPage; from += windowSize) { ... }
```

Each window is served to the model, and every returned item is then checked to confirm its cited
page falls inside the window that was served. **That filter is doing methodological work** — it
forces the model to cite where an item came from and rejects citations outside the material actually
provided. It is a hallucination check, not bookkeeping.

Making `page` nullable destroys that property rather than generalising it.

**`HANDOFF.md` §39 called this "a provenance-model change, not a loader change" and was correct.**
Two subsequent designs tried to make it cheaper; both failed review (Appendix A).

---

## 4. Complete gate inventory

Every place a null or absent `page` causes filtering, rejection, degradation or a changed prompt.
All entries **[V]** unless marked. An implementation that misses one produces **silent zero yield** —
the failure mode `AGENTS.md` records seven times.

| # | Location | Behaviour | Consequence for a page-less source |
|---|---|---|---|
| 1 | `scripts/generate-terms.mjs:279,299,319` | page-windowed generation loop; drops items outside window; `page` `required` in `ITEM_SCHEMA` (`:166,:176`) | **zero items, benign log counter** |
| 2 | `scripts/generate-questions.mjs:282,316` | identical window filter; `page` required (`:145,:152`) | **zero MCQs, silently** |
| 3 | `neon-functions/content-processor.ts:726` | SQL candidate filter `and ci.page is not null`; runs BEFORE `mintClues` | item never reaches clue minting; stage returns `'pending-pool'` (`:742`) with a misleading message |
| 4 | `neon-functions/content-processor.ts:421,432` | both INSERT column lists enumerated; neither writes `locator` | items land with page AND locator null |
| 5 | `scripts/lib/terms-validate.mjs:249-253` | `checkProvenance` UNCONDITIONAL in `ORDERED_CHECKS` (`:265`); hard-requires positive-int `page` | every term rejected |
| 6 | `scripts/lib/crossword-author.mjs:309` | `mintClues` precheck; marks `needs_review`, reason `'no-provenance'`, zero model calls | no clue minted |
| 7 | `scripts/mint-connections-tiles.mjs:353` | a further `checkProvenance` call | item rejected |
| 8 | `scripts/mint-connections-tiles.mjs:236,243,262,267` | interpolates `Source material (page N of the deck)` into both clue prompts | **`page` DOES reach a model here**; for a vault item the whole phrase is wrong, not just the number |
| 9 | `app/instructor/courses/[id]/actions.ts:360-387` | retire/replace CTEs enumerate columns explicitly, carry `page` | a corrected vault item loses its provenance and becomes permanently invisible, silently |
| 10 | `spike-data/verify-pool-live.mjs:12`, `spike-data/pool-size.mjs:7,11` | hardcode `and ci.page is not null` | **the acceptance instruments themselves** read locator-only items as zero |

**Plus one validator hole:** `scripts/lib/questions-validate.mjs:77-81` keys MCQ provenance
conditionality on `'slide' in q || 'page' in q`, with no `locator` branch. A locator-only MCQ would
receive **no provenance check at all**. Any fix must add the branch, not copy the pattern.

### Verified clean — do not spend time re-checking

- `lib/` — zero `page` references outside comments. **[V]**
- All routes under `app/api/` — none select `page`; it is never rendered to a student. **[V]**
- `db/` — `page` is plain nullable `int` (`db/schema.sql:309`). No CHECK, index, view or generated
  column references it. A locator-only row violates nothing. **[V]**
- `scripts/lib/crossword-pool.mjs` — the caller's WHERE is gate #3 only; no independent gate. **[V]**
- `scripts/calibrate-difficulty.mjs:116` — gates on `source_excerpt`, not `page`. **[V]**
- `scripts/lib/crossword-author.mjs:345` — clue minting calls `generateJSON({ ref: null, ... })` and
  grounds against `content_items.clue`. The page number does NOT reach the model on this path. **[V]**
  (Contrast gate #8, where it does.)

---

## 5. The design: window → chunk

Generalise the **unit**, not the field.

- A **chunk** is the quantum of material served to the model in one generation call.
- For a PDF source, a chunk is a page range — exactly today's behaviour.
- For a vault source, a chunk is a **note, or a note + heading**.
- Every generated item cites the chunk it came from, written to `content_items.locator`.
- The post-generation filter verifies the cited locator **is one of the chunks actually served in
  that call**, which preserves the hallucination check that the page-window filter provides today.

Provenance unit for the vault: **note title + heading**, e.g. `Octalysis Framework > Core Drive 3`.

`page` is retained for PDF sources and never dropped — migrations are additive only, and existing
analysis reads it.

### Wikilink adjacency

Parsing `[[wikilinks]]` into an adjacency list is **deterministic: no model, no human.** A
hand-linked vault encodes exactly the relatedness judgment Connections currently asks a model to
guess and a human to ratify. The 6 stalled Connections draft groups are that gap. This is package
V4 and is downstream of everything else.

---

## 6. Schema changes

**`db/037` is RESERVED** — `docs/architecture/answer-scoring-anchor-design.md:147` step 7 allocates
it to dropping `events_answer_commit_v2_uidx` after the quiz-anchor package. **[V]** Vault migrations
start at **038**.

Additive only. Read-only preflight against live Neon before each. Follow the repo idiom
(`db/028_add_source_games_status.sql:70-88`): `add column if not exists` plus a
`do $$ … pg_constraint` guard for the CHECK. Note that `if not exists` makes a DEFAULT
non-idempotent if the migration is edited and re-run — write it once, correctly.

### `db/038` — `sources.kind`

`text not null default 'pdf'`, CHECK allowlist `('pdf','docx','pptx','vault_snapshot')`.

Four values rather than two, because Postgres has no `ALTER CONSTRAINT` for a CHECK
(`db/schema.sql:421`) and widening later requires drop-and-re-add. `scripts/inspect-source.mjs:146`
already distinguishes PDF/DOCX/PPTX. **[V]**

**Critical: `kind` must be DECLARED BY THE UPLOADER at upload time, not inferred from the file
extension.** `HANDOFF.md:111` records PPTX being LibreOffice-exported to PDF before upload, and this
document's own fallback is "compile the vault to PDF". Both therefore arrive as a `.pdf` file. An
extension-derived `kind` would label a vault snapshot `'pdf'` and fail to make the one distinction
the paper needs. `inspect-source.mjs` never writes to the DB and cannot supply this. **[V]**

This implies a UI change in `app/instructor/courses/[id]/pdf-uploader.tsx` — a source-kind selector.
Not yet designed.

### `db/039` — `content_items.locator`

`text`, nullable.

Backfill must produce a **citable** string. `sources.title` alone is insufficient: it is never typed
by a human — `pdf-uploader.tsx:186` sets it to `file.name.replace('.pdf','')` — and real values are
`Session 2 - Cloud`, `Session 3 - BigData`, `Session 4 - Blockchain`, `Session 7 - Thoughtworks`,
`_CB0257-PDF-ENG`. **[V]** `p. 4 of Session 2` names a slot in course 8's timetable, not a document,
and the Business Gamification corpus will mint its own `Session 1..N` in the same column.

**Include `s.id` or the course code in the backfilled string.** Exact format is §9.3.

Note `||` with a null `ci.page` yields NULL, which is the correct outcome for a page-less row. **[V]**

---

## 7. Packages

| # | Scope | Blocked on |
|---|---|---|
| **V1** | `db/038`, `db/039`, and gates #3, #4, #5, #6, #7, #9, #10 plus the `questions-validate.mjs` hole | §9.1, §9.3 |
| **V2** | Chunked generation: gates #1, #2 and gate #8's prompt. The window→chunk change of §5 | V1; §9.2, §9.4 |
| **V3** | Vault snapshot loader + wikilink parser; uploader source-kind selector; prompts stop saying "slides"/"deck" | V2 |
| **V4** | Connections groups from wikilink adjacency, replacing the 6 model-guessed drafts | V3 |

**V1 alone produces no working vault path.** It is necessary and not sufficient: with V1 shipped and
V2 not, a vault source still yields zero items at gates #1/#2. Do not report V1 as "vault ingestion
working".

### Acceptance gate — applies to every package

`AGENTS.md`: *a rejection gate is meaningless until a capability control has passed on the same
instrument.* And: *exercise the artifact against real data — API-level verification is structurally
blind to UI failure.*

1. **Capability control FIRST.** A batch with neither `page` nor `locator` must still be rejected at
   every gate. Run this before the real fixture. If the control passes when it should fail, the
   instrument is broken and no result from it means anything.
2. **Then a locator-only fixture** — items with `page` null and `locator` set — carried end to end
   through every gate in §4, reaching a minted clue.
3. **Fix gate #10 first.** `verify-pool-live.mjs` and `pool-size.mjs` are the instruments; while they
   hardcode `and ci.page is not null` they will report a correct locator-only item as zero, and the
   gate will fail on a stale query rather than on the artifact.
4. **Measure yield in both directions.** An over-rejecting validator is not automatically the safe
   direction — five instances so far in this project.

**A vacuous gate to avoid:** "measure before/after yield on the existing 81 items" proves nothing.
All 81 are PDF-derived with pages, and `page OR locator` is strictly weaker than `page`, so the delta
is provably zero. This was revision 2's proposed gate and it was rejected.

---

## 8. Deploy and verification protocol

`neon-functions/content-processor.ts:22` imports `mintClues` from `scripts/lib/crossword-author.mjs`,
so gates #3, #4 and #6 are all bundled into the **Neon compute function**. **[V]**

`AGENTS.md` binds: **`npx neonctl deploy` FIRST, Vercel second, never the reverse.** Reversing it
leaves the old function composing boards the new serving filter cannot see, while the instructor sees
`gamesStatus = 'ready'` — silent on both sides.

**Both the Vercel CLI and `neonctl` are blocked for Claude Code by the permission classifier.** A
human runs them, in the Claude Code terminal, with the `!` prefix. Do not attempt to work around
this.

**Read-only preflight — RUN 24 Aug 2026 against live Neon.** Instrument:
`spike-data/vault-preflight.mjs` (gitignored; `node --env-file=.env.local spike-data/vault-preflight.mjs`).
Re-run it before writing `db/038`/`db/039`.

Results, all **[V]** — measured, not asserted:

| | mcq | term_definition |
|---|---|---|
| total | 25 | 56 |
| live | 25 | 54 |
| live + approved | 14 | 54 |
| `page` null | 0 | 1 (a RETIRED row) |
| **live + approved with null `page`** | **0** | **0** |

**Headline: zero yield is being lost today.** No live, approved item carries a null `page`, so gates
#3 and #6 cost nothing on the current corpus. They are latent, and bite only when a page-less source
arrives. This *confirms* rather than weakens the spec: the vault is the first thing that will trip
them, and nothing in production will warn beforehand.

`content_items` currently has `page` and **no `locator`** — `db/039` is unapplied, as expected.

### Three incidental findings from the same run

1. **`sources.page_count` is NULL for all 9 sources.** [V] Gates #1/#2 window from `firstPage` to
   `lastPage`; if that bound is not `page_count`, an implementer needs to find where it does come
   from before rewriting the loop as a chunker. Also means `page_count` cannot be used to
   discriminate a source kind — reinforcing §6's rule that `kind` must be uploader-declared.
2. **`sources.title` is empirically not citable.** [V] Two distinct rows are both titled
   `Session 2 - Cloud` (`src_550de07765`, `src_ff83a5cb1e`), and two more pairs collide the same way.
   §6's requirement to include `s.id` in the locator is now measured fact, not a review opinion.
3. **Four of the nine sources hold zero content items** — `src_ff83a5cb1e`, `src_2146a5804c`,
   `src_bdd3b14a4a`, `src_2face7451f`, each duplicating the title of a source that DOES have items.
   Consistent with failed or retried uploads leaving orphan rows. **Out of scope for this spec** and
   not investigated; flagged so nobody mistakes 9 sources for 9 usable decks.

## 9. Open questions — a human must answer these

### 9.1 Fallback or native build? — RULED 24 Aug 2026

**Both, on separate lines.** The pilot line (`main`) must end up almost perfectly working, and its
content problem is solved independently of this document — compile-to-PDF is available and needs no
code here. The vault line (`feat/vault-ingestion`, worktree `../Gamification-vault`) builds NATIVE
ingestion in parallel and may or may not be ready when coursework starts. **Neither gates the other.**

**If you are an agent working in `../Gamification-vault`: you are cleared to build. Start at V1
(§7).** Nothing in this document blocks code any more. Read
`docs/architecture/vault-branch-isolation.md` first — your database, storage, function and Vercel
project are all separate from the pilot's, and `scripts/check-isolation.mjs` must pass before you run
a migration or a generation script.

**If you are on the pilot line (`main`): do not apply these migrations or gate changes.** Merging the
vault line is a deliberate, reviewed act, sequenced in the isolation runbook.

### 9.2 Chunk sizing for prose

Does a vault note yield enough term/definition density for crossword, or does the book's prose need a
sub-note chunking step? **Unknown until a loader runs on the real vault.** [A] — nobody has measured
the vault's note-size distribution.

### 9.3 Exact locator format

`p. 4 of Session 2` is not citable (§6) — `sources.title` is filename-derived and collides across
rows (two are both `Session 2 - Cloud`, measured in §8).

**Working default, adopt unless the owner overrides:** `"<source_id> p.<page>"` for PDF rows (e.g.
`src_550de07765 p.4`), `"<source_id> <note title> > <heading>"` for vault rows. `sources.id` is
unique, stable and already the join key, so the string does not depend on a title.

A default rather than a ruling: `db/039`'s backfill writes it once for every existing row and
migrations are additive-only, so a later change is a NEW migration, not an edit. Confirm with the
owner before writing `db/039` if a human-readable course code is wanted instead.

### 9.4 Gate #8's prompt wording

`mint-connections-tiles.mjs:236` says `Source material (page N of the deck)`. For a vault item there
is no deck and no page — the phrase is wrong, not just the number. Reword per source kind, or
suppress the provenance clause when `page` is null? **This is a prompt change and prompt changes here
have moved yield unpredictably.** Whichever is chosen needs a yield measurement, not a code review.

### 9.5 Carried forward from §39, unrelated to ingestion

The participants will be studying gamification while being gamified, and will recognise points,
streaks and time pressure as course concepts. That is a demand-characteristics risk for any
engagement outcome. It belongs in the same brief to Prof. Singh as the still-undecided independent
variable (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent).

---

## 10. Do not do

- **Do not name the column `anchor`.** "Anchor" is load-bearing for the answer-scoring security work
  (`lib/games/word-token-anchor.ts`, `docs/architecture/answer-scoring-anchor-design.md`, the
  serve/nonce anchors). Reusing it for provenance collides in every future grep. It is `locator`.
- **Do not take `db/037`.** Reserved. Start at 038.
- **Do not key anything on `sources.subject`.** It is the join code run through
  `replace(/[^a-zA-Z0-9_-]/g,'')`, so `"DT 2026"` and `"DT2026"` collapse. `course_id` is the scope.
- **Do not tear down course 8 `DT-2026`.** It, its 9 sources, its 81 items and its boards stay live
  and working. The new subject arrives alongside it.
- **Do not repair the 8 source-leaking items, the 11 pending items, or the 6 Connections drafts.**
  §39 stopped that work: it is a corpus the pilot will no longer be taught from.
- **Do not drop `content_items.page`.** Additive only; existing analysis reads it.
- **Do not report V1 as a working vault path.** See §7.
- **Do not trust green tests on this change class.** `AGENTS.md` records six clean builds of which
  five were exploitable, and seven packages that passed every static check while broken.

---

## Appendix A — two rejected designs, and why

Recorded so a future agent does not spend a third cycle rediscovering the cheap path.

**Revision 1 (rejected).** Claimed `page` was "a gate, not an input" — never passed to a model, never
rendered to a student — and that generalising **one** precheck (`crossword-author.mjs:309`) would
unblock the vault. Concluded §39 had overstated the cost.

*Why it failed:* it missed the SQL filter at `content-processor.ts:726` that runs before that
precheck, so the change would have been inert. It missed that `terms-validate.mjs:249-253` requires
`page` unconditionally — and terms feed crossword, match and choose-word. And the claim that `page`
never reaches a model was false: `mint-connections-tiles.mjs:236` interpolates it into a prompt.

**Revision 2 (rejected).** Accepted the above, inventoried five gates, added deploy ordering and a
new acceptance gate.

*Why it failed:* the inventory was still incomplete. It missed that **generation itself is
page-windowed** (`generate-terms.mjs:319`, `generate-questions.mjs:282`) — a page-less source yields
zero items and logs a benign counter. It missed two INSERT column lists, and it missed that the
acceptance instruments themselves hardcode `and ci.page is not null`. Its proposed acceptance gate
was vacuous (§7).

**The pattern in both:** each tried to convert a provenance-model change into a column-nullability
change, and each was refuted by finding one more gate. §39's original framing — *"the grounding unit
would have to become something like note title + heading, which is a provenance-model change, not a
loader change"* — was correct from the start. Start from §5, not from a cheaper idea.
