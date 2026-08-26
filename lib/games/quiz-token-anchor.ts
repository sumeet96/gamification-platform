// Package 2 of the rotating-session_id/round fix
// (docs/architecture/answer-scoring-anchor-design.md, "Rule 1 -- the commit
// resolves its own nonce" and "Rule 1b -- constrain the SUPPLY of markers
// with an index"). This module holds the ONE query both
// app/api/answer/route.ts (the write-side rekey -- the actual security
// fix) and app/api/questions/route.ts (a serve-side re-issue yield
// optimisation) run, so the two call sites can never drift apart
// on what counts as "the live anchor for this item."
//
// THE ANCHOR: the oldest still-live `board_token_issued` marker for
// (student, item, game type) that has not yet been redeemed by a matching
// `question_answered.answer_nonce`. "Oldest" (`order by s.id asc`) and
// "not yet redeemed" (`not exists (... r.answer_nonce = s.question_id)`)
// together are what let N concurrently-minted tokens for the same item
// collapse onto ONE index slot at commit time.
//
// Node's native TS test runner doesn't resolve the "@/*" tsconfig alias the
// route files use, so this stays a plain relative import, same convention as
// lib/games/word-token-anchor.ts and lib/games/crossword-serve-anchor.ts.

import type { NeonQueryFunction } from '@neondatabase/serverless'
import { BOARD_TOKEN_ISSUED_EVENT_TYPE } from '../auth/board-token.ts'

type Sql = NeonQueryFunction<false, false>

// ITEM-scoped TTL: 5 minutes, matching choose-word (word-token-anchor.ts).
// Questions are answered in seconds (item-level timing caps around 20s).
// MUST equal `SERVE_BUCKET_MS` below (in seconds).
export const ITEM_TOKEN_TTL_SECONDS = 5 * 60

// The width of a `serve_bucket` slot, in milliseconds --
// `computeServeBucket` below buckets "now" into one of these. MUST be >=
// `ITEM_TOKEN_TTL_SECONDS * 1000`.
export const SERVE_BUCKET_MS = ITEM_TOKEN_TTL_SECONDS * 1000

/**
 * `serve_bucket` is computed here, in TypeScript, and NEVER in SQL --
 * `now()` is STABLE (not IMMUTABLE) and cannot appear in an index predicate
 * or expression at all, and `date_trunc(text, timestamptz)` is STABLE too
 * (it depends on `TimeZone`); only the `timestamp` overload is IMMUTABLE.
 * An explicitly written column removes the subtlety and keeps the bucket a
 * plain, auditable value in the row. `nowMs` defaults to `Date.now()` for
 * every real caller; the parameter exists so this stays pure and testable
 * without faking the system clock.
 */
export function computeServeBucket(nowMs: number = Date.now()): string {
  return new Date(Math.floor(nowMs / SERVE_BUCKET_MS) * SERVE_BUCKET_MS).toISOString().slice(0, 16)
}

export interface QuizTokenAnchor {
  id: string
  nonce: string
  /** Unix seconds -- the anchor marker's own `created_at`, truncated to the
   *  second. */
  createdAtIat: number
}

type AnchorRow = { id: string | number; nonce: string | null; created_at_iat: string | number }

/**
 * Resolves the anchor `board_token_issued` marker for one (student, item,
 * game type) triple. Returns null on ANY lookup failure OR a genuine
 * miss (no eligible marker) -- callers must distinguish their own fail-open
 * vs fail-closed posture; this function itself never fabricates a result.
 *
 * app/api/answer/route.ts is the fail-CLOSED caller (Rule 1: a null
 * anchor here is a 409, never a fallback to the presented token's own
 * nonce). app/api/questions/route.ts is fail-OPEN (a null anchor there
 * means "no live marker to re-issue against, mint a fresh one").
 */
export async function resolveQuizTokenAnchor(
  sql: Sql,
  params: { studentId: string; itemId: string; gameType: string; ttlSeconds: number }
): Promise<QuizTokenAnchor | null> {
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
    console.error('quiz-token-anchor: anchor lookup failed', err)
    return null
  }
}

/** Outcome of `insertQuizServeMarker` -- three-valued:
 *  - 'inserted': won supply race
 *  - 'conflict': concurrent GET holds supply, re-read anchor
 *  - 'error': genuine driver failure */
export type ServeMarkerOutcome = 'inserted' | 'conflict' | 'error'

/**
 * Rule 1b supply-side fix: resolve-or-insert against db/035's
 * `events_serve_bucket_uidx` on `(student_id, content_item_id, game_type, serve_bucket)`.
 */
export async function insertQuizServeMarker(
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
    console.error('quiz-token-anchor: serve-marker insert failed', err)
    return 'error'
  }
}
