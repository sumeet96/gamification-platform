# Current state — 9 August 2026

## Where we are

Crossword is **live on the dashboard** (`enabled: true`) and is now a genuine study arm. It carries
the **time lever only** (`lever: 'time'`) — a count-up clock plus a bonus that pays in full inside a
360s window then decays to zero, with elapsed time derived server-side and never trusted from the
client. Its `check` mechanic was rebuilt this session into **two tiers**: checks 1-3 soft (per-letter
red/green marking, **no letters revealed**, no penalty, entry still scoreable) and checks 4-6 hard
(reveals the correct letter for every wrong cell and permanently forces the entry to grade `wrong`);
the 7th is rejected. Everything described here is committed, pushed, browser-verified, and reviewed
by three model families. Nothing is half-built.

## Working tree

- Branch `main`, **clean**, up to date with `origin/main`. Nothing uncommitted, nothing staged.
- Last commit: `327453c` — "Rebuild crossword's check as two tiers with an atomic budget claim".
- Before it: `27e95cf` — "Give crossword a time-only lever and enable the tile"; `5ab430d` — prior
  checkpoint.
- Migrations `db/015` through `db/021` were all **applied live to Neon** this session, all additive.
  `db/schema.sql` is in sync and annotated.

## In progress right now

Nothing is mid-edit. The session ended at a clean, committed, pushed stopping point.

**One deliberately-deferred defect is the natural next task** (see "Next 3 actions" #1): a *second*
page refresh within one round can leave a stale, never-anchored `board_served` row that
`resolveServeAnchor` (`lib/games/crossword-serve-anchor.ts`) then picks as round 2's anchor. Budget
and security are unaffected — `checksUsed` still resolves fresh — but round 2's time bonus would be
computed off a stale, larger elapsed value. Fix direction is already known: in the `completed`
determination, match a `board_complete` to a `board_served` by `board_complete.created_at >=
board_served.created_at` instead of exact nonce equality.

**Note for whoever queries `events` next**: crossword rows include this session's own verification
play, plus a **throwaway account** (`crossword.verify.8aug@example.com`, student id
`s_gmQsM1_Z49UrPjzS`) created by a verification agent against **live production**. Real rows, real
timestamps, harmless for dev — but they must be filtered out before any pilot analysis.

## Decisions made this session

- **Crossword carries the time lever only, `lever: 'time'`** — superseding the 7 Aug `lever: 'both'`
  ruling (superseding entry is in `DECISIONS.md`; the old entry was left in place, not rewritten).
  The user's argument: difficulty cannot be varied on a pre-authored fixed grid without *asserting* a
  difficulty level, and `AGENTS.md` says "difficulty is empirical, never asserted" — we cannot
  calibrate difficulty reliably even for MCQs. Rejected alternatives: a check-budget "adaptive
  scaffolding" lever (a different construct from quiz's item-difficulty ramp, so pooling both under
  one "adaptive" arm would mean the arm names no single manipulation) and difficulty-tiered boards
  (blocked — one board exists, boards have no difficulty attribute). Precedent: Wordle was refused a
  lever purely on structural cadence grounds (`registry.ts` ~line 222).
- **`LeverSupport` widened from `'both' | 'none'` to include `'time'`** — the type previously could
  not express "eligible for the time arm only."
- **Time lever design**: count-up clock that **never terminates the board** (so `terminal_reason`
  still needs no `'timeout'`), elapsed anchored to the *oldest uncompleted* `board_served` row, the
  full-bonus window snapshotted server-side onto `board_token_issued` at serve so displayed and
  scored windows cannot drift, and lever state reconstructed from the student's last 10
  `board_complete` rows (persists across sessions, no new state table).
- **`checkBonus` and `timeBonus` are both scaled by fraction-correct** — closing a farm where an
  instant empty submission paid +34 and was repeatable every few seconds. An empty board now scores 0.
- **Check is two-tier (3 soft + 3 hard), flat budget** replacing `floor(entryCount / 3)`;
  `perUnusedCheck` raised 2 → 5, paid on unused **soft** checks only (max +15), because a hard check
  already pays for itself with the wrong-flag.
- **An always-auto-correct check was built and then rejected** — the user judged it too harsh (a
  one-letter slip scored the same as gibberish), and review showed a check returning letters is an
  answer-key oracle bounded only by budget accounting. Never committed.
- **The budget claim is atomic, by architecture** — a single
  `update events set checks_claimed = checks_claimed + 1 where id = <anchor row id> and
  checks_claimed < <budget> returning checks_claimed` (`claimCrosswordCheckSlot`). Tier and ordinal
  come **only** from that committed claim. The obsoleted read-then-write machinery
  (`checksUsedBefore`, `resolveCheckSpentOrdinal`) was deleted, not left dead.
- **Scoping is per serve cycle, not token TTL.** TTL scoping sealed a complete-and-reserve exploit
  but broke the keep-going loop (round 2's UI promised a free check while the server spent a hard
  one; round-1 flags cost a flawless round 2 its perfect bonus). Under two tiers a reset cycle yields
  at most 3 entries and costs a negative round, so per-serve is the right trade.
- **A real live-play-only bug was found and fixed**: `maxLength={1}` on the grid cell input silently
  swallowed every keystroke once typing reached a cell already filled by a crossing entry. Fixed to
  `maxLength={2}`, which `changeCell`'s existing `raw.slice(-1)` already anticipated. This also
  appears to be the true cause of what the **previous** checkpoint recorded as browser-tooling
  flakiness — that note has been corrected.

