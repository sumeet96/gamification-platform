// Package A6, time-lever slice, HIGH 2 fix (8 Aug 2026 adversarial review):
// closes the "re-GET resets the clock and the check budget" exploit found in
// both independent reviews of the time-lever diff.
//
// THE BUG: app/api/crossword/board/route.ts's GET writes a FRESH
// `board_served` row (with a brand-new nonce) every time it is called, and
// with one live board `selectCrosswordBoard` keeps returning that same board.
// The old submit/route.ts scored `serverElapsedMs` and `checksUsed` purely
// off the CURRENT token's own nonce -- so a student could GET, solve offline
// for 20 minutes, GET again (which also supersedes the first token via the
// existing board_token_issued/isTokenCurrent check, so the student MUST
// submit with the fresh nonce), and submit: the server would see a ~2-second
// elapsed and a brand-new, unspent check budget, even though the actual grid
// was solved over 20 minutes with the first budget already exhausted.
//
// THE FIX, in two layers, same pure/glue split as crossword.ts/crossword-
// lever.ts: the pure decision functions below are DB-free and unit-tested
// directly on plain numbers; `resolveCrosswordServeAnchor` is the DB-touching
// glue app/api/crossword/submit/route.ts actually calls, which fetches
// candidate rows (elapsed times computed server-side inside Postgres, never
// via this app server's own clock -- same "no clock skew" posture as the
// original serverElapsedMs lookup it replaces) and folds them through the
// pure functions.
//
// SECOND FIX (8 Aug 2026, two independent adversarial reviews of the
// per-letter-check diff, HIGH 2): the FIRST fix above still scoped
// `checksUsed`/`checkedWrongEntries` to `resolveServeAnchor`'s chosen anchor
// -- the OLDEST *un-completed* `board_served` row -- which reintroduced a
// budget reset through a different door. `complete` marks that anchor row
// completed (a `board_complete` row sharing its nonce); an empty-grid
// completion costs nothing (scoreBoard on an all-not-attempted board is 0
// net), so a student could check every entry (spending the whole budget),
// `complete` with nothing filled in, then GET again -- the exhausted anchor
// row is now `completed` and drops out of `resolveServeAnchor`'s candidate
// list, so the fresh GET's own brand-new row anchors instead, and every
// check spent under the old anchor reads as "before this cycle" and stops
// counting. Four ~10-second repeats of that cycle extracted every answer on
// a 22-entry board under the THEN-shipped design, where EVERY check was
// full-auto-correct. TTL-wide scoping (`checksSpentWithinTtl`/
// `checkedWrongEntriesWithinTtl`, since superseded -- see THIRD FIX) closed
// that by counting every check_spent row for this (student, board) inside
// the token TTL of now, irrespective of completion.
//
// THIRD FIX (9 Aug 2026, four-finding adversarial review of the two-tier
// check-mechanic diff, HIGH 1/HIGH 2/MED 3): TTL-wide scoping over-corrected.
// It stopped the SECOND FIX's exploit, but at the cost of scoping the check
// budget and the forced-wrong set to the token's 30-minute TTL instead of to
// one "keep going -> next round" cycle -- round 2 on the SAME board (a fresh
// `board_served` row, same board_id, well within the TTL) inherited round
// 1's exhausted budget and its hard-checked-wrong flags, corrupting round
// 2's `checkBonus`/`checks_used`/grading and the client's promised
// free-check count (see app/api/crossword/board/route.ts and
// app/games/crossword/page.tsx). The two-tier rework itself changes the
// cost/benefit of the SECOND FIX's exploit: a reset cycle can now extract at
// most `hardCheckBudget` (3) entries' letters, never the whole board, and it
// costs the student a genuinely COMPLETED round logged with negative net
// (accrual, checkBonus, and the perfect bonus are all forfeited by
// completing with an empty/mostly-empty grid) -- a real, logged cost, not a
// free reset. That trade is accepted (explicit user design call, this
// review), so `checksUsed`/`checkedWrongEntries` move BACK to the FIRST
// FIX's `checksSpentSinceAnchor`/`checkedWrongEntriesSinceAnchor` shape --
// cutting on "at or after the anchor's own elapsed", not the whole TTL --
// now carrying the SECOND FIX's tier-awareness (`CheckSpentRecord.tier`)
// forward with it. This is NOT simply deleting the SECOND FIX: cutting on
// the anchor's own elapsed, rather than on the anchor's NONCE, is what keeps
// a mid-cycle re-GET (an innocent page refresh before completing, which
// mints a fresh token/nonce but leaves the OLD `board_served` row -- and
// therefore the anchor -- un-completed) from resetting the budget either:
// checks spent after the refresh carry a SMALLER elapsed-since-now than the
// still-un-completed anchor's own, so they still count. Only a genuine
// `board_complete` -- which is what actually retires a `board_served` row
// from `resolveServeAnchor`'s eligible set and moves the anchor to a fresh
// row with its own small elapsed -- starts a new budget cycle. Do not
// re-widen this back to the whole TTL window; see this review's report for
// why that is no longer the right trade now that the check mechanic caps
// exposure at 3 entries per reset.
//
// SECOND-OPINION REVIEW FIX (9 Aug 2026, HIGH finding on the two-tier check
// diff): this file's anchor is now ALSO the concurrency-lock key for
// app/api/crossword/submit/route.ts's `check` handler, not just the budget/
// forced-wrong scope above. The lock (db/018's `check_ordinal`) used to be
// counted and enforced per REQUEST TOKEN nonce (`question_id =
// tokenPayload.nonce`) -- the accompanying comment argued a nonce is
// "cryptographically random and never reused" so a concurrent burst could
// only ever race under ONE live nonce. That reasoning was wrong: a client can
// mint a FRESH nonce at will, cheaply and repeatedly, by re-hitting the board
// GET endpoint before any check commits -- `isTokenCurrent` only rejects
// STALE nonces, never concurrently-issued ones. Pre-minting N nonces and
// firing N concurrent hard-check POSTs, one per nonce, made every request
// read its OWN nonce's zero pre-increment check_spent count, pass the budget
// gate, and compute `check_ordinal = 1` under its own distinct nonce -- the
// unique index never collided, so every request won and leaked real
// `correctLetter` values, bounded only by how many connections the attacker
// opened.
//
// THE FIX: `resolveCheckSpentOrdinal` below counts (and
// app/api/crossword/submit/route.ts's `check` handler now writes) against
// the ANCHOR's own nonce (`ServeAnchor.nonce` above), not the current
// request's token nonce. Every concurrent request in the same serve cycle --
// however many fresh nonces it minted along the way -- resolves the SAME
// anchor (`resolveServeAnchor`'s "oldest un-completed serve" rule does not
// depend on which nonce the current request happens to carry), so they all
// read the same pre-increment count, compute the SAME ordinal, and race for
// ONE slot in db/020's `(check_anchor_nonce, check_ordinal)` unique index --
// exactly the collision db/018's nonce-keyed index could never produce. A
// genuine new round still gets a fresh lock key for the same reason the
// budget gate already resets at a real `board_complete`: the anchor itself
// moves to a fresh, small-elapsed `board_served` row (see the THIRD FIX
// above), so the new cycle's `check_anchor_nonce` differs from the old one
// and ordinals start over at 1 -- no lockout, same as the budget.
//
// db/018's `check_ordinal` column and its `(question_id, check_ordinal)`
// index are NOT dropped (migrations here are additive-only) -- they are just
// no longer the operative lock. They stay harmless: `question_id` still holds
// the requesting call's own token nonce (unchanged, still useful as an audit
// trail of which specific token redeemed a given check), and since a nonce is
// never reused, that index can never spuriously reject a legitimate insert --
// it just no longer PREVENTS the exploit above, which is why db/020 exists.
//
// FOURTH FIX (9 Aug 2026, ESCALATED review of the two-tier check diff, HIGH
// finding): db/018/db/020 made the check_spent INSERT itself a lock against
// two requests computing the SAME ordinal -- but the GATE deciding whether a
// request reaches that insert at all (app/api/crossword/submit/route.ts's
// `check` handler: read `checksUsedBefore`, compare to `budget`, derive
// `tier` from `checksUsedBefore + 1`) was still a bare, unlocked SELECT. A
// unique index can only reject two requests that land on the IDENTICAL
// ordinal, which needs near-simultaneous reads -- the NORMAL case is a
// STAGGERED burst, where each request reads a slightly higher live count
// than the last (earlier requests in the burst have already committed) and
// each computes its OWN distinct ordinal, so none collide and all commit
// past the stated budget. Worse, `tier` was derived from that same stale
// snapshot: a burst arriving right after the 3 soft checks were spent could
// have EVERY request independently read `checksUsedBefore = 3` (or higher,
// staggered) and compute `tier = 'hard'` for a different named entry each --
// an answer-key oracle bounded only by burst size, not the stated
// 3-hard-check budget.
//
// THE FIX: stop reading-then-deciding. `claimCrosswordCheckSlot` below
// replaces the read-then-compare gate with ONE atomic statement against the
// anchor's own `board_served` row (db/021's `checks_claimed` column):
//   update events set checks_claimed = checks_claimed + 1
//     where id = <anchor row id> and checks_claimed < <budget>
//     returning checks_claimed
// Postgres row-locks the target row for the statement's lifetime, so two
// concurrent claims against the SAME row cannot interleave -- the second
// waits for the first's lock and then re-reads the just-committed value
// before applying its own increment. There is no gap for a staggered burst
// to exploit, and the RETURNED value is both the check's ordinal and (via
// checkTierForOrdinal) its tier -- neither is ever read separately or ahead
// of the claim again. The `checks_claimed < budget` guard means a claim past
// the budget returns zero rows (exhausted) rather than an over-count, so at
// most `softCheckBudget + hardCheckBudget` claims -- and therefore at most
// `hardCheckBudget` letter-bearing hard responses -- can ever succeed for
// one serve cycle, however large the concurrent burst. `resolveCheckSpentOrdinal`
// (the read-only ordinal counter this supersedes) is removed outright, not
// kept alongside -- it was the exact mechanism this fix deletes, and leaving
// it in place as dead code would misdescribe which gate is actually
// operative (db/018/db/020's column/index themselves stay, additive-only,
// still written for audit-trail purposes -- see submit/route.ts's header).
//
// FIFTH FIX, SAME REVIEW (HIGH finding #2): board_complete used to be
// inserted keyed to `tokenPayload.nonce` -- the CURRENT request's own token
// nonce -- while `resolveServeAnchor` above anchors a cycle to the OLDEST
// un-completed `board_served` row. An ordinary mid-board page refresh mints
// a fresh `board_served` row and nonce; `isTokenCurrent` then requires the
// eventual completion to be submitted under THAT fresher token, not the
// original one -- so completing wrote a board_complete row matching the
// REFRESHED nonce, never the anchor's own. The anchor row stayed "oldest
// un-completed" forever, got re-selected as the NEXT round's anchor, and
// carried round 1's exhausted budget and permanent hard-wrong flags into
// round 2 -- no attacker required, just a reload. Fixed in
// app/api/crossword/submit/route.ts by keying board_complete's `question_id`
// (and its idempotent-replay lookup) to `anchor.nonce`, not
// `tokenPayload.nonce` -- consistent with how the check lock above was
// already re-keyed to the anchor rather than the request's own token.
//
// Node's native TS test runner doesn't resolve the "@/*" tsconfig alias the
// route files use, so this stays plain relative imports, same as
// crossword-lever.ts.

