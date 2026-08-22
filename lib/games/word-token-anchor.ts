// Package 1 of the rotating-session_id/round fix, revision 3
// (docs/architecture/answer-scoring-anchor-design.md, "Rule 1 -- the commit
// resolves its own nonce" and "Rule 1b -- constrain the SUPPLY of markers
// with an index"). This module holds the ONE query both
// app/api/word/answer/route.ts (the write-side rekey -- the actual security
// fix) and app/api/word/question/route.ts (a serve-side re-issue yield
// optimisation, see below) run, so the two call sites can never drift apart
// on what counts as "the live anchor for this item."
//
// THE ANCHOR: the oldest still-live `board_token_issued` marker for
// (student, item, game type) that has not yet been redeemed by a matching
// `question_answered.answer_nonce`. "Oldest" (`order by s.id asc`) and
// "not yet redeemed" (`not exists (... r.answer_nonce = s.question_id)`)
// together are what let N concurrently-minted tokens for the same item
// collapse onto ONE index slot at commit time -- see the design doc's
// header for why anchoring the READ isn't enough on its own (a client can
// mint fresh nonces at will; `isTokenCurrent` only ever rejected STALE ones)
// and why the WRITE must be keyed off this same anchor, never off whichever
// nonce the current request happens to be holding.
//
// REVISION 3 -- resolving the anchor on READ was defeated by marker banking:
// `resolveWordTokenAnchor` and the marker INSERT are two separate autocommit
// HTTP statements (lib/db/client.ts has no cross-statement transaction), so N
// concurrent GETs can all see no committed anchor and all write their own
// marker for the same item. Rule 1b closes the SUPPLY side with db/035's new
// `events_serve_bucket_uidx` -- see `insertServeMarker` below, the
// resolve-or-insert glue `app/api/word/question/route.ts` now runs instead
// of an unconditional INSERT. `ITEM_TOKEN_TTL_SECONDS` (also new here) is
// what both routes now pass as `ttlSeconds` to `resolveWordTokenAnchor`
// instead of `BOARD_TOKEN_TTL_SECONDS` -- a shorter, ITEM-scoped TTL,
// separate from the 30-minute board TTL match/connections/crossword still
// use unchanged.
//
// Node's native TS test runner doesn't resolve the "@/*" tsconfig alias the
// route files use, so this stays a plain relative import, same convention as
// lib/games/crossword-serve-anchor.ts and lib/games/item-select.ts.

import type { NeonQueryFunction } from '@neondatabase/serverless'
// Relative, not '@/lib/auth/board-token' -- same reason as this file's own
// header note on the "@/*" alias: node's native TS test runner has to
// resolve this module directly.
import { BOARD_TOKEN_ISSUED_EVENT_TYPE } from '../auth/board-token.ts'

type Sql = NeonQueryFunction<false, false>

// Revision 3: a dedicated, ITEM-scoped TTL -- separate from
// `BOARD_TOKEN_TTL_SECONDS` (lib/auth/board-token.ts, 30 minutes, unchanged
// and still used by match/connections/crossword's own board tokens). Items
// here are answered in seconds (word's timed mode caps around 20s); the
// 30-minute board TTL exists for a hand-filled grid and does not transfer.
// MUST equal `SERVE_BUCKET_MS` below (in seconds) -- see that constant's own
// comment for why a bucket narrower than the TTL reopens double-scoring.
export const ITEM_TOKEN_TTL_SECONDS = 5 * 60

// Revision 3: the width of a `serve_bucket` slot, in milliseconds --
// `computeServeBucket` below buckets "now" into one of these. MUST be >=
// `ITEM_TOKEN_TTL_SECONDS * 1000`: a bucket narrower than the TTL would let a
// student hold two live, un-redeemed markers for the SAME item straddling a
// bucket boundary (one per bucket, since the supply index is keyed on
// serve_bucket) -- resolveWordTokenAnchor above always resolves the OLDER of
// the two, so redeeming it retires only the older marker, and a second
// commit against the younger, still-unredeemed one then scores again. Equal
// widths (both 5 minutes) is the design's chosen value, not the only legal
// one, but shrinking the bucket without also shrinking the TTL reopens this.
export const SERVE_BUCKET_MS = ITEM_TOKEN_TTL_SECONDS * 1000

/**
 * `serve_bucket` is computed here, in TypeScript, and NEVER in SQL --
 * `now()` is STABLE (not IMMUTABLE) and cannot appear in an index predicate
 * or expression at all, and `date_trunc(text, timestamptz)` is STABLE too
 * (it depends on `TimeZone`); only the `timestamp` overload is IMMUTABLE.
 * An explicitly written column removes the subtlety and keeps the bucket a
 * plain, auditable value in the row. `nowMs` defaults to `Date.now()` for
 * every real caller; the parameter exists so this stays pure and testable
 * without faking the system clock (tests/word-token-anchor.test.ts pins
 * specific instants against it).
 *
 * Truncated to the minute (`slice(0, 16)` of the ISO string, e.g.
 * `"2026-08-22T10:05"`) purely for readability in the row -- the actual
 * boundary is `SERVE_BUCKET_MS`-wide, aligned to the Unix epoch (which is
 * itself a multiple of every whole-minute width this project uses), so
 * bucket edges land on the clock's own 5-minute marks.
 */
export function computeServeBucket(nowMs: number = Date.now()): string {
  return new Date(Math.floor(nowMs / SERVE_BUCKET_MS) * SERVE_BUCKET_MS).toISOString().slice(0, 16)
}

