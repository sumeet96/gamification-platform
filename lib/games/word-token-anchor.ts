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
import type { ExperimentalArm } from '../game/experimental-arm.ts'
import { resolveArmLever, resolveArmTimeDose } from '../game/experimental-arm.ts'
import { resolveRoundTimeLimit } from '../game/round-lever.ts'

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

export interface WordServeTiming {
  lever: 'time' | 'none'
  timeLimit: number | null
}

/** Choose Word uses one fixed server-owned window per served item. It does
 * not consult client session/round or answer history: those values can be
 * rotated by the caller and cannot define an experimental deadline. */
export function resolveWordServeTiming(arm: ExperimentalArm | null): WordServeTiming {
  const lever = resolveArmLever(arm)
  return {
    lever: lever === 'time' ? 'time' : 'none',
    timeLimit: lever === 'time' ? resolveRoundTimeLimit(lever, resolveArmTimeDose(arm), [], 'item') : null,
  }
}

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
  lever: 'time' | 'none'
  timeLimit: number | null
  deadlineAtMs: number | null
  expiresAtMs: number
}

/** A recoverable, still-open Word attempt. The question payload deliberately
 * contains only the shuffled option set; the term itself stays server-only. */
export interface PendingWordServeAnchor extends WordTokenAnchor {
  itemId: string
  expired: boolean
  remainingTimeSeconds: number | null
  question: {
    clue: string
    options: string[]
  }
}

export type LoadPendingWordServeAnchorResult =
  | { outcome: 'found'; anchor: PendingWordServeAnchor }
  | { outcome: 'none' | 'error' }

function shuffledOptions(term: string, distractors: string[]): string[] {
  const options = [term, ...distractors.slice(0, 3)]
  for (let index = options.length - 1; index > 0; index--) {
    const next = Math.floor(Math.random() * (index + 1))
    ;[options[index], options[next]] = [options[next], options[index]]
  }
  return options
}

/**
 * Resolve the one open attempt for an enrollment before choosing from the
 * active release. This joins the marker to its own still-published release,
 * rather than courses.active_content_release_id, so publication cannot make a
 * previously served item disappear. Never expose the stored term/answer.
 */
export async function loadPendingWordServeAnchor(
  sql: Sql,
  studentId: string,
  courseId: string,
): Promise<LoadPendingWordServeAnchorResult> {
  try {
    const rows = (await sql`
      select s.id, s.question_id as nonce, s.content_item_id,
             extract(epoch from s.created_at) as created_at_iat,
             s.lever, s.time_limit, s.answer_deadline_at, s.answer_expires_at,
             (s.answer_expires_at <= clock_timestamp()) as expired,
             case when s.answer_deadline_at is null then null
               else greatest(0, ceil(extract(epoch from (s.answer_deadline_at - clock_timestamp())))::int)
             end as remaining_time_seconds,
             ci.clue, ci.term, ci.distractors
      from events s
      join content_items ci on ci.id = s.content_item_id
      join content_releases cr on cr.id = ci.content_release_id
        and cr.course_id = s.course_id and cr.published_at is not null
      where s.event_type = 'board_token_issued'
        and s.game_type = 'choose-word'
        and s.student_id = ${studentId}
        and s.course_id = ${courseId}::bigint
        and s.lever in ('time', 'none')
        and s.answer_consumed_at is null
        and s.answer_invalidated_at is null
      order by s.id asc
      limit 1
    `) as Array<AnchorRow & {
      content_item_id: string
      expired: boolean
      remaining_time_seconds: number | null
      clue: string | null
      term: string | null
      distractors: unknown
    }>
    const row = rows[0]
    if (!row) return { outcome: 'none' }
    if (
      row.nonce === null || row.answer_expires_at === null
      || (row.lever !== 'time' && row.lever !== 'none')
      || typeof row.clue !== 'string' || row.clue.trim() === ''
      || typeof row.term !== 'string' || row.term.trim() === ''
      || !Array.isArray(row.distractors) || row.distractors.length < 3
      || !row.distractors.slice(0, 3).every((value) => typeof value === 'string' && value.trim() !== '')
      || (row.lever === 'time' && (
        typeof row.time_limit !== 'number' || row.time_limit <= 0 || row.answer_deadline_at === null
      ))
      || (row.lever === 'none' && (row.time_limit !== null || row.answer_deadline_at !== null))
    ) return { outcome: 'error' }
    return {
      outcome: 'found',
      anchor: {
        id: String(row.id),
        nonce: row.nonce,
        itemId: row.content_item_id,
        createdAtIat: Math.floor(Number(row.created_at_iat)),
        lever: row.lever,
        timeLimit: typeof row.time_limit === 'number' ? row.time_limit : null,
        deadlineAtMs: row.answer_deadline_at === null ? null : new Date(row.answer_deadline_at).getTime(),
        expiresAtMs: new Date(row.answer_expires_at).getTime(),
        expired: row.expired,
        remainingTimeSeconds: typeof row.remaining_time_seconds === 'number' ? row.remaining_time_seconds : null,
        question: { clue: row.clue, options: shuffledOptions(row.term, row.distractors as string[]) },
      },
    }
  } catch (err) {
    console.error('word-token-anchor: pending attempt lookup failed', err)
    return { outcome: 'error' }
  }
}

