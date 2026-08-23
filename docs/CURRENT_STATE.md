# Current state — 22 August 2026 (late)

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
`80ae65c`, pushed. Two commits: `c4fcc7d` (pkg 0, quiz's ON CONFLICT conjunct) and `80ae65c` (pkg 1,
choose-word anchor). Production is live at `https://gamification-platform-six.vercel.app`
(deployment `dpl_H3EwWsvWyLRmibaJad2o4UmmzbEt`).

**Migrations `db/035`, `db/036a` and `db/036b` are ALL APPLIED and verified** against live Neon:
`events.actor_key`, `events.answer_nonce`, `events.serve_bucket` exist; `events_answer_nonce_uidx`,
`events_serve_bucket_uidx` and `events_answer_commit_v2_uidx` are present, `indisvalid` and
`indisready`; `events_answer_commit_uidx` (db/008) is **dropped**. All 40 legacy `question_answered`
rows carry a null `answer_nonce`, so they sit outside the nonce index and inside v2, as designed; all
20 `board_token_issued` rows carry a null `serve_bucket`, so the board games stay outside the supply
index.

**4. IT HAS NEVER BEEN OPENED IN A BROWSER.** Zero rows carry `answer_nonce` or `serve_bucket`,
i.e. nobody has played a single question through the new code path. `tsc` and 678 tests prove nothing
here — six builds on 22 Aug were clean and five were exploitable. **The browser walkthrough with a
capability control is the next action and it is not optional.**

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

## Uncommitted files

`db/035_add_answer_nonce.sql` (columns + two indexes), `db/036a`, `db/036b`, `lib/games/word-token-anchor.ts`,
`app/api/word/question/route.ts`, `app/api/word/answer/route.ts`, `app/games/word/page.tsx`,
`lib/auth/board-token.ts` (`iatOverride`), `lib/game/answer-commit.ts`, `app/api/answer/route.ts`
(pkg 0 conjunct only), the three board submit routes (`game_type` filter), and their tests.

**`lib/game/commit-window.ts` and `tests/commit-window.test.ts` were deleted** — that was an abandoned
design.

## In progress right now

A scoped review of the three board-game `game_type` supersession filters was running when the session
ended. **Check its outcome before committing.** It verifies that each filter names its own game type
matching what that game's board route writes, that supersession still works within each game, and that
crossword's anchor path is unaffected.

## Next actions, in order

1. **Commit as TWO commits** — `app/api/answer/route.ts` alone first (pkg 0), then everything else
   (pkg 1). They cannot deploy as one step: word must not go live until `db/008` is dropped, but quiz's
   conjunct must be live before the drop.
2. **Run the migration sequence** in `docs/architecture/answer-scoring-anchor-design.md` § "Migration
   sequence". A human runs these — `neonctl` is blocked for Claude Code by the permission classifier.
   `db/036b` runs **after** the combined deploy, never between.
3. **Browser walkthrough of choose-word.** Seven packages in this repo's history passed every static
   check while broken, and every one of the six builds this session was `tsc`-clean. **A capability
   control must run FIRST** — farm successfully against a build with the guard removed. If the control
   does not farm, the harness is not exercising the route and every subsequent PASS is worthless.
4. **Package 2: convert quiz to the same anchor.** Quiz still carries the original hole.

## Open / deferred

- **Connections and match are re-scorable via rotated `session_id`** — they write `tokenPayload.nonce`
  into `question_id` (`connections/submit:571`, `match/submit:393`) instead of an anchor-resolved
  nonce. Pre-existing, not caused by this work, deliberately deferred. Crossword needs no change.
- **Accepted residual:** bucket-boundary straddle lets an item be scored twice seconds apart instead of
  ten minutes apart. Amortised rate unchanged (~12/hour/item). Bunching, not amplification.
- **Content is the real pilot blocker.** 14 approved live `mcq` (11 more unapproved, pool 25) and 54
  `term_definition`, measured 22 Aug against live Neon. A full 20-question quiz round needs >=27
  approved mcq. Approving the 11 pending items is the single action that unblocks the flagship tile.
- `db/034` unapplied and superseded. `db/035`/`036a`/`036b` are DRAFTS, none applied.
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
