# Current state — 23 August 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## READ FIRST

**1. The design of record is `docs/architecture/answer-scoring-anchor-design.md`.** It is revision 3
and it is current. Six implementation attempts preceded it; `DECISIONS.md` § "Anti-abuse keys" has the
table of why each failed. **Do not design from this file — design from that one.**

**2. `docs/meeting/Aug 11 at 4-03 PM.m4a` is still outside the repo**, at
`XLRI Research/_recordings_holding/`. Course material, not in git. It was moved so `codex-review`
(which scopes to the whole tree) could not sweep it to an external endpoint. Move it back when review
work is done.

**3. COMMITTED, MIGRATED AND DEPLOYED as of 23 Aug 2026.** Branch `business-gamification` is at
`b936ac3`, pushed and in sync with origin. The shipped code is `c4fcc7d` (pkg 0, quiz's ON CONFLICT
conjunct) and `80ae65c` (pkg 1, choose-word anchor). Production is live at
`https://gamification-platform-six.vercel.app` (deployment `dpl_H3EwWsvWyLRmibaJad2o4UmmzbEt`).

**Everything committed is deployed.** `48dd6bd` (quiz's honest round count) went out in a second
deploy, `dpl_7HFPkor3t2dnqoukb1zggmjqz1pc`. **Verified against production in a browser, not assumed:**
`/quiz` now reads **"QUESTION 1 OF 14"**.

Note for next time: `npx vercel --prod --yes` failed once with `Not authorized` even though the
project link (`.vercel/project.json`) was intact — a re-run of `npx vercel login` fixed it. Both the
Vercel CLI and `neonctl` are blocked for Claude Code by the permission classifier, so a human runs
them with the `!` prefix.

**Migrations `db/035`, `db/036a` and `db/036b` are ALL APPLIED and verified** against live Neon:
`events.actor_key`, `events.answer_nonce`, `events.serve_bucket` exist; `events_answer_nonce_uidx`,
`events_serve_bucket_uidx` and `events_answer_commit_v2_uidx` are present, `indisvalid` and
`indisready`; `events_answer_commit_uidx` (db/008) is **dropped**. All 40 legacy `question_answered`
rows carry a null `answer_nonce`, so they sit outside the nonce index and inside v2, as designed; all
20 `board_token_issued` rows carry a null `serve_bucket`, so the board games stay outside the supply
index.

**4. BROWSER-VERIFIED 23 Aug 2026, with a capability control.** `spike-data/word-anchor-walkthrough.mjs`
(gitignored — it dies with a fresh clone) drives login, dashboard, and three real option clicks in
choose-word, then fires the marker-banking attack: N concurrent `GET /api/word/question`, each with a
freshly rotated `session_id`, then sequential redemption of every returned token.

| run | markers for one item | scored rows for that item |
|---|---|---|
| **CONTROL** (`HARNESS_WEAKEN_SUPPLY=1`, per-request bucket suffix) | **10** | **10** |
| **REAL** (guard in place, fanout 10 and again at 12) | **1** | **1** |

Identical harness, identical account, minutes apart. Nine of ten redemptions returned `409 token superseded`.
**The control is what makes the real result mean anything** — its first two runs FAILED and thereby
caught two dead instruments: a UI selector that clicked nothing (`clicks=0`) and an answer body the
route rejected before scoring, either of which would have produced a comforting green "farm blocked"
from a harness that never farmed.

Junk in the pilot DB from this: **29 `question_answered` rows across 10 items on 23 Aug**, all under
the walkthrough student (`s_v_zYRfGC9rI7dkef`, roll G25002), of which 20 are deliberately farmed by
the two control runs. Not deleted (the event log is append-only by convention); **exclude
`created_at >= 2026-08-23` for `game_type='choose-word'` from any analysis.**

To re-run: `npm run dev`, then
`MODE=real STUDENT_EMAIL=walkthrough.g25002@example.com STUDENT_PASSWORD='WalkthroughTest!2026' node spike-data/word-anchor-walkthrough.mjs`.
**Always run `MODE=control` first** (weaken `computeServeBucket` behind `HARNESS_WEAKEN_SUPPLY`, revert
with `git checkout` after) — a green REAL run on an unproven instrument is worth nothing.

## Where we are

Closing the answer re-scoring hole. **The exploit is closed in choose-word; quiz is NOT converted yet.**

`npx tsc --noEmit` exits 0. `npm test` passes **678** (was 641 at session start).

The root cause, stated once because six designs missed it: **a dedupe key must never derive from a
value the client can rotate, forge, or withhold.** Attempts failed on client `session_id`, then client
`round`, then token presence, then nonce identity, then marker count. Crossword had already solved
this in `lib/games/crossword-serve-anchor.ts` and is the only tile that was never vulnerable.

### What the fix actually is

- **Write-side rekey.** `app/api/word/answer/route.ts` resolves its own anchor and writes
  `answer_nonce = anchor.nonce`, **never `tokenPayload.nonce`**. The presented token is only an
  authorisation artefact. Fail closed (409) on a null anchor — never fall back to the presented nonce.
- **Supply constraint (Rule 1b).** `events.serve_bucket text` plus
  `events_serve_bucket_uidx` on `(student_id, content_item_id, game_type, serve_bucket)`. The marker
  insert is resolve-or-insert; N concurrent GETs collapse to ONE marker. **Under the Neon HTTP driver a
  unique index is the only thing that serialises concurrent statements** — five application-level
  designs lost that argument.
- **`ITEM_TOKEN_TTL_SECONDS` = 5 min**, separate from `BOARD_TOKEN_TTL_SECONDS` (still 30 min, board
  games depend on it). Bucket width must be >= TTL.
- **Rule 2 is an ORDERING, never an exclusion** — `lastSeen` promoted to primary sort, fails closed.
  A hard cooldown was tried and withdrawn as the eighth over-rejection instance in this project.
- **The bound: one score per `(student, item, game)` per 5-minute bucket**, enforced by an index.

## Files in the shipped change

`db/035_add_answer_nonce.sql` (columns + two indexes), `db/036a`, `db/036b`, `lib/games/word-token-anchor.ts`,
`app/api/word/question/route.ts`, `app/api/word/answer/route.ts`, `app/games/word/page.tsx`,
`lib/auth/board-token.ts` (`iatOverride`), `lib/game/answer-commit.ts`, `app/api/answer/route.ts`
(pkg 0 conjunct only), the three board submit routes (`game_type` filter), and their tests.

**`lib/game/commit-window.ts` and `tests/commit-window.test.ts` were deleted** — that was an abandoned
design.

The three board-game `game_type` supersession filters were verified directly (not by a review agent —
one died on a session limit mid-check): each filter names the literal its own board route writes
(`match/board:232` → `match/submit:234`, `connections/board:226` → `connections/submit:213`,
`crossword/board:279` → `crossword/submit:473`), and all five readers of `board_token_issued` now
carry a `game_type` filter, so word's markers cannot poison another game's token.

## Quiz: what shipped, and what deliberately did not

Quiz is **not** converted to the anchor. Two small, deliberate changes only:

- **pkg 0** (`c4fcc7d`) — one conjunct on its `ON CONFLICT` so it infers `v2` after `db/008` was
  dropped. No behaviour change.
- **Honest round count** (`48dd6bd`) — `total = Math.min(roundLength(config.mode), pool.length)` in
  `app/quiz/page.tsx`. A round really ends when the pool runs out (`pickQuestion` returns null once
  `usedRef` holds every item), and course 8 has 14 approved live mcq against a nominal 20, so the bar
  read "Question 14 of 20" and then jumped to results. Browser-verified: now reads
  **"QUESTION 1 OF 14"**. Display only — scoring is per-answer and server-side.

**Quiz still keys its dedupe on the client-supplied `(session_id, round)`.** Two consequences, both
live today: the re-scoring hole is open on quiz, and — the non-exploit one — a student with quiz open
in **two tabs** has two `session_id`s and can score the same item twice through ordinary honest use.

## Next actions, in order

1. **Approve the 11 pending `mcq` items.** Instructor action, zero code, and it is the single biggest
   pilot blocker: pool 14 → 25, which makes a rapid round (10) full and a normal round (20) nearly so.
   Do this before package 2 so the browser check can exercise a full round.
2. **Package 2: convert quiz to the same anchor.** Quiz is otherwise byte-identical to HEAD. Follow
   `docs/architecture/answer-scoring-anchor-design.md`; the pattern is proven in choose-word, so this
   should not need another design round. Estimated ~600k–1M tokens, 1–2 hours, likely one rework cycle
   — the risk is quiz's client rework (bulk-serve → per-question fetch loop), not the security logic,
   and quiz carries the experimental time lever, which must not regress.
3. **After pkg 2 ships, retire `events_answer_commit_v2_uidx`** (`db/037` in the design's sequence
   table). It only exists to protect quiz while quiz still keys on `(session_id, round, …)`.
4. **Package 3 (deferred, not scheduled): connections and match.** See "Open / deferred" below.
5. **Vault ingestion — spec-only, code blocked.** `docs/architecture/vault-ingestion-design.md`
   (revision 3, 24 Aug 2026) is a complete build specification for combining Prof. Singh's PDF decks
   with the project owner's Obsidian vault as course content. Nothing is built. **Spec §9.1 is RULED — the vault line is cleared to build; the pilot line must not apply its migrations. Formerly blocked all
   code**: whether to use the declared compile-to-PDF fallback for the pilot or build native ingestion
   is an open question put to the project owner and deferred, unresolved as of 24 Aug 2026. See
   `HANDOFF.md` §44.

## Open / deferred

- **Connections and match are re-scorable via rotated `session_id`** — they write `tokenPayload.nonce`
  into `question_id` (`connections/submit:571`, `match/submit:393`) instead of an anchor-resolved
  nonce. Pre-existing, not caused by this work, deliberately deferred. Crossword needs no change.
- **Accepted residual:** bucket-boundary straddle lets an item be scored twice seconds apart instead of
  ten minutes apart. Amortised rate unchanged (~12/hour/item). Bunching, not amplification.
- **Content is the real pilot blocker.** 14 approved live `mcq` (11 more unapproved, pool 25) and 54
  `term_definition`, measured 22 Aug against live Neon. A full 20-question quiz round needs >=27
  approved mcq. Approving the 11 pending items is the single action that unblocks the flagship tile.
- `db/034` unapplied and superseded. `db/035`/`036a`/`036b` are APPLIED and verified against live Neon
  (see READ FIRST §3 above). `db/037` remains reserved for the quiz-anchor package (dropping
  `events_answer_commit_v2_uidx`, next action 3 above). Vault ingestion migrations start at `db/038`
  (`docs/architecture/vault-ingestion-design.md` §6) — do not take `db/037` for them.
- Carried forward: the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent).

## Do not redo

- **Do not design a key from anything the client sends.** Six attempts, one root cause. See
  `DECISIONS.md` § "Anti-abuse keys".
- **Do not put a guard on the commit path.** An over-strict commit guard destroys an event row — the
  deliverable. Put exclusions on the SERVE path, where over-strictness just picks a different item.
- **Do not trust `tsc` + green tests on this class of change.** Six builds this session were clean;
  five were exploitable.
- **Do not review the design only after building it.** `DECISIONS.md` § "Design review is a gate".
  Survey the repo for an existing working solution FIRST — crossword had this solved on 8 Aug.
- **Do not compute `serve_bucket` in SQL.** `now()` is STABLE and cannot appear in an index predicate;
  `date_trunc(text, timestamptz)` is STABLE too.
- **Do not check an index with `pg_indexes`** — it does not filter on validity. Use `pg_index` with
  `indisvalid and indisready`.
- Carried forward: no broad `git add` (course PDFs in the tree); no `pg_advisory_xact_lock` in a CTE;
  migrations additive; content items retired never deleted; deploy Neon function before Vercel.