type AnchorRow = {
  id: string | number
  nonce: string | null
  created_at_iat: string | number
  lever: string | null
  time_limit: number | null
  answer_deadline_at: string | Date | null
  answer_expires_at: string | Date | null
}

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
  params: { studentId: string; itemId: string; gameType: string }
): Promise<WordTokenAnchor | null> {
  try {
    const rows = (await sql`
      select s.id as id, s.question_id as nonce, extract(epoch from s.created_at) as created_at_iat,
             s.lever, s.time_limit, s.answer_deadline_at, s.answer_expires_at
      from events s
      where s.event_type = 'board_token_issued' and s.game_type = ${params.gameType}
        and s.student_id = ${params.studentId} and s.content_item_id = ${params.itemId}
        and s.answer_expires_at > clock_timestamp()
        and s.answer_consumed_at is null and s.answer_invalidated_at is null
      order by s.id asc
      limit 1
    `) as AnchorRow[]
    if (rows.length === 0) return null
    const r = rows[0]
    if (r.nonce === null || r.answer_expires_at === null || (r.lever !== 'time' && r.lever !== 'none')) return null
    return {
      id: String(r.id),
      nonce: r.nonce,
      createdAtIat: Math.floor(Number(r.created_at_iat)),
      lever: r.lever,
      timeLimit: typeof r.time_limit === 'number' ? r.time_limit : null,
      deadlineAtMs: r.answer_deadline_at === null ? null : new Date(r.answer_deadline_at).getTime(),
      expiresAtMs: new Date(r.answer_expires_at).getTime(),
    }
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
export type ServeMarkerResult =
  | { outcome: 'inserted'; anchor: WordTokenAnchor }
  | { outcome: 'conflict' }
  | { outcome: 'error' }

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
    round: number
    lever: 'time' | 'none'
    timeLimit: number | null
  }
): Promise<ServeMarkerResult> {
  try {
    const rows = (await sql`
      insert into events
        (session_id, student_id, course_id, event_type, game_type, question_id,
         content_item_id, serve_bucket, round, lever, time_limit,
         answer_deadline_at, answer_expires_at)
      values
        (${params.sessionId}, ${params.studentId}, ${params.courseId}, ${BOARD_TOKEN_ISSUED_EVENT_TYPE},
         ${params.gameType}, ${params.nonce}, ${params.itemId}, ${params.serveBucket},
         ${params.round}, ${params.lever}, ${params.timeLimit},
         case when ${params.timeLimit}::int is null then null
              else clock_timestamp() + make_interval(secs => ${params.timeLimit}::int) end,
         case when ${params.timeLimit}::int is null then clock_timestamp() + interval '24 hours'
              else clock_timestamp() + interval '5 minutes' end)
      on conflict do nothing
      returning id, question_id as nonce, extract(epoch from created_at) as created_at_iat,
                lever, time_limit, answer_deadline_at, answer_expires_at
    `) as AnchorRow[]
    if (rows.length === 0) return { outcome: 'conflict' }
    const row = rows[0]
    if (row.nonce === null || row.answer_expires_at === null || (row.lever !== 'time' && row.lever !== 'none')) {
      return { outcome: 'error' }
    }
    return {
      outcome: 'inserted',
      anchor: {
        id: String(row.id),
        nonce: row.nonce,
        createdAtIat: Math.floor(Number(row.created_at_iat)),
        lever: row.lever,
        timeLimit: typeof row.time_limit === 'number' ? row.time_limit : null,
        deadlineAtMs: row.answer_deadline_at === null ? null : new Date(row.answer_deadline_at).getTime(),
        expiresAtMs: new Date(row.answer_expires_at).getTime(),
      },
    }
  } catch (err) {
    console.error('word-token-anchor: serve-marker insert failed', err)
    return { outcome: 'error' }
  }
}