import type { NeonQueryFunction } from '@neondatabase/serverless'

type Sql = NeonQueryFunction<false, false>

/** One candidate `board_served` row for a (student, board) pair, as seen
 *  from "now": `id` is the row's own `events.id` (bigserial, opaque here --
 *  only ever used for an exact-row equality match by claimCrosswordCheckSlot
 *  below, never for arithmetic), `elapsedMs` is `now() - created_at`,
 *  computed SERVER-SIDE in Postgres by the caller (never derived from this
 *  app server's own clock), and `completed` is whether this specific nonce
 *  already has a matching `board_complete` row -- a serve whose OWN cycle
 *  already scored is never a valid anchor for a DIFFERENT, currently
 *  in-flight completion. */
export interface ServedCandidate {
  id: string
  nonce: string
  elapsedMs: number
  completed: boolean
}

export interface ServeAnchor {
  id: string
  nonce: string
  elapsedMs: number
}

/**
 * Pick the anchor `board_served` row for one (student, board) "cycle": the
 * OLDEST un-completed serve that is still within the board token's own TTL
 * of "now" (`ttlMs`). This is deliberately the EARLIEST eligible row, not the
 * latest -- a re-GET always mints a new nonce/token, but the scored elapsed
 * time must reflect when the student was FIRST handed this board, not
 * whichever GET happens to be freshest at submit time (that is exactly the
 * exploit this module exists to close).
 *
 * Bounding to `ttlMs` is what keeps a genuine, long-abandoned attempt from
 * permanently pinning a tight window: a serve older than the TTL is treated
 * as expired (its own board token would no longer even pass
 * `readBoardToken`'s TTL check), so it drops out of eligibility and a later,
 * genuinely-fresh serve anchors normally -- a student who takes a real break
 * and comes back is scored on their new attempt, never locked out (package
 * A1's 8-board lockout is the standing cautionary example for this class of
 * bug).
 *
 * Returns null when there is no eligible candidate at all -- structurally
 * "should not happen" for a legitimately-issued, unexpired token (GET always
 * inserts a `board_served` row alongside the token it issues, see
 * board/route.ts), so callers treat null as a hard failure, not a fallback.
 */
