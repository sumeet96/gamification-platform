# Pooled (interleaved) crossword boards — scoped plan

**Status: PROPOSED, not approved. Nothing in here is built.**
Written 18 Aug 2026. Supersedes nothing until the `DECISIONS.md` entry in §6 is added.

## 1. Why

Crossword boards are currently scoped to one source PDF. `crossword_boards.source_id` is a
`not null` FK to `sources`, and `db/013` records the reasoning: a density spike measured 9–33
usable terms per deck versus ~125 per subject, and concluded the deck is the natural board unit
("a board never spans two subjects").

Two things have changed since that measurement.

**The density estimate was optimistic for this corpus.** Live term counts per deck, 18 Aug 2026:

| Deck | Live `term_definition` rows |
|---|---|
| Session 3 – BigData | 17 |
| Session 4 – Blockchain | 14 |
| Session 2 – Cloud | 8 |
| Session 7 – Thoughtworks | 8 |
| CB0257 (case) | 7 |

That is 7–17, sitting at the bottom of the measured range and below it. A board needs ≥6 entries to
commit at all, so the thinner decks yield a 6–7 word crossword. Across ~20 sessions that is ~20
anaemic boards, not 20 good ones.

**The pedagogical argument points the other way.** A board bound to one deck is a lookup exercise
against material the student has just read. Mixing terms across decks is interleaved rather than
blocked practice — the effect where practice performance gets *worse* and later retention and
transfer get *better*. For a revision game that is the desired trade.

> **Unverified.** The interleaving claim above is stated from general knowledge and has NO cited
> note in `docs/literature/` yet. It will end up as a design justification in the methods section,
> so it must be replaced by a cited note before it appears in the paper. See §7.

**Consistency argument.** `connection_groups` are already proposed from the whole subject's
candidate terms, not per source — verified 18 Aug 2026, when all 8 sources independently proposed
the identical group id `76532cf7c99c…`. The two board games currently disagree about what a board
is. Pooling crossword removes that inconsistency rather than creating one.

## 2. What changes

### 2.1 Schema (one migration, `db/029`)

```sql
alter table crossword_boards alter column source_id drop not null;
alter table crossword_boards add column if not exists scope text not null default 'source'
  check (scope in ('source', 'subject'));
```

- Existing rows keep `scope = 'source'` and their `source_id` — untouched, still valid.
- Pooled rows are `scope = 'subject'`, `source_id null`.
- Dropping a `not null` rewrites no data and is reversible. It is the only non-additive step, and it
  loosens rather than tightens.
- A pairing constraint should enforce the invariant:
  `check ((scope = 'source') = (source_id is not null))`.

### 2.2 Board composition — THE REAL DESIGN QUESTION

Pooling ~200 terms does not mean one enormous board. It means choosing how many boards, and which
terms go in each. Options:

- **(a) Random sample, seeded.** Simple and reproducible. Nothing stops a board being 90% one deck.
- **(b) Enforced interleaving (recommended).** Each board draws from ≥3 distinct sources, and no
  single source contributes more than ~40% of entries. This is the option that actually implements
  the pedagogy motivating the change — (a) can silently reproduce per-deck boards by chance.
- **(c) Curriculum-ordered.** Board N covers sessions 1..N. Rejects the interleaving premise; listed
  for completeness.

Recommendation: **(b)**, with the ratio as a named constant, not a magic number.

### 2.3 Compute function (`neon-functions/content-processor.ts`) — REQUIRES REDEPLOY

`buildCrosswordStage(sourceId, …)` selects `term_definition` rows for one source. Pooled mode widens
that query to the subject and keys the resulting board to the subject.

The trigger stays per-upload. Because board identity derives from the item set, every upload
rebuilding the subject board converges on the same id and reports `unchanged` — idempotent, and
exactly how Connections already behaves.

**This file is deployed separately to Neon.** Editing it without redeploying makes the repo disagree
with what is actually running. Redeploy is part of this package, not a follow-up.

### 2.4 Approval gating — this gets WORSE, and must be handled

Board routes exclude a **whole board** if any entry is unapproved or retired. That is already
biting: one retired item ("Industry 4.0") currently darkens the entire 17-entry crossword.

