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

**The pedagogical argument was checked and does NOT hold as originally stated.** The intuition was
that mixing terms across decks is interleaved rather than blocked practice, so later retention and
transfer improve. `docs/literature/interleaving-and-spaced-practice.md` (18 Aug 2026) tested that
against the evidence and found it does not transfer to this case:

- Interleaving's mechanism requires the mixed items to be **confusable** (Rohrer 2012). Our terms
  are drawn from deliberately distinct weekly topics — cloud, blockchain, big data — which is the
  profile where the mechanism is *not* expected to apply.
- The one meta-analysis isolating material type (Brunmair & Richter 2019, 59 studies) found
  **word-based material is the single category where BLOCKING beat interleaving** (g = −0.39).
  That is our material type, and the finding runs opposite to the original rationale.

**What survives is the density argument and a spacing argument, not an interleaving one.** Allowing
a term to recur across separated boards is well supported by the distributed-practice literature
(Cepeda et al. 2006), and forcing boards to draw across decks keeps *earlier* sessions in
circulation instead of only the most recent — that is distributed practice across the course, which
is supported, rather than interleaving in the Rohrer/Bjork sense, which is not.

The paper must state this narrowly. Whether cross-topic term pooling constitutes helpful
interleaving is an open, testable question here — not an established result, and not a
justification.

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