export function resolveServeAnchor(ttlMs: number, served: readonly ServedCandidate[]): ServeAnchor | null {
  const eligible = served.filter((r) => !r.completed && r.elapsedMs <= ttlMs)
  if (eligible.length === 0) return null
  // The OLDEST serve has the LARGEST elapsed-since-now.
  const anchor = eligible.reduce((oldest, r) => (r.elapsedMs > oldest.elapsedMs ? r : oldest))
  return { id: anchor.id, nonce: anchor.nonce, elapsedMs: anchor.elapsedMs }
}

/**
 * How many `check_spent` events actually belong to the anchored cycle (THIRD
 * FIX -- see this file's header): every check whose own elapsed-since-now is
 * SHORTER THAN OR EQUAL TO the anchor's (i.e. it happened at or after the
 * anchor's own serve, whether under the anchor's own nonce or a later
 * refreshed one from a mid-cycle re-GET) counts against the ONE shared budget
 * for this cycle. A check that happened BEFORE the anchor was even served
 * belongs to an earlier, already-completed cycle and must not count -- that
 * is exactly what lets a genuine round boundary (a `board_complete` that
 * retires the old anchor and lets a fresh, small-elapsed row take over) reset
 * the budget, while a same-cycle re-GET (which leaves the anchor un-completed
 * and therefore unchanged) does not.
 */