export type ExpireElapsedWordAttemptResult =
  | { outcome: 'expired' | 'replay' | 'pending' | 'invalid'; pointsDelta: number | null; netAfter: number | null }

/** Atomically turn an elapsed timed attempt into its required wrong answer.
 * The database, rather than the caller clock, decides whether the deadline
 * has passed while holding the one-open marker row lock. */
export async function expireElapsedWordAttempt(
  sql: Sql,
  params: { studentId: string; courseId: string; wrongPoints: number },
): Promise<ExpireElapsedWordAttemptResult | null> {
  try {
    const rows = (await sql`
      select outcome, points_delta, net_after
      from expire_elapsed_word_attempt(
        ${params.studentId}, ${params.courseId}::bigint, ${params.wrongPoints}
      )
    `) as Array<{ outcome: string; points_delta: number | null; net_after: number | null }>
    const row = rows[0]
    if (!row || !['expired', 'replay', 'pending', 'invalid'].includes(row.outcome)) return null
    return {
      outcome: row.outcome as ExpireElapsedWordAttemptResult['outcome'],
      pointsDelta: row.points_delta,
      netAfter: row.net_after,
    }
  } catch (err) {
    console.error('word-token-anchor: elapsed-attempt finalization failed', err)
    return null
  }
}

export interface WordAnswerCommitParams {
  nonce: string
  actorKey: string
  courseId: string
  itemId: string
  submittedText: string | null
  mode: string | null
  difficultyLevel: number | null
  answerCorrect: boolean
  correctPoints: number
  wrongPoints: number
}

export interface WordAnswerCommitResult {
  outcome: 'inserted' | 'replay' | 'invalid'
  isCorrect: boolean | null
  pointsDelta: number | null
  netAfter: number | null
}

/** One call is one PostgreSQL transaction. db/047 locks the nonce-bound serve
 * marker and decides deadline expiry inside the same transaction that writes
 * the answer, so neither transport timing nor a client field can race it. */
export async function commitWordAnswer(sql: Sql, params: WordAnswerCommitParams): Promise<WordAnswerCommitResult | null> {
  try {
    const rows = (await sql`
      select outcome, is_correct, points_delta, net_after
      from commit_word_answer(
        ${params.nonce}, ${params.actorKey}, ${params.courseId}, ${params.itemId},
        ${params.submittedText}, ${params.mode}, ${params.difficultyLevel},
        ${params.answerCorrect}, ${params.correctPoints}, ${params.wrongPoints}
      )
    `) as Array<{
      outcome: string
      is_correct: boolean | null
      points_delta: number | null
      net_after: number | null
    }>
    const row = rows[0]
    if (!row || (row.outcome !== 'inserted' && row.outcome !== 'replay' && row.outcome !== 'invalid')) return null
    return {
      outcome: row.outcome,
      isCorrect: row.is_correct,
      pointsDelta: row.points_delta,
      netAfter: row.net_after,
    }
  } catch (err) {
    console.error('word-token-anchor: atomic answer commit failed', err)
    return null
  }
}