export interface WordTokenAnchor {
  id: string
  nonce: string
  /** Unix seconds -- the anchor marker's own `created_at`, truncated to the
   *  second. Never "now": app/api/word/question/route.ts's serve-side
   *  re-issue passes this straight through as `issueBoardToken`'s
   *  `iatOverride` so a re-issued token's own TTL window stays in lockstep
   *  with the window this same query bounds `s.created_at` to -- see that
   *  route's header for why a fresh iat on re-issue would let the two
   *  windows drift apart. */
  createdAtIat: number
}

type AnchorRow = { id: string | number; nonce: string | null; created_at_iat: string | number }

/**
 * Resolves the anchor `board_token_issued` marker for one (student, item,
 * game type) triple, per the design doc's Rule 1 SQL verbatim (with
 * `s.created_at` also selected as a unix-seconds column, for the re-issue
 * caller's `iatOverride`). Returns null on ANY lookup failure OR a genuine
 * miss (no eligible marker) -- callers must distinguish their own fail-open
 * vs fail-closed posture; this function itself never fabricates a result.
 *
 * app/api/word/answer/route.ts is the fail-CLOSED caller (Rule 1: a null
 * anchor here is a 409, never a fallback to the presented token's own
 * nonce). app/api/word/question/route.ts is fail-OPEN (a null anchor there
 * just means "no live marker to re-issue against, mint a fresh one" -- see
 * that route's header; it is a yield optimisation, not a security boundary).
 */
export async function resolveWordTokenAnchor(
  sql: Sql,
  params: { studentId: string; itemId: string; gameType: string; ttlSeconds: number }
): Promise<WordTokenAnchor | null> {
  try {
    const rows = (await sql`
      select s.id as id, s.question_id as nonce, extract(epoch from s.created_at) as created_at_iat
      from events s
      where s.event_type = 'board_token_issued' and s.game_type = ${params.gameType}
        and s.student_id = ${params.studentId} and s.content_item_id = ${params.itemId}
        and s.created_at >= now() - make_interval(secs => ${params.ttlSeconds})
        and not exists (
          select 1 from events r
          where r.event_type = 'question_answered' and r.answer_nonce = s.question_id
        )
      order by s.id asc
      limit 1
    `) as AnchorRow[]
    if (rows.length === 0) return null
    const r = rows[0]
    if (r.nonce === null) return null
    return { id: String(r.id), nonce: r.nonce, createdAtIat: Math.floor(Number(r.created_at_iat)) }
  } catch (err) {
    console.error('word-token-anchor: anchor lookup failed', err)
    return null
  }
}

/** Outcome of `insertServeMarker` -- deliberately three-valued, not a bare
 *  boolean, so a caller can tell "a concurrent GET already holds the supply
 *  for this key, go re-read the anchor" (`conflict`) apart from a genuine
 *  driver failure (`error`), which app/api/word/question/route.ts still
 *  treats as a hard 500 the way the pre-revision-3 marker insert did -- a
 *  boolean would have collapsed both into "not inserted" and silently
 *  degraded a real outage into an infinite exclude-and-retry loop over the
 *  whole item pool. */
export type ServeMarkerOutcome = 'inserted' | 'conflict' | 'error'

/**
 * Rule 1b's supply-side fix (revision 3): the marker INSERT becomes
 * resolve-or-insert against db/035's `events_serve_bucket_uidx` on
 * `(student_id, content_item_id, game_type, serve_bucket)` -- the only thing
 * that actually serialises concurrent HTTP statements under the Neon HTTP
 * driver (see this file's header). `nonce` is the CANDIDATE nonce this call
 * is offering as the marker's `question_id` -- generated by the caller
 * (`issueBoardToken`) BEFORE calling this, since the value has to exist to
 * be inserted. If this call wins (`'inserted'`), that candidate nonce is now
 * the live marker and the caller's already-issued token is good as-is -- no
 * second round trip needed. If it loses (`'conflict'`, `ON CONFLICT DO
 * NOTHING` returned zero rows), a concurrent GET already holds the supply
 * for this exact (student, item, game type, bucket) key; the candidate
 * token/nonce this call minted is simply discarded (it was never written
 * anywhere, so there is nothing to clean up), and the caller must
 * re-`resolveWordTokenAnchor` to find out which nonce actually won and
 * re-issue against THAT anchor's own `createdAtIat` -- exactly the existing
 * serve-side re-issue path, just reached from a second door.
 *
 * N concurrent GETs for the same never-yet-marked item in the same bucket:
 * exactly one gets `'inserted'`, the other N-1 all get `'conflict'` and all
 * resolve to the SAME winning anchor on their re-read -- one marker, not N.
 */
export async function insertServeMarker(
  sql: Sql,
  params: {
    sessionId: string
    studentId: string
    courseId: string | null
    itemId: string
    gameType: string
    nonce: string
    serveBucket: string
  }
): Promise<ServeMarkerOutcome> {
  try {
    const rows = (await sql`
      insert into events
        (session_id, student_id, course_id, event_type, game_type, question_id, content_item_id, serve_bucket)
      values
        (${params.sessionId}, ${params.studentId}, ${params.courseId}, ${BOARD_TOKEN_ISSUED_EVENT_TYPE}, ${params.gameType}, ${params.nonce}, ${params.itemId}, ${params.serveBucket})
      on conflict (student_id, content_item_id, game_type, serve_bucket)
        where event_type = 'board_token_issued' and serve_bucket is not null
        do nothing
      returning question_id
    `) as Array<{ question_id: string }>
    return rows.length > 0 ? 'inserted' : 'conflict'
  } catch (err) {
    console.error('word-token-anchor: serve-marker insert failed', err)
    return 'error'
  }
}