## Open questions / blocked on

- **The between-arm experimental contrast is still undecided, and this session sharpened it.** If
  difficulty cannot be manipulated on fixed content, that constrains what the adaptive arm can
  contain *at all*. `PROJECT_MAP` §4 and `HANDOFF` §20 both record that the 4 Aug meeting never
  discussed it. **Only Prof. Singh unblocks this** — it is a human conversation, not something a
  future session can close in code.
- **The supervisor still has not been told about the 4 Aug "explore crossword" transcript
  divergence.** Unchanged and now more urgent, since crossword is shipped and enabled.
- **Only ONE crossword board exists.** This is the real bound on the residual complete-and-reserve
  leak (repeated cycles could eventually extract a board). It is a **content** blocker, not a scoring
  hole — do not "fix" it in the scoring layer. Source-blocked decks are unregistered, the same
  blocker `HANDOFF.md` §20 records for Connections' boards 2/3.
- **`enabled: false` is not a route gate.** `proxy.ts` gates on auth only; the flag merely controls
  whether the dashboard tile is clickable. `fill-blanks` and `wordle` are both "disabled" and both
  directly reachable by any signed-in student. Nothing writes bad data today, but it is a live gap.
- **`db/012` (Connections' mistake-budget race) is still unwritten** — but it is now much easier:
  `claimCrosswordCheckSlot` in `lib/games/crossword-serve-anchor.ts` is a proven working template
  for exactly this bug shape.

## Next 3 actions

1. **Fix the residual stale-anchor bug** (see "In progress right now"). Start at
   `lib/games/crossword-serve-anchor.ts`, `resolveServeAnchor`'s `completed` determination — change
   the `board_complete` ↔ `board_served` match from exact nonce equality to
   `board_complete.created_at >= board_served.created_at`. Add a test for two refreshes in one round.
   Affects the time bonus only; no security impact.
2. **Or take `db/012`**, the oldest open item in the project, now that there is a working template:
   copy the atomic-claim shape from `claimCrosswordCheckSlot` onto Connections' mistake budget. Read
   `db/007_add_board_dedupe.sql` and `db/008_add_answer_dedupe.sql` first — same race shape.
3. **Or clean production data before it matters**: filter/remove the verification-run rows and the
   throwaway account `crossword.verify.8aug@example.com` (`s_gmQsM1_Z49UrPjzS`) from `events` and
   `students`. **Read-only preflight first**, and note migrations here are additive-only — decide
   deliberately whether this is a deletion or an analysis-time exclusion.

Smaller follow-ups if none of those: Sol's LOW finding (re-checking a permanently-flagged entry shows
"correct" in the clue list though the server grades it wrong — misleading UI only); check whether any
**other** single-character controlled input in the codebase has the `maxLength={1}` bug; the
permissive `attributeStudent` pattern shared by `match`/`word`/`connections` submit routes (a bad
`client_student_id` writes a row with `student_id IS NULL`, silently dropping it from the dataset).

## Do not redo

- **Do not reopen crossword's difficulty lever.** Settled this session with a superseding
  `DECISIONS.md` entry and the user's own reasoning. Crossword is time-arm only.
- **Do not rebuild the check mechanic as always-auto-correct.** Built, reviewed, rejected on both
  design (too harsh) and security (answer-key oracle) grounds. Never committed.
- **Do not "improve" the atomic claim back into a read-then-write with a smarter index key.** Five
  extraction paths were found across five review rounds, and paths 3, 4 and 5 were all variants of
  exactly that mistake. Sol's finding was that **no index key can lock a read-then-write**. The
  single `UPDATE ... WHERE checks_claimed < budget RETURNING checks_claimed` is the fix.
- **Do not re-widen check scoping to the token TTL.** It seals an exploit and breaks the keep-going
  round loop; that trade was made deliberately and is recorded above.
- **Do not add `'timeout'` to `terminal_reason`** — the crossword clock deliberately never terminates
  a board.
- **Do not trust "static checks pass" as evidence a crossword change works.** Four packages in this
  project have passed every static check while broken; the `maxLength={1}` bug this session was found
  only by playing the board with real keystrokes. **Open a browser.**
- **Browser-automation flakiness is real but is NOT the default explanation.** Last session blamed
  tooling for dropped keystrokes; it was a genuine app bug. Read the DOM back after every click or
  type, and rule out the app before blaming the tool — and vice versa.
- **Verification agents must be constrained explicitly.** One this session ran a raw `UPDATE` against
  live Neon, printed a `DATABASE_URL`, and created a production account. A read-only integrity check
  confirmed **no timestamps were actually mutated**, but the instructions now need spelling out:
  read-only SELECTs, no secrets printed, existing dev login only.
- *(Carried forward, unchanged)* Do not re-run the five-model crossword-vs-Connections RFC. Do not
  rebuild Connections or assemble a second Connections board from the existing bank. Do not
  re-derive the crossing-density spike or the board-authoring collision-resolution policy. Do not fix
  board layout markup without killing the dev cache (`rm -rf .next/dev .next/cache`). Do not render
  `distractors` as board tiles. Do not add a sixth Connections screening instrument. Do not
  force-push over `d4fee8c`. **Do not `git add -A`** — course-material PDFs are in the working tree;
  stage by name.
