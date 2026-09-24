// Server-issued signed board token, originally for match-the-following
// (package A1, FIX 1). Binds a POST to /api/match/submit to the exact board
// GET /api/match/board actually issued -- without this, a client can read the
// six terms out of one board response and replay them against a fabricated
// boards_completed value for unlimited points, or poll GET repeatedly to
// isolate each clue's term by intersecting shuffled term bags.
//
// Package A5 (Connections) reuses this module as-is rather than minting a
// second token type: `boardId` (below) is the only addition, and it is
// optional so every existing match token/test is unaffected.
//
// Shares the envelope with lib/auth/session.ts rather than restating it:
// base64url JSON payload + '.' + HMAC-SHA256 signature, verified with
// timingSafeEqual, never trusted decoded-but-unverified. Both halves come from
// signPayload/verifySignedPayload there (extracted 18 Aug 2026 -- this module
// and session.ts previously carried byte-identical private copies), which also
// means board tokens are signed with SESSION_SECRET rather than a second
// secret: one key to rotate, not two. What stays local here is what actually
// differs -- the payload shape and the iat+TTL expiry rule below.

import { randomBytes } from 'node:crypto'
// Explicit .ts extension (legal only because tsconfig.json sets
// allowImportingTsExtensions + noEmit, see that file's comment): this module
// is imported directly by tests/board-token.test.ts under node's native TS
// loader, which -- unlike webpack/Next's bundler resolution -- requires the
// real file extension.
import { signPayload, verifySignedPayload } from './session.ts'

// 30 minutes: long enough that a student who genuinely takes their time filling
// six slots by hand never hits a spurious expiry, short enough that a token
// leaked via a console log or proxy isn't a standing replay risk.
export const BOARD_TOKEN_TTL_SECONDS = 30 * 60

// review-2 FIX 2: the event_type used to mark "this nonce is the current live,
// unredeemed token for this (student, session)". One marker row is written by
// app/api/match/board/route.ts per issued token; app/api/match/submit/route.ts
// reads the most recent marker for the (student, session) pair to decide
// whether a presented token has since been superseded by a newer GET, whether
// or not that newer board was ever submitted. A shared exported constant
// instead of the string literal duplicated in both routes, so they cannot
// drift out of typo-sync.
export const BOARD_TOKEN_ISSUED_EVENT_TYPE = 'board_token_issued'

export interface BoardTokenPayload {
  itemIds: string[] // sorted content_items ids that make up this board -- the token's claim
  nonce: string // random per-issue; the dedupe + replay key on submit (see submit/route.ts)
  studentId: string // the student this board was issued to, from the session cookie at issue time
  iat: number // unix seconds, issued-at
  // FIX 7: whether the board's difficulty was actually honoured (every row had a
  // non-null, ranked difficulty) or is an unranked fallback because term-item
  // calibration doesn't exist yet. Decided server-side at issue time so submit
  // cannot be tricked into logging a difficulty_level that was never honoured.
  difficultyHonored: boolean
  // Package A5 (Connections) only -- undefined for every match token. Match's
  // board is COMPOSED at request time from `itemIds` alone and has no id of
  // its own (see lib/games/match-board-select.ts's selectBoard). Connections'
  // board is a pre-authored atomic unit (connection_boards.id); carrying it
  // here lets the submit route look the board straight up instead of having
  // to re-derive "which board has exactly these 16 tile ids" via a
  // set-equality query.
  boardId?: string
  // Choose-the-right-word (db/035, package 1 of the rotating-session_id/round
  // fix) only -- undefined for every match/connections token. Lets
  // app/api/word/answer/route.ts refuse a token minted by a DIFFERENT game's
  // serve route (e.g. a quiz token, once package 2 mints one) from being
  // redeemed at this route -- the token's item id and student binding alone
  // don't carry which route is allowed to accept it. Deliberately NOT read
  // by anything else: match and connections never set or check it.
  gameType?: string
  // Crossword `board_complete` last-resort attribution fallback (1 Sep 2026,
  // closing the window `8e60821` narrowed but did not close) -- undefined
  // for every match/connections token, and optional even for crossword: match
  // and Connections tokens never carry it at all, and crossword tokens issued
  // before this change (still redeemable for up to BOARD_TOKEN_TTL_SECONDS
  // after deploy) don't have it either. app/api/crossword/board/route.ts:233
  // stamps the courseId it already resolved server-side (guaranteed non-null
  // past that route's own early return -- see the comment at its line 272)
  // at issue time; submit/route.ts reads it back ONLY after both the cached
  // and uncached course lookups have failed. Because the whole payload is
  // HMAC-signed and verified with timingSafeEqual (this module's header), a
  // stamped value here is server-asserted, not client-forgeable -- reading it
  // back is not "trusting the client", it is trusting this route's own
  // earlier, already-verified assertion.
  courseId?: string
  // Board attempts are server-side state. Match stamps this opaque id into
  // tokens so submit and the terminal-event route can bind a browser request
  // to one server-created attempt without trusting a client-supplied round.
  attemptId?: string
  // Optional server-owned absolute expiry for attempt types whose lifetime
  // differs from the legacy 30-minute board default. Choose Word binds this
  // to its persisted marker (5 minutes timed, 24 hours time-off).
  exp?: number
}