export function checksSpentSinceAnchor(anchorElapsedMs: number, checkSpentElapsedMs: readonly number[]): number {
  return checkSpentElapsedMs.filter((e) => e <= anchorElapsedMs).length
}

/** One committed `check_spent` row, as relevant to forced-wrong grading.
 *  `tier` (added 8 Aug 2026, two-tier check-mechanic rework) is the row's
 *  persisted `check_tier` (db/019) -- 'soft' | 'hard' | null. `null` covers
 *  pre-migration rows only (this project's pre-pilot dev/live-verification
 *  data, never real research data -- see db/019's header); a null tier is
 *  treated the same as 'soft' below (never force-flagged), the conservative
 *  direction for old rows the two-tier design never actually applied to. */
export interface CheckSpentRecord {
  contentItemId: string
  elapsedMs: number
  correct: boolean
  tier: 'soft' | 'hard' | null
}

/**
 * Which entries, WITHIN THE ANCHORED CYCLE (THIRD FIX -- same
 * elapsed-since-anchor cutoff as checksSpentSinceAnchor above, for the same
 * reason: a same-cycle re-GET must not clear a flag, but a genuine round
 * boundary must), carry at least one committed check_spent row with
 * is_correct = false AND check_tier = 'hard' -- these must grade 'wrong' at
 * completion regardless of what the grid currently holds
 * (lib/games/crossword.ts's applyCheckedWrongOverride), because a hard
 * check's full auto-correction means a checked-wrong entry's cells now hold
 * the right letters. A SOFT check's wrong result is DELIBERATELY EXCLUDED
 * here (two-tier check-mechanic rework, 8 Aug 2026, explicit user design
 * call): a soft check reveals only a right/wrong mask, never letters, and
 * carries no penalty -- the student can fix a soft-checked-wrong entry
 * themselves and still score full credit, so it must never land in this set.
 * A single entry can be checked more than once (repeat-checking is a
 * documented, deliberate simplification, see submit/route.ts's header); ANY
 * wrong HARD check within the anchored cycle is enough to permanently flag
 * the entry, even if a later check of the same entry (soft or hard) came
 * back correct.
 */
export function checkedWrongEntriesSinceAnchor(
  anchorElapsedMs: number,
  records: readonly CheckSpentRecord[]
): ReadonlySet<string> {
  const wrong = new Set<string>()
  for (const r of records) {
    if (r.elapsedMs <= anchorElapsedMs && !r.correct && r.tier === 'hard') wrong.add(r.contentItemId)
  }
  return wrong
}

type ServedRow = {
  id: string | number | null
  nonce: string | null
  elapsed_ms: number | string | null
  completed: boolean | null
}
type CheckRow = {
  elapsed_ms: number | string | null
  content_item_id: string | null
  is_correct: boolean | null
  check_tier: string | null // db/019 -- 'soft' | 'hard' | null (pre-migration rows), constrained by events_check_tier_check
}

