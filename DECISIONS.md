# Decisions

Settled rulings that should not be re-litigated. **Append-only.** An entry here does not change
status — if a decision is reversed, add a new entry that supersedes the old one and leave the old
one in place with a pointer. The reasoning is the point: without it, a later agent "improves" the
code by reversing a deliberate choice.

**Boundary against `docs/PROJECT_MAP.md` §2.** That section is a *status* ledger — built, specced,
deferred, unknown, assumed, broken — and it changes weekly. This file is *why*, and it does not
change. §2 links here for rationale; this file does not restate status. Do not let them become two
competing decision logs.

**Sourcing rule.** Anything attributed to the supervisor cites a transcript in `docs/meeting/`.
Five drifts were found on 30 Jul 2026 by re-reading one, which is why the rule exists. A decision
reported second-hand is marked as reported, not settled.

---

## Product and research design

**Dashboard is the spine; the quiz is one tile.** 27 Jul 2026, `docs/meeting/Jul 27 at 3-39 PM.txt`
— "You need to have a dashboard kind of a thing where quiz is one part of it... start with the
dashboard". The supervisor's first instruction. Shipped 31 Jul as package D1.

**Structural gamification, not content gamification.** 4 Aug 2026,
`docs/meeting/Aug 4 at 3-31 PM.txt`. Content gamification builds the game around one scenario and
has "better impact the research", but "cannot be generalized". Ruling: "for our project… let's keep
a little broader so that it can be applied." **A deliberate trade of research impact for
generalizability.** Operationally: ingestion → `content_items` → game is one pipeline and only the
front end differs per game. A game that only works for one topic is out of scope by this rule.

**Points are fixed within a game and vary across games and difficulty.** Corrected 30 Jul 2026
against the transcript; "+20/−10 everywhere" was a misreading. The spread is the mechanic, not a
defect. Values remain placeholders pending sign-off.

**Cohort is 60–120 students, not ~20.** Corrects a figure that had propagated into `PROJECT_MAP`
and the literature notes. Response-budget figures derived from ~20 students are wrong by 3–6×.

**XP and leaderboards are outputs, never inputs.** XP must never feed back into item selection —
that recreates the cross-game conflation the per-round difficulty reset exists to avoid. Any
motivational overlay must be **identical across every experimental arm**, or it is a confound
rather than a constant. Decided by the user; not yet discussed with the supervisor.

> **SCOPED 31 Aug 2026 to *unrandomised* overlays** by "The experimental design is a 2×2 factorial"
> below. The rule guards against an overlay that varies between arms for reasons the study did not
> choose. An overlay that is *itself* independently randomised — Factor B, social comparison — is
> the opposite case: orthogonality is what the factorial buys, and the interaction is modelled
> rather than left to contaminate. Read that entry before concluding a leaderboard is forbidden.

## Adaptivity and levers

**Both levers must never be active at once, enforced structurally.** Games consume `resolveLever()`
from `lib/game/engine.ts` and never branch on `config.lever` themselves. This makes
both-levers-at-once one tested function instead of ~25 scattered branches.

**`'none'` is an inert case INSIDE that chokepoint, never a branch around it.** 7 Aug 2026,
package A5. A lever-less game is the tempting exception and must not become one. `Mode` widened to
carry `'none'` too — the alternative was writing a bogus `'normal'` into the research log.

**Adaptive difficulty moves only after two consecutive same-direction answers, and resets every
round.** Both deliberate. Two-in-a-row damps single-question noise; carrying difficulty across
rounds would imply one global student level, conflating several games' performance into one number.

**Do not delete the adaptive machinery.** The standing "delete obsoleted machinery" convention was
written for code that never changed an outcome. This is working, tested capability the supervisor
may want back once difficulty tagging is easier. `nextDifficulty`, the adaptive branch of
`resolveLever()`/`advanceLeverState()`, and the difficulty ranking in `lib/games/item-select.ts`
stay, parked behind the registry flag, until the drop is confirmed in writing.

**`terminal_reason` excludes `'timeout'`.** 7 Aug 2026. A future lever for a partition game may not
be a clock at all — tile count, mistake budget, and one-away feedback are the live candidates.
Adding the value now would bake in a mechanic nobody has chosen. Widening the CHECK later is a
drop-and-re-add, not a destructive change.

## Difficulty

**Difficulty is empirical, never asserted.** Cognitive level (recall / apply / discriminate /
deduce / transfer) is a generation control stored separately — it is *not* a hardness ordering.

**Do not ask a model how hard an item is; make it attempt the item and measure failure.** The
simulated score lives in `content_items.simulated_p` and must **never** be written to
`empirical_p`, which is reserved for observed human facility. Full method and its corrections:
`docs/experiments/2026-08-02_term-item-calibration.md`.

**Difficulty stays at five levels.** At n=30 simulated students the standard error on a success
rate is ~0.09, so ten bands would be about one standard error wide — false precision. Ties share a
band; do not bin by rank position.

**One simulator is one measurement, not a result.** Any difficulty claim names its simulator, and
anything load-bearing is replicated on a second.

## Games

**Game 4 is Connections, not crossword.** 6 Aug 2026 by five-model RFC
(`docs/architecture/game4-rfc-prompt.md`); shipped 7 Aug as package A5 (`HANDOFF.md` §20). Carry
the caveat: the brief listed crossword's open problems against Connections' settled advantages, so
the framing favoured the outcome. **Unreconciled** — the supervisor steered toward crossword on
4 Aug and has not been told.