/** Issue a signed token binding a board to the item ids actually served, the
 *  issuing student, and an issued-at timestamp. `itemIds` is sorted so the
 *  same board always produces the same claim regardless of serving order.
 *
 *  `iatOverride` (package 1 of the rotating-session_id/round fix, revision 2,
 *  "Rule 1" -- see docs/architecture/answer-scoring-anchor-design.md): lets a
 *  caller stamp a re-issued token with an EARLIER, ALREADY-ELAPSED iat
 *  instead of "now". app/api/word/question/route.ts's serve-side re-issue is
 *  the only caller today -- when the item it's about to serve already has a
 *  live, un-redeemed `board_token_issued` marker (lib/games/word-token-
 *  anchor.ts's resolveWordTokenAnchor), it re-issues a token for that same
 *  cycle rather than writing a second marker row, and passes that marker's
 *  own `created_at` here so the freshly re-issued token's TTL window stays
 *  in lockstep with the window the anchor query itself bounds `created_at`
 *  to. Without this, a token re-issued with a fresh iat would read as valid
 *  to `readBoardToken` for a FULL NEW TTL even after the anchor it actually
 *  resolves to has fallen outside the anchor query's own TTL bound -- two
 *  stacked TTLs of exposure instead of one. Every other caller omits this
 *  and gets the ordinary "now" behaviour unchanged. */
export function issueBoardToken(
  itemIds: readonly string[],
  studentId: string,
  difficultyHonored: boolean,
  boardId?: string,
  gameType?: string,
  iatOverride?: number,
  courseId?: string,
  attemptId?: string,
  nonceOverride?: string,
  expiresAtOverride?: number
): string {
  const payload: BoardTokenPayload = {
    itemIds: [...itemIds].sort(),
    nonce: nonceOverride ?? randomBytes(16).toString('base64url'),
    studentId,
    iat: iatOverride ?? Math.floor(Date.now() / 1000),
    difficultyHonored,
    // Omitted (not just `undefined`) from the serialised payload when the
    // caller doesn't pass one -- JSON.stringify drops `undefined` values, so
    // a match/connections token's payload shape is byte-identical to before
    // either field existed. Verified in tests/board-token.test.ts.
    boardId,
    gameType,
    courseId,
    attemptId,
    exp: expiresAtOverride,
  }
  return signPayload(payload)
}

/** Verify signature and expiry, and sanity-check the payload shape. Returns
 *  null on ANY failure -- bad signature, expired, malformed, tampered -- never
 *  throws on untrusted input. Same contract as readSession. */
export function readBoardToken(token: string | undefined | null): BoardTokenPayload | null {
  const payload = verifySignedPayload(token) as BoardTokenPayload | null
  if (payload === null) return null
  if (
    !Array.isArray(payload?.itemIds) ||
    !payload.itemIds.every((id) => typeof id === 'string') ||
    typeof payload?.nonce !== 'string' ||
    typeof payload?.studentId !== 'string' ||
    typeof payload?.iat !== 'number' ||
    typeof payload?.difficultyHonored !== 'boolean' ||
    (payload?.boardId !== undefined && typeof payload.boardId !== 'string') ||
    (payload?.gameType !== undefined && typeof payload.gameType !== 'string') ||
    (payload?.courseId !== undefined && typeof payload.courseId !== 'string')
    || (payload?.attemptId !== undefined && typeof payload.attemptId !== 'string')
    || (payload?.exp !== undefined && (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)))
  ) {
    return null
  }
  const expiresAt = payload.exp ?? payload.iat + BOARD_TOKEN_TTL_SECONDS
  if (expiresAt < Math.floor(Date.now() / 1000)) return null
  return payload
}

/** review-2 FIX 2: true when `nonce` is still the current, redeemable token
 *  for a (student, session) pair -- i.e. it matches `latestIssuedNonce`, the
 *  most recently written BOARD_TOKEN_ISSUED_EVENT_TYPE marker for that pair.
 *  A null `latestIssuedNonce` (no marker found, or the lookup itself failed)
 *  is never current -- fail closed rather than let an unmarked nonce through.
 *  Pure comparison, split out of app/api/match/submit/route.ts so the
 *  "superseded" decision itself is unit tested without a DB; the query that
 *  produces `latestIssuedNonce` lives in that route. */
export function isTokenCurrent(latestIssuedNonce: string | null, nonce: string): boolean {
  return latestIssuedNonce !== null && latestIssuedNonce === nonce
}