function toElapsedMs(raw: number | string | null): number | null {
  if (raw === null) return null
  return Math.max(0, Math.round(Number(raw)))
}

/**
 * DB-touching glue: resolves the anchor `board_served` row and the checks
 * spent within that same anchored cycle (THIRD FIX -- see this file's header)
 * for one (student, board) pair -- `elapsedMs`/`timeBonus` AND
 * `checksUsed`/`checkedWrongEntries` are now governed by the SAME anchor, in
 * two bounded, indexed (db/016) queries. Returns null on any lookup failure OR
 * a genuine missing anchor (see `resolveServeAnchor`'s docstring) -- callers
 * must fail CLOSED (500) on null, never fabricate a checksUsed/elapsed value,
 * because both are load-bearing for scoring (checkBonus, timeBonus) and for
 * the check-budget gate itself.
 */
export async function resolveCrosswordServeAnchor(
  sql: Sql,
  studentId: string,
  boardId: string,
  ttlSeconds: number
): Promise<(ServeAnchor & { checksUsed: number; checkedWrongEntries: ReadonlySet<string> }) | null> {
  let servedRows: ServedRow[]
  try {
    servedRows = (await sql`
      select
        bs.id as id,
        bs.question_id as nonce,
        extract(epoch from (now() - bs.created_at)) * 1000 as elapsed_ms,
        exists (
          select 1 from events bc
          where bc.event_type = 'board_complete' and bc.question_id = bs.question_id
        ) as completed
      from events bs
      where bs.event_type = 'board_served'
        and bs.game_type = 'crossword'
        and bs.student_id = ${studentId}
        and bs.board_id = ${boardId}
        and bs.created_at >= now() - make_interval(secs => ${ttlSeconds})
    `) as ServedRow[]
  } catch (err) {
    console.error('crossword-serve-anchor: board_served lookup failed', err)
    return null
  }

  const candidates: ServedCandidate[] = servedRows
    .filter((r) => r.id !== null && r.nonce !== null && r.elapsed_ms !== null && r.completed !== null)
    .map((r) => ({
      id: String(r.id),
      nonce: r.nonce as string,
      elapsedMs: toElapsedMs(r.elapsed_ms)!,
      completed: r.completed as boolean,
    }))

  const anchor = resolveServeAnchor(ttlSeconds * 1000, candidates)
  if (!anchor) return null

  let checkRows: CheckRow[]
  try {
    checkRows = (await sql`
      select extract(epoch from (now() - created_at)) * 1000 as elapsed_ms, content_item_id, is_correct, check_tier
      from events
      where event_type = 'check_spent'
        and game_type = 'crossword'
        and student_id = ${studentId}
        and board_id = ${boardId}
        and created_at >= now() - make_interval(secs => ${ttlSeconds})
    `) as CheckRow[]
  } catch (err) {
    console.error('crossword-serve-anchor: check_spent lookup failed', err)
    return null
  }

  // Anchor-relative, not TTL-wide -- see checksSpentSinceAnchor's own
  // docstring and this file's "THIRD FIX" header note. The SQL WHERE clause
  // above still bounds checkRows to `created_at >= now() - ttlSeconds`
  // (defence in depth, same as before), but the cutoff that actually decides
  // which checks belong to THIS cycle is `anchor.elapsedMs`.
  const checkElapsed = checkRows.map((r) => toElapsedMs(r.elapsed_ms)).filter((e): e is number => e !== null)
  const checksUsed = checksSpentSinceAnchor(anchor.elapsedMs, checkElapsed)

  const checkRecords: CheckSpentRecord[] = checkRows
    .filter((r) => r.elapsed_ms !== null && r.content_item_id !== null && r.is_correct !== null)
    .map((r) => ({
      contentItemId: r.content_item_id as string,
      elapsedMs: toElapsedMs(r.elapsed_ms)!,
      correct: r.is_correct as boolean,
      // Cast, not filtered-out on an unexpected value: the DB's own
      // events_check_tier_check (db/019) already constrains this column to
      // 'soft' | 'hard' | null, so any value that reaches here is one of
      // those three by construction.
      tier: (r.check_tier === 'soft' || r.check_tier === 'hard' ? r.check_tier : null) as 'soft' | 'hard' | null,
    }))
  const checkedWrongEntries = checkedWrongEntriesSinceAnchor(anchor.elapsedMs, checkRecords)

  return { id: anchor.id, nonce: anchor.nonce, elapsedMs: anchor.elapsedMs, checksUsed, checkedWrongEntries }
}