A pooled board draws from a much larger item set, so the probability it contains one bad item goes
**up**, and the blast radius of a single bad item grows from one deck to the whole game.

Two ways out:

- **Author pooled boards from approved items only.** This narrows the recorded decision "author
  boards permissively, gate at serve time". That decision's rationale was that authoring from
  approved items would mean a fresh upload produces nothing — but with a pool, a fresh upload does
  not need to produce a board immediately, because a pool already exists. The rationale is weaker in
  pooled mode, so narrowing it is defensible. **Recommended.**
- Keep permissive authoring and accept boards going dark. Cheaper, and strictly worse operationally.

## 3. What does NOT change

- Per-source boards remain supported (`scope = 'source'`). This is additive, not a replacement.
- Scoring, the time bonus, and the lever are untouched.
- `events` and its per-question grain are untouched.
- Connections and the pool games are untouched.

## 4. Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Gating blast radius (§2.4) | **High** | Author pooled boards from approved items only |
| Compute-function redeploy drift | Medium | Redeploy in the same session; verify against live |
| Reverses a measured decision | Medium | Superseding `DECISIONS.md` entry (§6) citing §1's numbers |
| Board difficulty varies per student | Medium | See §5 — needs the supervisor |
| Fate of the existing 17-entry board | Low | Keep as `scope='source'`; decide serving separately |

## 5. Research impact — needs the supervisor, not just the developer

Crossword carries the timed experimental dose, and its net score is already arm-confounded by
design, so primary outcomes must be timer-independent.

Pooled boards add a second source of between-student variation: different students may see different
boards of differing difficulty. That is tolerable if board assignment is randomised and recorded,
and corrosive if it is ad hoc. Before this ships, it must be possible to recover **which board** a
student played from `events`, so board can enter the analysis as a covariate.

This belongs in the same conversation as the still-undecided independent variable.

## 6. Work packages, in order

1. **Cited literature note** on interleaving vs blocked practice → `docs/literature/`. Blocks the
   `DECISIONS.md` entry, which should cite it rather than assert it.
2. **Superseding `DECISIONS.md` entry** — records that `db/013`'s per-deck ruling is narrowed, why
   (§1's numbers plus the cited note), and what is given up.
3. **`db/029` migration** (§2.1), read-only preflight against live Neon first.
4. **Board composition module** (§2.2 option b), pure and unit-tested, no DB.
5. **Compute-function change and redeploy** (§2.3).
6. **Gating decision implemented** (§2.4).
7. **Browser verification.** Non-negotiable: this project has shipped three packages that passed
   every static check while being broken, including a board that passed eleven live API checks while
   being unplayable.

Packages 1–2 are cheap and unblock the rest. Package 5 is the only one touching deployed
infrastructure.

## 7. Open questions for the user

**DECIDED 18 Aug 2026 (user):**

- **Gating: pooled boards author from APPROVED items only.** §2.4's recommended option. Costs
  nothing today — all 54 live `term_definition` rows are already approved; the binding constraint is
  page provenance, not approval.
- **Board size: maximum 20 terms per crossword.**

**Pool size as of 18 Aug 2026:** 56 term rows / 54 live / 54 approved / **46 usable** (approved,
live, and carrying a `page`). Per deck: BigData 17, Blockchain 14, Cloud 8, case 7, Thoughtworks 0
(scanned PDF, see §4). At 20 terms per board that is **2 full boards today**, and roughly 9 for a
20-session course if the ~9-usable-terms-per-deck rate holds.

**STILL OPEN:**

1. **Interleaving ratio.** Board size is settled at 20, but not the mix. Option (b) proposed no
   single deck exceeding ~40% of a board — that is 8 of 20. Feasible today (BigData, the largest
   contributor, is 17 of 46 ≈ 37%) but it would bind immediately. Confirm 40%, or pick another
   number.
2. **Do per-source boards keep being served alongside pooled ones, or do pooled boards replace
   them?** Affects the fate of the existing 17-entry board.
3. **May a term appear on more than one board?** With no reuse, 46 usable terms is a hard ceiling of
   2 boards. With reuse, board count is a free parameter. This is a pedagogy call (repetition across
   boards is itself spaced practice), not a technical one.
4. **Does §5's research impact go to Prof. Singh with the between-arm brief, or separately?**
