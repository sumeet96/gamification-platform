# Answer-scoring anchor design (22 Aug 2026)

Design of record for closing the answer re-scoring hole across all six tiles. Supersedes four
rejected designs; see `DECISIONS.md` § "Anti-abuse keys" for why each failed.

**Revision 2** — corrected after a design review found two disqualifying flaws in revision 1.

## The invariant

A dedupe or anti-abuse key must never derive from a value the client can rotate, forge, or withhold.
`student_id` from the signed session cookie is the only identity that cannot be rotated.

## THE central property: rekey the WRITE, not just the read

The working pattern already existed and revision 1 copied only half of it.

- `crossword-serve-anchor.ts:78-94` (SECOND-OPINION FIX) states verbatim that a client can mint a
  FRESH nonce at will, and that `isTokenCurrent` rejects only STALE nonces, never concurrently-issued
  ones.
- `crossword-serve-anchor.ts:150-175` (FIFTH FIX) is what makes crossword safe: `board_complete` is
  keyed to **`anchor.nonce`, not `tokenPayload.nonce`**, so N concurrently-minted nonces collapse
  onto ONE index slot at commit.

`lib/db/client.ts` is the Neon **HTTP** driver — nothing wraps a serve-path SELECT and INSERT in a
transaction. So a serve-path anchor check is a yield optimisation and nothing more. **The write-side
rekey is the security property.** Revision 1 anchored the read, wrote `tokenPayload.nonce`, and was
therefore defeated by 20 concurrent GETs.

## Rule 1 — the commit resolves its own nonce

The presented token is demoted to an **authorisation artefact**: it proves this actor was served this
item. It is no longer the dedupe key.

In `app/api/word/answer/route.ts`, after verifying signature, TTL, `studentId` against the cookie,
`gameType`, and taking `itemId` from the payload (never the body):

```sql
select id, question_id as nonce from events s
where s.event_type='board_token_issued' and s.game_type = $gameType
  and s.student_id = $studentId and s.content_item_id = $itemId
  and s.created_at >= now() - make_interval(secs => $BOARD_TOKEN_TTL_SECONDS)
  and not exists (select 1 from events r
                  where r.event_type='question_answered' and r.answer_nonce = s.question_id)
order by s.id asc limit 1
```

`answer_nonce` is written as **`anchor.nonce`, never `tokenPayload.nonce`**. Twenty concurrently
minted markers all resolve to the same oldest un-redeemed row, so twenty submits collapse onto one
index slot and `events_answer_nonce_uidx` fires nineteen times.

`order by id asc` (not `created_at`) for tie-free determinism under a burst.

**Fail closed on a null anchor** — 409, and never fall back to the presented nonce. That fallback is
"mint on demand" in its final disguise.

`findCommittedAnswer` keys on `anchor.nonce` for the same reason.