/**
 * The outcome of attempting to atomically claim the next check-budget slot
 * for one serve cycle (FOURTH FIX -- see this file's header):
 *   - 'claimed': this call's own UPDATE won the anchor row's lock and
 *     `ordinal` is the resulting `checks_claimed` value -- 1-indexed, unique,
 *     never handed to any other caller for this same anchor row. BOTH the
 *     check's ordinal position AND its tier (via checkTierForOrdinal) must be
 *     derived from this value, never from a prior read.
 *   - 'exhausted': the `checks_claimed < budget` guard matched zero rows --
 *     the budget is genuinely spent, not a race artifact (a genuinely
 *     concurrent claim that lost the race also reads 'exhausted', same as a
 *     claim arriving after the budget was spent sequentially -- both are
 *     correctly rejected, which is the whole point of making the increment
 *     and the cap-check one indivisible statement).
 *   - 'error': the query itself failed. Callers must fail closed (no check
 *     spent, no cells), never guess an ordinal or a tier.
 */
export type ClaimCheckSlotOutcome = { outcome: 'claimed'; ordinal: number } | { outcome: 'exhausted' } | { outcome: 'error' }

/**
 * Atomically claims the next check-budget slot on the serve cycle's own
 * anchor `board_served` row (`anchorRowId` -- `ServeAnchor.id`, resolved by
 * `resolveCrosswordServeAnchor` above), replacing the old read-then-compare
 * gate (`resolveCheckSpentOrdinal`, removed by this same fix) that a
 * staggered concurrent burst could walk straight past -- see this file's
 * "FOURTH FIX" header for the full exploit and why a unique index on the
 * eventual INSERT was never enough to close it.
 *
 * The single UPDATE below is the entire fix: Postgres row-locks the target
 * `id` for the statement's lifetime, so two concurrent claims against the
 * SAME anchor row cannot interleave -- the second necessarily waits for the
 * first's lock and then evaluates `checks_claimed < budget` against the
 * FIRST's already-committed increment, not a stale pre-increment snapshot.
 * There is no read-then-write gap between "how many are claimed" and
 * "increment it" for a burst to race through, because there is no separate
 * read at all -- the guard and the increment are the same statement. A claim
 * that loses the race, or that arrives once the anchor is already at
 * `budget`, gets zero rows back (`'exhausted'`), never an over-count.
 *
 * `budget` is the TOTAL check budget (`checkBudget(entryCount, points)` --
 * soft + hard combined), the same value the caller already uses to reject
 * budget-exhausted requests. Every successful claim's `ordinal` therefore
 * falls in `[1, budget]` exactly once, so `checkTierForOrdinal(ordinal,
 * points)` downstream can never disagree with the budget this claim just
 * enforced.
 *
 * Read-only in the sense that it does not touch `check_spent` -- the caller
 * (app/api/crossword/submit/route.ts's `check` handler) still does that
 * INSERT separately, writing this claim's `ordinal` into `check_ordinal` and
 * the anchor's own nonce into `check_anchor_nonce` (db/018/db/020, kept for
 * audit-trail purposes -- their unique index is now redundant as a race
 * guard, since one anchor row's `checks_claimed` can never hand out the same
 * ordinal twice, but stays as harmless defence in depth). A claim that
 * succeeds but whose subsequent check_spent insert then fails for an
 * unrelated reason (a transient error) does cost the student that one
 * budget unit without recording anything -- an accepted, minor trade for
 * making the claim itself genuinely atomic; letters are still emitted only
 * when the claim succeeded, the tier is hard, AND the insert commits (HIGH 1
 * fix, the per-letter-check diff -- see submit/route.ts's `insertBestEffort`).
 */
export async function claimCrosswordCheckSlot(sql: Sql, anchorRowId: string, budget: number): Promise<ClaimCheckSlotOutcome> {
  try {
    const rows = (await sql`
      update events
      set checks_claimed = checks_claimed + 1
      where id = ${anchorRowId} and checks_claimed < ${budget}
      returning checks_claimed
    `) as Array<{ checks_claimed: number }>
    if (rows.length === 0) return { outcome: 'exhausted' }
    return { outcome: 'claimed', ordinal: rows[0].checks_claimed }
  } catch (err) {
    console.error('crossword-serve-anchor: check-slot claim failed', err)
    return { outcome: 'error' }
  }
}