**Crossword reopened as a sixth tile, 7 Aug 2026 — Connections is NOT being unwound.** The RFC's
sharpest open objection (crossing density, §7.1: "is a crossword meaningfully different from
fill-in-the-blanks arranged decoratively?") is spike-verified false: `scripts/spike-crossword-
density.mjs` against the live bank clears the RFC's own <25% freeform-generator floor at every
scale tested — 46.5% on the full bank, 43.5%/44.6% at realistic single-deck board scale. Full
record: `docs/architecture/games-and-content-findings.md`. Scope, per the user: crossword ships
**alongside** Connections as a new `GAME_REGISTRY` entry; A5 stays shipped as-is, no rollback.
This resolves ONE objection, not the whole RFC — mobile viewport, difficulty without an MCQ
rendering, and lever/time-pressure compatibility (§5.2–§5.4, §6 finding 5) are still open and
gate the actual build. **Still unreconciled**: the supervisor has still not been told about the
4 Aug divergence; a density spike makes reopening crossword more defensible, it does not
substitute for that conversation.

**Crossword's lever, 7 Aug 2026: `lever: 'both'`, declared but unconsumed until designed** — not
`'none'` like Connections, chosen by the user specifically to keep crossword eligible as a future
study arm once the between-arm contrast (the standing top blocker) is resolved. Consequence that
must hold: **the crossword `GAME_REGISTRY` entry must ship `enabled: false` until it genuinely
consumes `resolveLever()`** — declaring `'both'` without acting on it would log events claiming a
lever was active when nothing enforced it, the same class of defect as a client-supplied score.
Full reasoning: `docs/architecture/games-and-content-findings.md`.

**Crossword's scoring economics, 7 Aug 2026: DESIGNED, not just placeholder numbers** — closes
`game4-rfc-prompt.md` §5, open since the RFC picked Connections before any model answered it for
crossword. User's explicit design, implemented in `lib/games/crossword.ts` / `GridPoints` in
`lib/games/registry.ts`: +10 per correct entry, -5 per wrong (fully-filled-but-incorrect) entry, 0
for not-attempted, +25 clean-board bonus gated on zero wrong AND zero not-attempted (not just zero
wrong), a consumable check budget of `floor(entryCount / 3)` that costs nothing to spend and pays
+2 per unused check, linear (spending 1 of 3 still pays for the other 2). No floor penalty needed —
`perWrong < 0 = notAttempted's 0 < perEntry` already makes blind guessing strictly worse than a
blank, for free. An entry grades only when **every** cell is filled — a down entry left partially
filled as spillover from crossing across answers is `not_attempted`, never `wrong`, closing the
coupling concern for that case. **Accepted, not fixed:** two crossing entries that are both fully
filled and share a wrong letter at the intersection can both grade wrong off one mistake — a real
double-bill, deliberately left as-is (see `gradeEntry`'s docstring in `lib/games/crossword.ts`).
This is scoring/economics only — no routes, API, or UI exist yet to call it.

**Crossword's lever, 8 Aug 2026 — SUPERSEDES the 7 Aug entry above: `lever: 'time'`, not `'both'`.**
The difficulty half of `'both'` is dropped, not deferred: a pre-authored fixed grid has no
difficulty knob to turn without *asserting* a difficulty level, and `AGENTS.md` states "Difficulty
is empirical, never asserted." The user's own framing: we cannot reliably calibrate difficulty even
for MCQs — the term-item calibration experiment (`docs/experiments/2026-08-02_term-item-
calibration.md`) exists precisely because that is hard — so asserting it for a crossword grid is
worse, not better. Two alternatives were considered and rejected before landing on time-only: (a)
modulating the **check budget** as an adaptive-scaffolding lever — rejected because it is a
different construct from the quiz's item-difficulty ramp, so pooling both under one "adaptive" arm
would mean the arm no longer names a single manipulation, a construct-validity problem, not just an
implementation inconvenience; (b) authoring difficulty-tiered boards — blocked, only one board
exists and boards carry no difficulty attribute to tier by. In-repo precedent: Wordle was refused a
lever on purely structural grounds (one board/day means the lever would fire 24h apart, not
adaptivity) — this is the same discipline applied to crossword's difficulty half, not a new rule.
`LeverSupport` (`lib/games/registry.ts`) was widened from `'both' | 'none'` to admit `'time'`,
since the type previously had no way to express "eligible for the time arm only."

Time lever design: a count-up clock that never terminates the board (`terminal_reason` still needs
no `'timeout'`, consistent with the entry below), and a time bonus that pays in full inside a
window then decays linearly to zero. Elapsed time is server-authoritative, derived from the oldest
uncompleted `board_served` row within the token TTL, never from the client-reported
`time_taken_ms` (kept, logged separately, for research comparison only — never scored). The
full-bonus window is snapshotted onto the `board_token_issued` row at serve time so the displayed
and scored windows cannot drift apart. Lever state is reconstructed server-side from the student's
last 10 crossword `board_complete` rows, so adaptation survives across sessions with no new state
table. Both `checkBonus` and `timeBonus` are now scaled by fraction-correct — closes a scoring
exploit a review pass found, where an instant empty submission previously paid +34 (14 unused-check
points plus a full 20 time bonus) and was farmable every few seconds; it now scores 0. Two additive
migrations applied live to Neon this session: `db/015_add_crossword_time_lever.sql` (adds
`events.server_time_taken_ms`) and `db/016_add_events_question_id_index.sql` (adds
`events_question_id_idx`). Crossword's `GAME_REGISTRY` entry is now `enabled: true`.

**Crossword's `check` is two-tier, 9 Aug 2026.** Checks **1-3 are soft**: a per-cell correct/wrong
mask with **no letters revealed at all**, and **no penalty** — the entry is not flagged, so the
student fixes it themselves and can still score full credit. Checks **4-6 are hard**: the correct
letter is revealed for every wrong cell and the entry is **permanently forced to grade wrong**. The
7th check is rejected. The budget is now **flat (3 + 3)**, replacing the derived
`floor(entryCount / 3)`. `perUnusedCheck` rose from 2 to **5**, paid only on unused **soft** checks
(max +15), because a hard check already pays for itself via the wrong-flag.

What was tried and rejected on the way, so nobody reopens it: **always auto-correcting every wrong
letter** was built end to end, then rejected — the user judged it too harsh (a one-letter slip and
total gibberish both scored −5), and two independent review passes found **three separate
answer-key extraction paths**, because a check that returns letters is an answer-key oracle bounded
only by budget accounting. Never committed. **Near-miss-only auto-correction** (correct only if most
letters were already right) was considered, not chosen. **Unlimited hard checks** were rejected:
revealed letters land in shared cells, so crossing entries would complete for free. **Poisoning
crossing entries** that inherit a revealed letter was considered, made unnecessary by capping hard
checks at 3.

**The scoping trade is deliberate: check budget and forced-wrong flags are scoped to the current
board serve, not the token TTL.** TTL-wide scoping was introduced earlier to seal a
complete-and-reserve exploit, but it broke the "keep going → next round" loop two ways: round 2's
first check was labelled free by the UI while the server spent a hard one, and an entry
hard-checked in round 1 stayed force-flagged wrong in round 2, costing a flawless round its accrual
and perfect bonus. Under two tiers a reset cycle now yields at most **3 entries** and costs a
completed round of negative points, so per-serve is the right trade. **The residual — that repeated
cycles could eventually extract the board — is bounded by there being only ONE authored board, an
existing content blocker, not a scoring hole.** Stated plainly so a future session doesn't mistake it
for an oversight.

Hardening built alongside this, all still in force: `round`/`time_taken_ms` validated as safe int32s;
answer letters emitted **only** after the `check_spent` insert is confirmed committed (fail closed);
a per-nonce `(question_id, check_ordinal)` unique index making the INSERT itself the lock. Migrations
applied live to Neon, all additive: `db/017` (corrected-cell logging), `db/018` (check ordinal +
unique index), `db/019` (`check_tier`).

**Wordle, Strands and the NYT Mini are dead, not deferred.** The corpus has a measured 9-cell floor
in canonical form (136 domain strings, none ≤8 cells) and short terms cannot be prompted into
existence. Independently corroborated by the supervisor on 4 Aug from domain knowledge.

**Spelling Bee and Letter Boxed are disqualified for having no clue channel** — there is nowhere to
put a definition, so the valid answer set is decided by letter combinatorics and the game cannot
carry curriculum. Not a pool-size problem; more decks do not fix it.

**Never render generated `distractors` as board tiles.** They are fabricated strings, and a tile
carries an implicit assertion that it names a real concept — so a student who correctly sorts a
fabricated term learns it as real. Use them offline as a confusability signal only.

**Crossword fragment collisions may be resolved automatically, 17 Aug 2026 — SUPERSEDES the 7 Aug
ruling recorded at `scripts/author-crossword-boards.mjs:23-27` ("FULLY human-reviewed… No
algorithmic tie-break, ever").** A collision is one grid fragment claimed by several terms —
`ANALYTICS` by Descriptive/Diagnostic/Predictive/Prescriptive, `CENTRALITY` by three. The 7 Aug rule
made board authoring un-runnable without a human, which is incompatible with the 17 Aug decision
that one upload must produce every tile.

The policy: **take the first claimant not already placed on this board; if every claimant is
already placed, drop the fragment.** It composes two mechanisms the script already had — the
winner-not-already-placed check (`:249-254`) and the drop-to-`excluded` path (`:228-239`) — so it
adds a *selection* rule where only *validation* existed. It is deterministic: claimants come from a
query ordered by id and placement is seeded (`crossword-plan.mjs:158`), so identical input yields an
identical board.

What preserves the intent of the old rule: the CLI keeps its full human review path behind
`--auto-resolve` (**default off**, mutually exclusive with `--review-file`), and every auto-chosen
entry is tagged `resolution: 'auto-first-claimant'` so a machine's choice is visible in the artifact
and in `games_report` rather than indistinguishable from a human's.

What is genuinely given up, and accepted: claimant order is arbitrary with respect to pedagogy. The
term that wins `ANALYTICS` is not the most important one, merely the first unplaced one. A losing
term keeps no entry unless another of its fragments was placed. This was judged acceptable because a
crossword entry is a retrieval cue, not a curriculum ranking.

**Connections groups are proposed from `content_items`, not from the PDF, 17 Aug 2026.** The earlier
harvest spike (`scripts/spike-connections-harvest.mjs`) read the deck and invented groups; roughly
half its output failed in three classes (`docs/architecture/games-and-content-findings.md:242-253`):
rhetorical bullet lists, company-specific lists, and mutual-exclusivity violations.

Two of those three are *strings that are not terms*, and every tile must resolve by exact
`lower(trim(term))` against a live `term_definition` row anyway. So proposing from the existing term
list — and having the model return **indices into that list** rather than free text — makes both
failure classes impossible **by construction** rather than catching them with a validator. Only
mutual exclusivity survives, and it gets structural checks (substring containment, and one member's
term appearing in another member's clue — a signal available only because rows carry clues).

Deliberately NOT implemented: shared-head-noun rejection. It would reject exactly the good
taxonomies — Descriptive/Diagnostic/Predictive/Prescriptive Analytics share a head noun and are
correct siblings.

**Serving is gated on approval, 17 Aug 2026.** Until now no serve route filtered `reviewed_at`;
approving an item changed only what the instructor saw in their queue, and unreviewed content
reached students. That was tolerable while uploads were reviewed by hand and is not once uploads
auto-build every tile. Pool routes filter at row level; **board routes filter at board level** — a
board with any unapproved tile is never selected — because both board games carry cardinality
invariants (crossword compares live rows to placed count, Connections requires exactly 16) that a
row-level filter turns into a 500. Boards are authored permissively and gated at serve time, not
authored from approved items only, because approval can be withdrawn *after* a board is written.

**Crossword boards are pooled across decks, not scoped to one, 18 Aug 2026 — PROPOSED, build not
started.** Narrows `db/013`'s "the deck is the board unit" ruling and the "realistic single-deck
board scale" framing in the 7 Aug density entry above. Plan: `docs/architecture/pooled-crossword-
boards.md`.

**The justification is density and spacing — explicitly NOT interleaving.** `db/013` scoped boards
per deck on a spike measuring 9–33 usable terms per deck; the live corpus runs **7–17** (BigData 17,
Blockchain 14, Cloud 8, case 7, Thoughtworks 0) against a 6-entry floor, so the thin decks yield
6–7 word crosswords and ~20 sessions would produce ~20 anaemic boards. That is the load-bearing
reason.

The original pedagogical rationale — that cross-deck mixing is beneficial interleaved practice —
**was checked and does not hold here**, and this entry records that rather than burying it:
`docs/literature/interleaving-and-spaced-practice.md` finds interleaving's mechanism needs the mixed
items to be *confusable* (Rohrer 2012), while our terms are chosen to be topically distinct; and the
one meta-analysis isolating material type (Brunmair & Richter 2019) found **word-based material is
the one category where blocking BEAT interleaving**. What survives is spacing: term recurrence
across separated boards is well supported (Cepeda et al. 2006), and forcing boards to span decks
keeps earlier sessions in circulation. **The paper must claim spacing, not interleaving.**

User's constants, 18 Aug: 20 terms per board; ≤30% from any one deck; ≤20% of a board's entries
repeated from another board; pooled boards **replace** per-source boards (existing ones retired as
`'superseded'`). The 20% and 30% figures are project design choices, not literature-derived
thresholds, and must be described that way. **Consequence worked out and not to be rediscovered at
build time:** ≤30% of 20 means ≤6 per deck, so a board needs ≥4 contributing decks — exactly 4
exist today, so there is zero slack, and the composition module must refuse cleanly rather than
assert when supply is short. Today's ceiling is 2 boards; a third needs 48 unique terms against 46
available.

**The 30% cross-deck cap is KEPT, 18 Aug 2026 (user), on the replacement justification.** Its
original rationale — interleaving — did not survive review, and rather than drop the constraint the
user retained it on the spacing/coverage ground that survives: forcing a board to span decks keeps
earlier sessions in circulation instead of only the most recent. What is given up by keeping it:
the constraint is what creates the zero-slack problem (≥4 contributing decks per board), and for
word-based material the evidence mildly favours topical coherence, so this is a deliberate choice
against a weak contrary signal rather than a neutral one. Describe it in the paper as a design
choice, never as literature-derived.

**Pooled boards are authored from APPROVED items only, 18 Aug 2026** — narrows "boards are authored
permissively and gated at serve time" directly above, for the pooled path only. That rule's stated
rationale was that authoring from approved items would mean a fresh upload produces nothing; with a
pool, a fresh upload need not produce a board immediately because a pool already exists, so the
rationale does not carry over. The motivating risk is blast radius: whole-board gating means one
unapproved item darkens an entire board, and a pooled board drawn from the whole corpus is more
likely to contain one than a single-deck board is. Costs nothing today — all 54 live
`term_definition` rows are already approved.

## Data and infrastructure

**Scoring inputs are derived server-side, never read from the request body.** 7 Aug 2026. Gating a
penalty on a client-supplied field turned it into a scoring input a client could lie about. General
form: when a fix makes a field load-bearing, re-ask where that field comes from.

**Config carries `ownerGameId`, and the guard is central.** `getConfig()`/`configBelongsTo()` in
`lib/game/game-context.tsx`, not per-game — a per-game guard is the shape that let match
reintroduce the abandoned-round bug two days after the quiz fixed it.

**Content items are retired, never deleted.** `events` is append-only research data with a foreign
key into `content_items`; a hard delete would be blocked or would cascade through it. `retired_at`
and `retired_reason` are a matched pair on a CHECK allowlist, not free text, so the methods section
can `group by` it.

**Migrations are additive only, and applied against live Neon after a read-only preflight.**

**Ollama is local-only and used for difficulty simulation, never content generation.** Three
reasons in order: reproducibility (a hosted model can change mid-pilot and silently shift the
instrument), course material never leaves the machine, and the selection criterion is
discrimination rather than raw capability. Detail:
`docs/architecture/local-models-and-ingestion.md`.

**Input is PDF; LibreOffice is out of the pipeline.** Supervisors export PDFs from PowerPoint
themselves.

**All LLM calls go through one provider-agnostic adapter** (`scripts/lib/llm-client.mjs`). A
provider outage is then a flag change, not a rewrite — which is exactly what happened when Gemini
credits ran out on 31 Jul. **Hard rule: student-derived data never goes to Chinese-hosted
endpoints.**

**No external test framework.** `npm test` runs `node --test tests/*.test.ts`. Do not add vitest or
jest.

## The experimental contrast (15 Aug 2026)

**The between-arm contrast is a TIME DOSE, not timer-vs-no-timer.** Every student gets a countdown;
the arms differ only in how much time. `time-tight` is exactly the pre-existing behaviour,
`time-generous` is a clean **2× dilation** — base, minimum and step all scaled together, so both arms
reach their floor after the same number of consecutive correct answers and the *only* difference is
absolute time. Scaling base and minimum but not step was rejected: it would confound dose with the
rate of tightening, and the paper could not then call this a single-factor manipulation.
Item 10/5/2 → 20/10/4 s; board 90/45/15 → 180/90/30; grid 360/180/30 → 720/360/60.
**Why not a no-timer control:** differential attrition. If the control arm is less engaging its
students play less and drop out, so the arms end up differing in *who remained* — self-fulfilling and
unfixable at analysis time. Both arms being timed keeps that risk symmetric.
**SUPERSEDED 31 Aug 2026** by "The experimental design is a 2×2 factorial" below. The reasoning above
was sound while the timer was the ONLY lever; it is not once a second, orthogonal lever exists. Read
that entry before acting on this paragraph.

**Arm assignment is server-side, once, at signup, and lives on `course_enrollments`.** Drawn with
`crypto.randomInt` (`lib/game/experimental-arm.server.ts`), written in the same CTE as the student
row so it is both-or-neither, never re-drawn, and never influenced by anything in the request body.
It is per-*enrollment*, not per-student, which is what "randomise at student level, within section"
needs and lets one student carry different arms in different courses. `db/024` widens the CHECK.
**Superseded:** students previously chose their own lever per round in client state, so there was no
assignment at all and `experimental_arm` was a hardcoded `'none'` that nothing ever read.

**An unassigned student plays inert and is logged as such.** A null arm — no enrollment, a legacy
`'none'` row, or a lookup failure — resolves to `lever: 'none'`, which `resolveLever` already makes
inert. They are never silently seated in a live arm, and never locked out of the app. This is what
makes them cleanly excludable at analysis instead of quietly polluting the tight arm.

**`lever` and `time_limit` in `events` are derived server-side, never read from the request body.**
Two independent adversarial reviews found all three round-based routes trusting the client. Because
`GameConfig` rehydrates from `sessionStorage` and `configBelongsTo` only checks `ownerGameId`, a
devtools edit could claim `lever:'time'` with an inflated dose and have both logged as the student's
arm. Arm membership is exactly the class of field this project never takes from a client — a
spoofable arm makes the contrast unusable no matter how sound the randomisation is.
`lib/game/round-lever.ts` reconstructs the round's streak by replaying that round's own `events`,
failing open to the *slower* window so a lost lookup can never hand out time the student did not earn.

**The adaptive-difficulty lever is removed from the UI but its engine code stays.** It had nothing to
adapt on — `difficulty` is null across the live bank and `empirical_p` is zero — so it would have been
inert as well as unassigned. `resolveLever`'s `'adaptive'` branch and `LeverSupport`'s `'both'` remain
so a later term can run a genuine adaptive study once calibration exists. This does not reverse the
"parked deliberately, not dead" ruling; it removes the student-facing affordance only.

**Crossword's time bonus is arm-confounded, and that is accepted.** `timeBonusFor` pays the full
bonus whenever elapsed is inside the window, so a generous student can earn ~19 more points per board
for identical play. It cannot be fixed without removing the manipulation: crossword's clock counts up
and never terminates, so the window's *only* effect is bonus decay — making the bonus dose-independent
would drop crossword out of the contrast entirely, like Connections. **The analysis plan must state
that raw crossword net is not comparable between arms**, and compare on timer-independent outcomes
(accuracy, boards completed, persistence, return sessions).

**Not yet approved by Prof. Singh.** This design was settled with the user, not the supervisor, and
`docs/CURRENT_STATE.md` records the assignment question as his call. Nothing is deployed. The brief
must reach him before any real student signs up, because assignment is one-shot and irreversible.

**The first deployment is a demo, and an isolated Neon project is a hard prerequisite for real
student data.** 14 Aug 2026. The deployment being stood up now is a prototype for demonstration; it
will not see real students, so it runs against the existing development database rather than the
separate project `docs/CURRENT_STATE.md` specifies. That is a deliberate deferral of the isolation
work, not a decision that isolation is unnecessary — the separate project earns its cost when the
data becomes research data. **Before any real cohort touches the artifact:** create the isolated
project, apply `db/001`–`db/023` in order after a read-only preflight, issue a fresh
`SESSION_SECRET` distinct from the dev one, and repoint `DATABASE_URL`. Deploying a cohort against
the dev database would put the "research data was isolated" claim beyond reach retroactively, since
no later cleanup can prove which rows came from where.

**Retiring the bank for the demo uses its own reason, `pre-pilot-reset`, not `superseded`.**
14 Aug 2026. The active content bank was cleared before the demo deployment so it could be re-seeded
through the instructor review UI. `superseded` is a per-item editorial judgement meaning a specific
row was replaced; a bulk infrastructure clear is a different event that nobody assessed row by row.
Folding one into the other would inflate the `group by retired_reason` count the methods section
depends on and destroy the distinction between "judged unfit" and "started over" — which is the
reason the column is an allowlist rather than free text at all (`db/010`). Added by `db/023`.

**There are two Neon projects, and `.env.local` points at the newer one.** 14 Aug 2026. A preflight
found the connected database holding 35 content items (22 active, all `kind = 'mcq'`), zero
`term_definition` rows, zero students and zero events — irreconcilable with the 192 items and test
event rows the docs describe. Resolved via `neonctl projects list`:

| Project | Id | Region | Created | Default branch |
|---|---|---|---|---|
| `Gamification-pilot` | `withered-lab-66603855` | **aws-us-east-2** | 12 Aug 2026 | `main` — `br-royal-tooth-ax4t6wic`, ready |
| `Gamification` | `ancient-brook-62806105` | **aws-ap-southeast-1** | 28 Jul 2026 | `production` — `br-late-paper-az11zt75`, **archived** |

`.env.location` resolves to `ep-flat-base-axz2j4d8-pooler.c-4.us-east-2.aws.neon.tech`, i.e.
`Gamification-pilot`, created during the 12 Aug session. The branch id matches the compute-function
URL that was hardcoded in the deleted `trigger.ts`. **Nothing was deleted and the never-delete rule
was not breached** — all the historical data (192 items, calibration work, students, events) is in
`ancient-brook-62806105`, whose only branch is now archived. Every item count written in the docs
before 14 Aug describes that project, not the one the app connects to.

**`Gamification-pilot` was created deliberately by the user**, to separate pilot work from the
original `Gamification` project. **It is the baseline environment for the pilot, not the pilot
database itself** — the demo deployment targets it, and it is the right target for that. The clean
research database is still to be created, and the `db/001`–`db/023` in order + read-only preflight +
fresh `SESSION_SECRET` procedure applies to *that* one, before a real cohort.

**The region is the open item.** `Gamification-pilot` sits in **aws-us-east-2 (Ohio)**; the original
project was **aws-ap-southeast-1 (Singapore)**. For a cohort in India, Ohio costs roughly a 200 ms
round-trip on every request, and the experimental manipulation is *time pressure* — network latency
lands directly inside measured response times and eats into per-item countdowns, systematically and
in one direction. Harmless for a baseline environment. **Provision the actual pilot database in
ap-southeast-1**, and treat any latency figure collected on us-east-2 as unusable for the paper.

## Anti-abuse keys: never trust a client-controlled value (22 Aug 2026)

**A dedupe or anti-abuse key must never be derived from a value the client can rotate, forge, or
withhold.** Four designs for the answer-scoring hole were rejected in one session, and every one
failed for this same reason wearing a different disguise:

| Attempt | Key it trusted | How it broke |
|---|---|---|
| 1 | client `session_id` + client `round` | rotate either → unlimited re-scoring |
| 2 | signed round token | omit the token → server minted a fresh sitting on demand |
| 3 | server ordinal over the actor's whole commit stream | a filler request moved the ordinal between two duplicate submits |
| 4 | per-request token nonce, superseded by `(student_id, session_id)` | rotate `session_id` → unlimited concurrently-valid nonces |

**The pattern that works already existed in this repo and should be copied rather than re-derived.**
`resolveCrosswordServeAnchor` (`lib/games/crossword-serve-anchor.ts:337-352`) resolves the scoring
nonce from `(student_id, board_id)` with **no `session_id` in the WHERE clause**, so rotation buys
nothing. Crossword is the only tile that was never re-scorable by rotation; connections and match
write `tokenPayload.nonce` instead and are (`app/api/connections/submit/route.ts:571`,
`app/api/match/submit/route.ts:393`).

Two corollaries, both learned expensively:

- **Put the exclusion on the serve path, not the commit path.** An over-strict commit guard destroys
  an event row — the deliverable. An over-strict serve guard just picks a different item. This is the
  seventh instance of the over-rejecting-guard failure and the first statement of where the guard
  belongs.
- **`student_id` from the signed session cookie is the only identity that cannot be rotated.**
  Anything keyed on it survives; anything keyed beside it inherits the weaker component.

## Design review is a gate, not an option (22 Aug 2026)

**Adversarially review the DESIGN before dispatching a builder.** The three reworks above each cost a
full build cycle (~850k subagent tokens across three builders) to discover a flaw that was present in
the design document and would have been visible to a read-only reviewer in minutes. The pipeline is
now:

**survey → design → design review → build → code review (two model families) → browser verification.**

**The survey step is mandatory and comes first**: before designing anything, scout the repo for a
working solution to the same problem. Crossword had already solved this one; that scout was run after
three failures instead of before the first. `AGENTS.md`'s "do not re-derive facts the repo already
records" applies to security patterns, not just to documented facts.

## The experimental design is a 2×2 factorial (31 Aug 2026)

**Two switches, independently randomised per enrollment, fixed for that student all term.** Factor A
is the timer: on or off. Factor B is social comparison: a ranked standing shown, or not. Every
student gets the games and the points. Four cells of roughly 27.

To estimate the timer effect, compare all 55 timer students against all 55 untimed ones — the
leaderboard is spread evenly across both, so it cancels. Same for the leaderboard, comparing columns.
Every student contributes to both comparisons, which is what makes a cohort of 110 yield two
questions instead of one.

**Why the single time-dose contrast was abandoned.** At ~55/arm the minimum detectable effect on a
test score is d ≈ 0.53 (Cohen conventions). Sailer & Homner (2020) report gamification at 0.49
cognitive / 0.36 motivational / 0.25 behavioural — all below that line, and all for
gamification-versus-nothing, a blunter contrast than a dose difference. A single dose contrast would
have produced a null nobody could interpret. Adding the pre-test as an ANCOVA covariate brings the
MDE to ≈ 0.38 at r = 0.7, and the factorial then spends that power on two questions rather than one.
Full working and citations: `docs/literature/2026-08-31_*.md` (five notes).

**SUPERSEDES the no-timer ruling above.** Factor A is now presence/absence, not dose. The
differential-attrition objection was correct when the timer was the only lever — the untimed arm
would have been the boring arm. It no longer is: untimed students still earn points and half of them
also carry the leaderboard, so the plainest cell is one of four rather than half the study. The risk
is not dismissed, it is *reclassified*: persistence is itself a primary outcome, so differential
drop-off is a finding to report rather than only a threat to control. The consequence is that the
**test-score comparison carries an explicit attrition caveat and the persistence comparison does
not**, and attrition must be checked by cell before any outcome analysis is trusted.

**SUPERSEDES "any motivational overlay must be identical across every experimental arm"**
(`HANDOFF.md`, 4 Aug). That rule is correct for an *unrandomised* overlay: a leaderboard that
happened to vary with the time arm would be perfectly correlated with it and inseparable. It does not
apply to an overlay that is *itself independently randomised* — orthogonality is exactly what a
factorial buys, and the interaction is modelled rather than left to contaminate. The old rule is
hereby scoped to unrandomised overlays.

**Section is never the treatment.** There are two sections of ~55. Assigning a condition to a section
would make section and treatment inseparable: every timer student would also be a Section A student,
and no analysis could separate the treatment from the room, the hour, or who chose that slot. This is
a two-cluster cluster-randomised design, which the literature treats as not estimable rather than
merely underpowered — zero degrees of freedom for the cluster term regardless of students per section
(Jamshidi-Naeini et al., 2023). Randomisation is per student, balanced within section, with section
kept in the analysis model.

**The comparison set is stratified by time arm.** A student is ranked only against classmates on the
same timer setting. Accuracy is mechanically depressed by a clock, so ranking everyone together would
make the *stimulus a student receives* a function of their time arm — the factors would be
independent at assignment and correlated at delivery, which destroys the interaction. This is
invisible in the code once chosen, which is why it is recorded here.

**The interaction is exploratory, and is pre-registered as such.** Main effects use the full cohort;
the interaction rests on ~27 per cell and is not adequately powered. It may be reported, never
claimed.

**Delivery is in two phases, and the second has a drop-dead date.** The randomisation ships before
the first real student signup, because assignment is one-shot and irreversible. The exposure — the
standings themselves — ships in weeks 3–5, gated on the Business Gamification corpus arriving and on
Prof. Singh's sign-off (leaderboard design is his SDT territory, `docs/PROJECT_MAP.md` §L1). If
exposure is not live by the end of teaching week 6 or the course midpoint, whichever is earlier,
Factor B is formally abandoned and analysed as an unassigned covariate. A factor half-delivered
across a term is worse than one not delivered at all.

**Standings refresh at fixed times, not live.** Three boundaries a day (09:00 / 14:00 / 20:00 IST).
This removes the realtime layer recorded as L1's dominant cost, and the fixed times are themselves an
engagement mechanism. Implemented by bucketing the clock to the last boundary rather than by a
scheduled job, so standings are stable between boundaries and "what was this student shown, and when"
has an exact answer.

**Not yet approved by Prof. Singh.** As with the 15 Aug contrast, this was settled with the user. The
randomisation may ship without his sign-off — an unused randomised column harms nothing and is
analysable as a null covariate — but the exposure may not.

## `events.lever` is a three-value vocabulary, not two (1 Sep 2026)

**A genuine DB lookup error must never collapse into the same value a genuinely-unassigned student
gets.** `7b0e12b` fixed this at the Start-button gate (`app/api/auth/me/route.ts`) only; a review found
the same collapse still live at every route that actually writes the research dataset —
`app/api/answer/route.ts`, `app/api/match/submit/route.ts`, `app/api/word/answer/route.ts`, and
`app/api/crossword/submit/route.ts`'s `board_complete` write. All four called the plain
`getCurrentStudentArm()`, whose contract folds `resolveActiveEnrollment`'s `{ok:false, reason:'error'}`
into the same `null` a genuinely-unassigned student produces — so a `time-tight` student who hit a
transient Neon blip on submit got `lever:'none'` written into their row while `course_enrollments`
still said `time-tight`.

`events.lever` (nullable `text`, no CHECK constraint, `db/schema.sql:88`) now carries three
distinguishable values instead of two:

- a real lever (e.g. `'time'`) — the student played under a confirmed, resolved arm.
- `'none'` — the student genuinely has no arm (no enrollment, or the legacy `'none'` value). Cleanly
  excludable from analysis, same as today.
- `'unresolved'` — the lookup failed and we could not find out. Also excluded at analysis, but for a
  different reason than `'none'`, and must not be silently counted as the control group by anything
  that filters on `lever = 'none'`.

This is the same discipline the 2×2 factorial entry above already applies to `time-off` (≠ `none`) and
`comparison-hidden` (≠ NULL): each distinct *reason* a value looks the way it does must stay a distinct
value, never collapsed for convenience.

**The rule that produced this: never let a student PLAY under a guessed condition; never DROP a row
already collected.** Rejecting the submission outright was considered and rejected — `AGENTS.md`'s
over-rejecting-validator rule states this explicitly, and the fifth instance it cites was exactly this
failure mode (dropping event rows rather than keeping them anonymously). So a lookup failure at a
route that **writes an events row** keeps the row, with `lever:'unresolved'` and, for the three
round-based games (quiz, match, choose-word), `time_limit: null` alongside it — the answer is still
scored and saved; only the lever label on that one row is uncertain. `resolveActiveEnrollment`
(`lib/auth/current-student.ts`) also gained a bounded retry (2 attempts, ~50ms/150ms backoff) on the
underlying query, so most transient blips self-heal before any marker is ever written and `'unresolved'`
stays rare.

**One deliberate exception: crossword's `board_complete.time_limit` is NOT nulled on `'unresolved'`.**
That column is a pre-existing snapshot taken at board-serve time (the bonus-decay window the grid was
actually scored against), independent of the arm lookup made again at completion time. Nulling it would
stop the time bonus decaying at all — a scoring *advantage* the student did not earn — which is a worse
outcome than an uncertain lever label. Only the lever value is uncertain there; the time window is not.

**GAP CLOSED (1 Sep 2026, `8e60821`): crossword's normal (solved-board) complete no longer needs to
drop the row on the first transient failure.** Found by a second-opinion review the same day.
`resolveCurrentStudentCourseId()` and `getCurrentStudentArmResult()` both go through the same
`cache()`-wrapped `resolveActiveEnrollment()`, so within one request they share a single outcome. On
the normal-complete branch a lookup failure therefore hit the PRE-EXISTING `503` early return
(`app/api/crossword/submit/route.ts`) on the very first attempt and never reached the `'unresolved'`
write below it — the interactive path had exactly one try no matter what, because the second call in
the same request would just replay the memoized rejection.

**The paragraph originally here prescribed the wrong fix.** It said closing this "means making the
crossword complete path adopt the anonymous-downgrade pattern," and that would have been a
regression, not a fix: crossword's `board_complete` rows are read back student_id-filtered by both
`resolveCrosswordTimeWindowSeconds` (`lib/games/crossword-lever.ts`) and `check_spent`/`board_served`
in `lib/games/crossword-serve-anchor.ts`. A null-attributed row is invisible to both and corrupts the
time-dose record and the check-budget gate — worse than the row loss it would have been trading away.
The route's own comments already said this before the KNOWN GAP paragraph was written.

The actual fix was narrower and needed no schema or scoring change: one genuine retry via the
existing `resolveActiveCourseIdUncached()` (already used on the abandon path) before the 503,
bypassing the `cache()` memoization that gave the interactive path exactly one attempt. On retry
success the row is written with FULL attribution, `student_id` intact. On retry failure it returns
the byte-identical 503 as before and still drops the row — this does not fall back to anonymising,
for the read-back reason above.

Net effect: `lever: 'unresolved'` is now reachable on a normal solved-board complete, on a row that
keeps its `student_id`, via the still-memoized `getCurrentStudentArmResult()`. The rule above ("never
DROP a row already collected") now holds at all five write paths in the ordinary case. **Residual, not
eliminated:** the row is still dropped if the retry also fails — this narrows the failure window, it
does not guarantee a row. Reviewed adversarially; the reviewer mutation-tested the new assertions by
reintroducing the anonymise bug and confirming they fail against it. `npx tsc --noEmit` clean, 783/783
tests pass. Detail: `HANDOFF.md` § "The crossword 503 gap closes, and the KNOWN GAP paragraph's own
prescription was wrong".

**`app/api/crossword/board/route.ts` (GET) is not part of this fix.** It never writes `events.lever` —
its arm lookup only resolves `timeDose`, snapshotted into `time_limit` on `board_token_issued`, and its
existing, deliberate contract (documented in `lib/auth/current-student.ts`) is to fail *open* to the
base (tight) window rather than ever block serving a board. That fallback is already the safe direction
(the strictest dose, never a live or generous one the student didn't earn) whether the cause is "no
arm" or "lookup failed," so there is no `'none'`/`'unresolved'` ambiguity to resolve there.

**Open item, found 1 Sep 2026 during the gap closure above and deliberately not fixed here:
`'unresolved'` is enforced by nothing.** `Lever` in `lib/game/engine.ts` is typed
`'adaptive' | 'time' | 'none'` — `'unresolved'` is a runtime-only string literal, written by hand at
each of the four event-writing routes named at the top of this entry, and `events.lever` is plain
`text` with no CHECK constraint (`db/schema.sql:88`). Nothing stops a fifth write path, or a typo at
one of the existing four, from landing a fourth, unrecognised string silently in the research
dataset. No package proposed yet.

## Astra-led agent orchestration replaces the legacy bridge policy (8 Sep 2026)

**Supersedes the Claude-primary roster, Codex-diffs-only role, and API-billed bridge-model policy.**
ChatGPT/Codex is now primary, with `gpt-6-astra` as the orchestrator at high, xhigh or max effort
according to risk. Native Terra/Sol workers and Luna routing preserve the complete instruction set
verbatim; an optional Gemini diff review is subscription-only and has no paid-API fallback. The full
roster, authority boundary, escalation path and evidence requirements live in
`docs/architecture/agent-orchestration.md`; the non-negotiable handoff rule lives in
`docs/architecture/agent-handoff-contract.md`. This decision authorises neither a deployment nor a
claim that the newly installed tooling has already loaded or run.

## Timer-only study with shared leaderboard and selected-deck releases (23 Sep 2026)

**Supersedes the 31 Aug 2×2 design for new enrollments.** The user reports a 22 Sep conversation in which Prof. Singh requested a leaderboard in both timer arms. The implementation decision here is two per-student arms: timer on (`time-tight`) and timer off (`time-off`), balanced within roster section and fixed for that enrollment. New `comparison_arm` values are NULL; historical comparison-arm rows stay intact. On 24 Sep the user clarified that supervisor approval is documented and that they own the student-exposure process; a meeting transcript or approval reference is not stored in this repository. The two-arm timer comparison still has about 55 students per arm; removing the comparison factor does not improve that contrast's previously calculated minimum detectable effect.

**Both arms receive the same leaderboard policy and see only their own timer arm.** Rank cumulative server-scored points within the course across content releases, excluding Crossword's timer bonus. Connections contributes its net board score to standings only when all four groups are solved; its ordinary game score and partial-board research events are preserved. Show only roster first names, positive cumulative ranking scores, and the top five competition ranks including ties at fifth. Materialise immutable standings at 09:00, 14:00 and 20:00 IST and record at most one acknowledgement per student and snapshot. The leaderboard is descriptive or an outcome, never an input to adaptive item selection or a baseline adjustment in the timer-effect analysis.

**Quiz leaderboard contribution is the first scored event per student and content item.** The same item can appear again in ordinary gameplay, but client-rotated round/session IDs must not multiply its leaderboard points. Count that first event whether right or wrong, across rapid and normal quiz modes. This is a standings rule; the scored game event remains intact. The quiz now uses a server-owned, single-use per-question serve anchor. For the timer study, each timed quiz item has a fixed server-set window; client session/round labels do not change the time dose. The database forces answers after the saved deadline to the wrong outcome. The first-event rule further bounds repeat-play standings accrual.

**Match quit costs −20 leaderboard points (24 Sep 2026).** The user chose the same standing penalty as a timed-out board because both can end after a partial solve. Apply it once at the server-authored abandoned `board_complete` event; abandoned pair rows contribute zero. This is a leaderboard rule, so the ordinary Match game score and research events retain their recorded values. Leaderboard scoring version `v2` preserves earlier immutable `v1` snapshots.

**An instructor selects uploaded PDF decks for each fresh content release.** Selection can span upload days. Generation and board composition use only the immutable selected-source manifest. The instructor reviews candidate content, and publication atomically switches the course's active release only after all six enabled games are playable. The former release is retired as an active choice; its items and boards stay intact for event history and issued attempts. For a final Crossword board, require at least two selected decks; cap any one deck at 10 entries for two selected decks, 7 for three, and 6 for four or more. A failed or weak candidate leaves the previous active release intact.

**Leaderboard snapshot capture is atomic across both arms at first post-window request (27 Sep 2026).** Supersedes the exact scheduled commit cutoff assumption. Because Neon Serverless Postgres enforces `track_commit_timestamp = off`, historical commit ordering cannot be retrospectively determined. Snapshots for each 09:00, 14:00, and 20:00 IST window are generated on-demand at the first student request in that window. Both arms, approval, enrollment and roster are read from one repeatable-read database snapshot; JavaScript scoring and a two-row insert run inside that same transaction. The snapshot persists `boundary_at` (the nominal scheduled cutoff), `captured_at` (the database timestamp at the start of the first capture statement, migration `db/051`), and `capture_snapshot` (MVCC visibility provenance, migration `db/052`). This timestamp describes the capture statement, not a retrospective event commit time or the later insert/commit instant. Events authored before the boundary (`created_at < boundary_at`) and visible in that common MVCC snapshot enter standings; events authored at or after the boundary roll over to a subsequent window. Subsequent requests read the immutable saved pair. Partial pairs and historical rows without capture provenance fail closed without rewriting them.

## Leaderboard refreshes every 2 hours on even hours (08:00 to 22:00 IST) with overnight quiet window and UI display (28 Sep 2026)

**Supersedes the 3-a-day (09:00, 14:00, 20:00 IST) schedule in the 23 Sep and 27 Sep rulings.** The leaderboard refresh cadence is configured to run every 2 hours on even hours in Indian Standard Time: 08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, and 22:00 IST (`REFRESH_HOURS = [8, 10, 12, 14, 16, 18, 20, 22]`). Between 22:00 and 08:00 IST, the leaderboard enters an overnight quiet window where no new snapshots are generated, guaranteeing zero updates between 12:00 midnight and 7:00 AM IST. Standings remain fixed at the 22:00 IST snapshot overnight, and the next boundary during this period resolves to 08:00 AM IST the next morning. The student dashboard standings header explicitly displays "Next update at <time>" alongside the last updated timestamp, computed dynamically and appending "tomorrow" when the next update crosses a calendar day boundary. The on-demand atomic capture mechanism and database schema (`leaderboard_snapshots.boundary_at`) remain unchanged.

## Negative points included in competition standings and prominent UI update timers (28 Sep 2026)

**Supersedes the positive-only points restriction in the 23 Sep and 28 Sep rulings.** The user explicitly directed that negative cumulative points be kept and ranked on the competition board alongside positive scores. Unplayed/zero-point students remain excluded from rankings so that top-five competition spots are not populated by inactive enrollments. `LEADERBOARD_SCORING_VERSION` is bumped to `v4` to preserve immutable historical snapshots (`v1`, `v2`, `v3`).

**Prominent update timestamps and timers rendered on the dashboard.** The standings header in `app/dashboard/leaderboard-panel.tsx` explicitly and prominently displays both the last updated snapshot time (`Updated: <time>`) and the next scheduled boundary time (`Next update: <time>`) styled with Clock and Timer icons, high-contrast text, and distinct negative score styling (`text-rose-300`).

## Crossword's timer bonus included in leaderboard standings for time-tight candidates (28 Sep 2026)

**Supersedes the crossword timer bonus exclusion in the 23 Sep ruling.** The user explicitly directed that crossword's earned time bonus be included in leaderboard standings for `time-tight` candidates. Because leaderboard views are strictly isolated per experimental arm (`time-tight` students compete only against other `time-tight` students in their own bucket), the time bonus is not arm-confounded within the standing group. Replays of the same crossword grid still contribute 0 to prevent farming. `LEADERBOARD_SCORING_VERSION` is bumped to `v5` to preserve historical snapshots (`v1`, `v2`, `v3`, `v4`).

## Selected-deck releases may publish a ready subset of games (7 Oct 2026)

**Supersedes the 23 Sep requirement that all six internal game types be playable before publication.** At the user's direction after the professor raised the Connections blocker, an unpublished review release may activate when at least one timer-sensitive game is ready. Publication records exactly six immutable status rows (`ready` or `blocked`); `quiz-normal` and `quiz-rapid` must have the same status. Connections can remain blocked and does not satisfy the timer-sensitive minimum by itself. The dashboard keeps the five visible tiles, disables fresh starts for games blocked in the active release, and still permits server-confirmed recovery of attempts issued by an older release. New starts never fall back to retired content. The single active-release pointer remains atomic; historical content, events and attempts are retained.

The minimum of one timer-sensitive game is a study-integrity guard: a release with only Connections ready would offer no timer contrast. Game availability is identical for both assigned timer arms. The two-source minimum and existing Crossword source caps remain. `db/054_partial_release_publication.sql` implements the additive database change; apply only after the documented isolated rollback probes and read-only preflight. No migration or production deployment is authorized by this implementation task.

## Section-based timer assignment and dedicated per-section leaderboards (10 Oct 2026)

**Supersedes individual within-section random assignment and arm-based leaderboards.** 10 Oct 2026 supervisor instruction (`docs/meeting/2026-10-10_supervisor-section-timer-decision.md` citing confirmed transcript with Prof. Harshit Singh). Following verification of student login testing, the supervisor ruled that random individual assignment within the same physical classroom section generates spillover and cross-talk confusion, and directed that timer conditions must be split across non-interacting groups (the two class sections: `Section A` and `Section B`).

**Instructor portal controls per-section timer arm.** The instructor can select whether `Section A` is Timed (`time-tight`) or Untimed (`time-off`), and whether `Section B` is Timed (`time-tight`) or Untimed (`time-off`) individually. When updated, the section setting in `course_section_settings` applies uniformly across all timed games (`quiz`, `match`, `choose-word`, `crossword`, `connections`) so every student in that section experiences the identical time condition. Student enrollment assigns `course_enrollments.experimental_arm` directly from their section setting.

**Separate dedicated leaderboard per section.** Section A students compete exclusively against Section A students; Section B students compete exclusively against Section B students. Standings snapshots are partitioned by `section` alongside `boundary_at`, preserving atomic MVCC capture provenance across all sections in the course. The student dashboard standings panel displays section-specific branding ("Section A Standings" / "Section B Standings"). `LEADERBOARD_SCORING_VERSION` is bumped to `v6` to preserve immutable historical snapshots (`v1`–`v5`).

## Connections 45-second timer enabled for time-tight arm (10 Oct 2026)

**Supersedes the 6 Aug 2026 unlevered Connections ruling (`lever: 'none'`).** Following the supervisor instruction to partition timer conditions cleanly between sections, the user explicitly directed that Connections be given a 45-second countdown timer (`CONNECTIONS_TIME_LIMIT = 45`) for students in the `time-tight` arm, while remaining untimed (`lever: 'none'`) for students in the `time-off` arm.

- `GAME_REGISTRY`: `connections.lever` is updated to `'time'` (supported alongside crossword and match).
- Serve route (`app/api/connections/board/route.ts`): Resolves the student's experimental arm; if `time-tight`, creates a board attempt with `lever: 'time'`, `timeLimit: 45`, `deadlineInSeconds: 45`, and returns `remainingTimeSeconds` and `lever`. Replays check attempt expiry and calculate remaining seconds from the database `deadline_at`.
- Submit route (`app/api/connections/submit/route.ts`):
  * Rejects guesses after deadline expiration with 409 expired.
  * `finalizeConnectionsAttempt` checks `(deadline_at is null or deadline_at > now())` on normal complete, falling back to `terminalSource: 'expiry'` if the student's submit raced past the deadline.
  * Records the attempt's actual `mode`, `lever`, and `time_limit` into `events.board_complete`.
- Student UI (`app/games/connections/page.tsx`):
  * Setup screen displays the 45-second Speed Challenge card when the student's assigned arm is `time-tight`.
  * Header renders a live Clock badge with countdown and pulse when under 10 seconds.
  * If the clock reaches zero, the board auto-completes as `terminal_reason: 'abandoned'` with `{ timedOut: true }`, awarding zero leaderboard points (consistent with the invariant that only solved Connections boards contribute to standings) and rendering a clear "Time ran out!" board outcome.