Serve-side re-issue survives only as a yield optimisation, and it **preserves the original `iat`**
(optional `iatOverride` on `issueBoardToken`, taken from the anchor row's `created_at`). The residual
is therefore exactly one TTL, not two.

## Rule 1b — constrain the SUPPLY of markers with an index (revision 3)

Revision 2 constrained redemption and was defeated by **marker banking**: `resolveWordTokenAnchor`
and the marker INSERT are two separate autocommit HTTP statements, so N concurrent GETs all see no
committed anchor and all write markers for the same (deterministically selected) item. Submitting
*sequentially* then walks them one at a time — submit 1 takes M1, the `not exists` excludes it, submit
2 takes M2, and so on. The "collapse onto one index slot" property only ever held for concurrent
submits.

**Under the Neon HTTP driver a unique index is the only thing that serialises concurrent statements.**
Five application-level designs lost this argument. So the supply gets an index.

`db/035` gains `events.serve_bucket text`, plus:

```sql
create unique index concurrently if not exists events_serve_bucket_uidx
  on events (student_id, content_item_id, game_type, serve_bucket)
  where event_type = 'board_token_issued' and serve_bucket is not null;
```

The marker insert becomes **resolve-or-insert**: `insert … on conflict do nothing returning question_id`.
Zero rows means a concurrent GET won, so re-read the anchor and re-issue from it. N concurrent GETs
collapse to ONE marker. Legacy and board-game markers have `serve_bucket` null, stay outside the
index, and are untouched.

`serve_bucket` is computed in TypeScript, never SQL:
`new Date(Math.floor(Date.now()/BUCKET_MS)*BUCKET_MS).toISOString().slice(0,16)`.

**Why not an expression index:** `now()` is STABLE and cannot appear in an index predicate or
expression at all. `date_trunc(text, timestamptz)` is also STABLE (it depends on `TimeZone`); only the
`timestamp` overload is IMMUTABLE. An explicitly written column removes the subtlety and makes the
bucket auditable in the row.

**Bucket width must be >= TTL**, or a student holds two live un-redeemed markers for one item across a
boundary and scores twice. Rather than widening the bucket, lower the item TTL:
**`ITEM_TOKEN_TTL = 5 min`, `BUCKET = 5 min`.** Items are answered in seconds (word's timed mode caps
around 20s); the 30-minute board TTL exists for a hand-filled grid and does not transfer.
`BOARD_TOKEN_TTL_SECONDS` is left alone for the board games.

**The bound, enforced by an index rather than assumed: one score per `(student, item, game)` per
5-minute bucket.**

**The lockout case, checked.** Student answers X at 10:05:30 (bucket `10:05`), meets X again in round 2
at 10:07. The marker exists and is redeemed, so no mintable supply remains — so the serve route
**excludes items with a redeemed marker in the current bucket from selection**. A selection filter, so
the student is silently served a different item. No refusal, no error, nothing visible. Exhausting ~50
eligible items inside one 5-minute bucket needs ~6s/item sustained; if it happens the existing
`'round exhausted'` 409 ends the round and the next bucket restores the whole pool.

**Near-dead anchors:** if an anchor's remaining life is under 60s, do not re-issue it — treat the item
as unavailable for this bucket and select a different one. Same path as the lockout case, no new branch.

## Rule 2 — a hard ORDERING, never an exclusion

Revision 1's cooldown was withdrawn: it was the eighth over-rejection instance in this project.
Choose-word rounds are **open-ended** (`app/games/word/page.tsx` has no per-round cap), so any
exclusion that shrinks the pool eventually starves the "keep going, next round" loop the artifact is
built on.

Instead: **`order by last_answered_at asc nulls first`** — the `lastSeen` map at
`app/api/word/question/route.ts:183-195`, promoted from a tiebreak to the primary sort, and **failing
closed** (a lookup error refuses to serve) because it is now the bound rather than a nicety.

Every request still serves something, so yield is untouched. Farming item X requires cycling roughly
the whole ~50-item pool — indistinguishable from honest play.

The `(session_id, round)` filter stays as a fail-open within-round quality filter.

Stated honestly: the write-side rekey closes concurrent minting but **not** sequential
GET-redeem-GET, so a bound is still required. It just has to be an ordering, not a refusal.

## Migration sequence — no game unprotected, no deploy stranded

Revision 1's table dropped `db/008` before the deploy that needed the amended predicate, which would
have 500'd every quiz submit and destroyed the event row. Corrected, with a tiny `pkg 0` deploy:

| Step | Action | quiz | choose-word | match | conn / crossword |
|---|---|---|---|---|---|
| 0 | read-only preflight | 008 | 008 | board nonce | board nonce |
| 1 | apply `db/035` (columns + nonce index) | 008 | 008 | board nonce | board nonce |
| 2 | `db/036a`: create unique index concurrently `events_answer_commit_v2_uidx`, verify `indisvalid` | 008+v2 | 008+v2 | board nonce | board nonce |
| 3 | **deploy pkg 0** — one clause, BOTH answer routes: `and answer_nonce is null`. Both still write null, so behaviour is unchanged, and the stronger predicate infers `db/008` today and `v2` tomorrow | 008 | 008 | board nonce | board nonce |
| 4 | `db/036b`: drop index concurrently `events_answer_commit_uidx`. **Precondition, not a comment: this runs AFTER the combined pkg0+pkg1 deploy, never between.** pkg 0 and pkg 1 ship in one commit, so design steps 3 and 5 have merged; if that commit is ever split, `036b` still runs after BOTH halves are live. Running it against pre-diff word code makes every choose-word submit 500 and loses the event row | v2 | v2 | board nonce | board nonce |
| 5 | deploy **pkg 1** (word: anchor read + **anchor-nonce write** + ordering + client 409 split) | v2 | **nonce** | board nonce | board nonce |
| 6 | deploy **pkg 2** (quiz to nonce, same anchor write) | **nonce** | nonce | board nonce | board nonce |
| 7 | `db/037`: drop index concurrently `events_answer_commit_v2_uidx` | nonce | nonce | board nonce | board nonce |
| 8 | deploy **pkg 3** (connections/match anchor-nonce write + `game_type` filter) | nonce | nonce | **anchored** | crossword unchanged; connections **anchored** |

`create unique index concurrently` must complete and be verified `indisvalid` before any drop — a
failed build leaves `indisvalid = false`, enforcing nothing.

`nulls not distinct` is retained on v2 deliberately: quiz writes `boards_completed` null and can
write `student_id` null on the preserve-anonymously path.

## Client contract — three distinguishable shapes

- `{duplicate:true, correct, pointsDelta, netAfter}` — genuine replay, scored.
- `{error:'token superseded'|'token expired', retry:'refetch'}` — **no** `duplicate` field.
- `{error:...}` — otherwise.

Clients branch on `data.duplicate === true` for the scored path, and `retry === 'refetch'` to
re-fetch **without touching `roundTotals`**. Prevents the phantom wrong-answer that inflated the
round tally.

## Package 3 — connections and match

**Must apply the same write-side rekey.** Reading the anchor and still writing `tokenPayload.nonce`
is exactly the defect found in revision 1.

- **Connections** has a real `boardId` — shared `resolveTokenAnchor(sql, {studentId, gameType, boardId})`.
- **Match** has NO `board_id` (composed at request time from `itemIds`), so it keys on
  `(student_id, game_type)` alone within TTL. A justified fork of the same function, not a second
  module.
- Both add the `game_type` filter to their latest-marker reads.
- **Crossword needs no change** and must not be touched.
- Match's per-pair insert (`app/api/match/submit/route.ts:432`) has no `on conflict` clause at all,
  so dropping `db/008` and later v2 cannot break its plan.

## Enumeration of `question_answered` writers (independently verified)

Exactly three: `app/api/answer/route.ts:276`, `app/api/word/answer/route.ts:311`,
`app/api/match/submit/route.ts:436`. `scripts/` has zero; `neon-functions/` has no
`insert into events` at all; `app/api/events/route.ts` is allowlist-gated and `question_answered` is
absent from `CLIENT_EMITTABLE_EVENT_TYPES`.

## Accepted residual

**One score per `(student, item, game)` per 5-minute bucket, enforced by `events_serve_bucket_uidx`.**
A student who waits out a bucket re-scores an item — bounded at 12/hour/item, each requiring a real
answer, and indistinguishable from diligent spaced practice. Two concurrent submits for *different*
items are independent and both score — correct. The only honest lever for a harder cap is content
volume, not a guard. Detect rather than prevent: `group by actor_key, content_item_id having
count(*) > 5` in the analysis pass.

**Bucket-boundary straddle (22 Aug 2026, query-amplification rework).** `events_serve_bucket_uidx` is
keyed on `serve_bucket`, a value computed independently by each request from its own wall-clock time
(`computeServeBucket`) — it is not a property of the item. Two GETs for the same `(student, item,
game_type)` that land on either side of an epoch-aligned bucket boundary compute two *different*
`serve_bucket` values, so each inserts its own marker under a different index slot: bucket N gets one
live marker, bucket N+1 gets a second, independent one. Both are real, both are redeemable, and each
redemption is real play — so the item can score twice within a few seconds of real wall-clock time
instead of the nominal 5-minute spacing. This is **explicitly not fixed**: it is the same mechanism
as the "waits out a bucket" residual above, just compressed to the width of the boundary-straddle
window instead of a full bucket, and the amortised rate is unchanged — still bounded at 12/hour/item,
since a student can straddle at most one boundary per bucket. Bunching, not amplification: nothing
about this rework changes how many times an item can be scored per hour, only how the scores can
cluster in time. Widening the bucket to absorb it would trade this for the lockout case (Rule 1b)
biting harder, which is the worse direction. Detected the same way as the residual above.