- Existing rows keep `scope = 'source'` and their `source_id`. Pooled boards **replace** per-source
  boards in serving (user's call, §7), so the existing per-source rows are retired as `'superseded'`
  once a pooled board exists — retired, never deleted, the same posture as content items. The
  `scope` column stays regardless: retired per-source rows remain in the table and must still be
  distinguishable.
- Pooled rows are `scope = 'subject'`, `source_id null`.
- Dropping a `not null` rewrites no data and is reversible. It is the only non-additive step, and it
  loosens rather than tightens.
- A pairing constraint should enforce the invariant:
  `check ((scope = 'source') = (source_id is not null))`.

### 2.2 Board composition — THE REAL DESIGN QUESTION

Pooling ~200 terms does not mean one enormous board. It means choosing how many boards, and which
terms go in each. Options:

- **(a) Random sample, seeded.** Simple and reproducible. Nothing stops a board being 90% one deck.
- **(b) Enforced interleaving (DECIDED).** No single source contributes more than **30%** of a
  board's entries. This is the option that actually implements the pedagogy motivating the change —
  (a) can silently reproduce per-deck boards by chance.
- **(c) Curriculum-ordered.** Board N covers sessions 1..N. Rejects the interleaving premise; listed
  for completeness.

Decided: **(b)** at 30%, with every ratio below a named constant, not a magic number.

**The three constants interact, and they bind hard. See §7 for the arithmetic.** In short: a 30% cap
on a 20-term board means at most 6 entries per deck, which means **every board needs at least 4
distinct contributing decks**. The composition module must treat "not enough distinct decks" as a
first-class refusal, not an assertion failure — during a live course the pool grows one deck at a
time, so the early-term state is exactly the infeasible one.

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

## 6.1 RESOLVED 20 Aug 2026 — both fixed, deployed, and verified live

Both defects below are fixed (`c28d4e1`), deployed, and confirmed against the running function.
Live result: **3 boards** (18/18/19 entries), each spanning all 5 decks, all 54 usable terms in play,
cross-board sharing 3/4/3 within the cap of 4, all three servable, no entry missing a clue.

Three things worth carrying forward:

- **The two fixes pull against each other.** Retention preserves boards composed by an older, worse
  algorithm — they stay valid, so they are kept forever and the extra board never appears. Resolved
  here by a **one-time recomposition** while no students existed. After the pilot starts that option
  is gone: recomposing darkens crossword until the rebuild commits and changes every board id.
- **The repeat cap is enforced pre-attrition.** `MAX_REPEATS_PER_BOARD = 4` is 20% of a *full* 20-term
  board, but clue-mint attrition shrinks boards afterwards, so a board that ends at 18 entries with 4
  shared is at 22%. Small, and only fixable by re-checking after minting and dropping a shared entry —
  more machinery than 2 percentage points warrant. Recorded so the paper does not overclaim "≤20%".
- **A refusal can name the wrong cause.** A 16-term pool refuses with `insufficient-distinct-sources`
  when the real problem is too few terms. It refuses cleanly, which is what matters, but the message
  would mislead an instructor early in a course.

### The two defects, as found on 18 Aug 2026

**(a) Composition does not maximise board count.** With 54 usable terms across 5 decks the live run
produced **2 boards, not the 3 the constraints allow**. `partitionIntoBoards` draws fresh terms
before reusing any, so it spent 40 unique terms on 2 boards and left 14 — one short of the 16 a
third board needs. Allocating deliberately (16 unique + 4 repeats per board = 48 unique for 3
boards, against 54 available) would have fitted a third, using exactly the 20% repeat budget the
user approved.

Fresh-first is defensible — it minimises repetition, and the 20% figure is a ceiling rather than a
target. But it was specified as "maximise boards produced without violating any constraint", and it
does not. Decide which is wanted: fewer boards with less repetition, or more boards spending the
repeat budget. The effect shrinks proportionally as the pool grows but does not disappear.

**(b) Every rebuild churns every board id.** Board identity is derived from the item set, so a pool
that changes recomposes everything: the 18 Aug rebuild retired both live boards (`080ecd2d`,
`9acbcd74`) and minted two new ones. That is correct — boards are never updated in place, precisely
so positions cannot be rebound under events that already reference them — but the operational
consequence has not been designed for: **an instructor uploading a deck mid-week replaces every
crossword board in the course.** A student holding a board token for a board that has just been
retired is an untested path, and board tokens have a 30-minute TTL. Harmless now (no students), and
a live concern from the first pilot week. Worth resolving before mid-September.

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

- **Cross-deck ratio: no single source may supply more than 30% of a board** — 6 of 20. Confirmed
  18 Aug after the interleaving rationale failed review (§1); retained on spacing/coverage grounds,
  and to be described in the paper as a design choice, not a literature-derived threshold.
- **Pooled boards REPLACE per-source boards.** Existing per-source boards are retired as
  `'superseded'`, not served alongside.
- **Term repetition across boards: at most 20% — 4 of 20 entries per board.** Interpreted as: pick a
  random entry from any board and there is at most a 0.2 chance it also appears on another board.
  **If the intent was instead "≤20% of all placements across the whole set are repeats", the board
  ceilings below change — flag it and this section gets redone.**
- **The research-impact note in §5 does NOT go to the supervisor.** User's call, 18 Aug. §5 is
  retained as a record of the trade-off accepted, not as an open action.

### 7.1 The constants bind harder than they look

`20 terms/board`, `≤30% per deck`, `≤20% repeats` are not independent. Derived:

- 30% of 20 = **6 entries max per deck**, so a board needs **≥ ⌈20/6⌉ = 4 distinct decks**.
- 20% of 20 = **4 repeated entries max**, so each board needs **≥16 terms unique to it**.

Against the live pool (46 usable terms; BigData 17, Blockchain 14, Cloud 8, case 7,
Thoughtworks 0):

| Boards | Placements | Unique terms needed | Verdict |
|---|---|---|---|
| 1 | 20 | 16 | feasible |
| 2 | 40 | 32 | feasible |
| 3 | 60 | 48 | **infeasible** — 48 needed, 46 available |

**Two consequences to design for, not discover:**

1. **Zero slack on decks.** A board needs 4 contributing decks and exactly 4 exist, because
   Thoughtworks contributes 0 (scanned PDF). Every board must currently use all four. If any deck
   falls short, *no* board can be built. Fixing the Thoughtworks PDF is therefore not cosmetic — it
   is the difference between zero slack and some.
2. **Ceiling of 2 boards today**, missing the third by 2 terms.

Both ease at ~20 sessions (~180 usable terms → ~9 boards). But the early-course state is the
infeasible one, so the composition module must **refuse cleanly and report why** rather than
assert — the same failure posture that made the empty-crossword bug so hard to see.
