// Signed round token (dedupe-hole closure, 22 Aug 2026): binds a POST to
// /api/answer or /api/word/answer to the exact (sitting, round) a server-
// controlled serve route actually issued.
//
// THE HOLE: the per-round answer dedupe key is (session_id, round,
// content_item_id) -- before this file existed, BOTH components were read
// straight off the request body (app/api/answer/route.ts, app/api/word/
// answer/route.ts) with no server-side validation at all. session_id was
// minted client-side (crypto.randomUUID(), lib/game/game-context.tsx) and
// round was `session.roundsPlayed + 1` computed in the browser -- a client
// could rotate either one freely (a rewritten sessionStorage value, or simply
// editing the `round` field of the POST body) and re-answer/re-score the same
// item without limit. The dedupe index is only as strong as its weakest,
// unauthenticated component.
//
// Quiz and choose-the-right-word are the two games with no board-token
// concept at all -- crossword/match/connections all mint one at serve time
// (lib/auth/board-token.ts) and verify it at submit. This module gives quiz
// and choose-word the same shape: GET /api/questions and GET
// /api/word/question mint (or continue/advance) this token; POST
// /api/answer and POST /api/word/answer verify it and derive session_id/round
// FROM THE TOKEN ONLY, never the body.
//
// Shares the envelope with lib/auth/session.ts and board-token.ts rather than
// restating it: base64url JSON payload + '.' + HMAC-SHA256 signature, signed
// with SESSION_SECRET (one key to rotate, not several).
//
// `sittingId` is the same concept `session_id` already carries everywhere
// else in this codebase (lib/game/game-context.tsx: "a sitting" -- survives
// reload, dies with the tab, reset on login/signup/logout). It is SEEDED from
// the client's own sessionStorage-held session_id the first time a token is
// minted for a fresh sitting (exactly like session_start/round_start already
// trust that value for non-scored logging, see lib/log/logEvent.ts), but once
// minted it is PINNED inside the signed token: every request that matters for
// scoring reads sittingId/round back off the token, never off whatever the
// request body claims. A client can still rotate its local session_id freely
// (resetSession(), a hand-edited sessionStorage) -- it just starts a
// brand-new sitting the next time it has to present a token (there is no
// valid token bound to the new id yet). It can never make an EXISTING
// sitting's round or item dedupe disagree with what the server already
// committed.
//
// `gameType` pins a token to the game that minted it, so a token issued
// mid-quiz-round can never be presented to /api/word/question (or vice versa)
// and get treated as a continuation of that OTHER game's round numbering --
// the two games' round counters must stay independent, exactly as their
// events.round histories already are (lib/game/round-lever.ts scopes its own
// lookup by game_type too).
//
// ROUND ADVANCE VS CONTINUE, judgment call stated explicitly (AGENTS.md
// "make the routine judgment call and say what you assumed"): this module
// does not itself rate-limit how often a round can be advanced. A client that
// calls a serve route many times in a row without ever finishing a round can
// mint many small "rounds", each buying exactly one legitimate, server-signed
// shot at re-scoring one item -- but that is the SAME trade-off crossword/
// match/connections already accept: nothing there rate-limits how often a
// fresh board can be requested either. The property those games' tokens
// protect -- and the one this file protects too -- is "you cannot replay the
// SAME already-served token for a second payout", not "you cannot ask for a
// new one". Today, grinding costs literally nothing (a JSON field edit);
// after this change it costs one genuine, signed, per-round mint per attempt,
// matching the existing security posture of the other three games rather
// than inventing a stricter one nothing else in this codebase has.

import { signPayload, verifySignedPayload } from './session.ts'
import { roundLength, type Mode } from '../game/engine.ts'

// 30 minutes: generous enough that a full round (up to 20 questions) at a
// slow, thoughtful pace never spuriously expires mid-round (mirrors
// BOARD_TOKEN_TTL_SECONDS' own reasoning), short enough that a token leaked
// via a console log or proxy isn't a standing replay risk. Refreshed on every
// /api/answer or /api/word/answer response (same sitting, same round, fresh
// iat) so a genuinely long round never runs out from underneath a student who
// keeps answering.
export const ROUND_TOKEN_TTL_SECONDS = 30 * 60

export type RoundTokenGameType = 'quiz' | 'choose-word'

export interface RoundTokenPayload {
  sittingId: string
  round: number
  studentId: string
  gameType: RoundTokenGameType
  iat: number // unix seconds, issued-at
}

/** Issue a signed round token. `round` must already be the server's own
 *  decision (see decideRoundToken below for word's continue/advance logic,
 *  and the two serve routes for how each derives it) -- never anything a
 *  caller merely echoes from a request body. */
export function issueRoundToken(
  sittingId: string,
  round: number,
  studentId: string,
  gameType: RoundTokenGameType
): string {
  const payload: RoundTokenPayload = { sittingId, round, studentId, gameType, iat: Math.floor(Date.now() / 1000) }
  return signPayload(payload)
}

/** Verified-but-not-necessarily-unexpired payload, plus an explicit `expired`
 *  flag -- split out rather than folding expiry into a single null-or-payload
 *  return the way readBoardToken/readSession do, because an answer route
 *  must tell "no such token" (a 400 -- most likely a bug or tamper attempt,
 *  nothing legitimate to recover) apart from "this WAS this student's real
 *  round, it just timed out" (an expected lifecycle event a genuinely slow
 *  student can hit, which the caller responds to by ending the round
 *  gracefully rather than leaving them stuck -- see the "expired or missing
 *  token" handling in app/api/answer/route.ts and app/api/word/answer/
 *  route.ts). Signature, shape and field validity are still checked before
 *  expiry either way -- an expired AND tampered token is `null`, never
 *  `{ expired: true }`. Never throws on untrusted input, same contract as
 *  readBoardToken/readSession. */
export function verifyRoundToken(
  token: string | undefined | null
): { payload: RoundTokenPayload; expired: boolean } | null {
  const payload = verifySignedPayload(token) as RoundTokenPayload | null
  if (payload === null) return null
  if (
    typeof payload?.sittingId !== 'string' || payload.sittingId.length === 0 ||
    typeof payload?.round !== 'number' || !Number.isInteger(payload.round) || payload.round < 1 ||
    typeof payload?.studentId !== 'string' || payload.studentId.length === 0 ||
    (payload?.gameType !== 'quiz' && payload?.gameType !== 'choose-word') ||
    typeof payload?.iat !== 'number'
  ) {
    return null
  }
  const expired = payload.iat + ROUND_TOKEN_TTL_SECONDS < Math.floor(Date.now() / 1000)
  return { payload, expired }
}

/** Pure decision for a "serve one item" route (GET /api/word/question) that,
 *  unlike a board route, is called once PER ITEM rather than once per round:
 *  most calls must CONTINUE the round already under way, and only the call
 *  that finds the round already full should ADVANCE it. `presented` must
 *  already be checked by the caller for signature validity, expiry, student
 *  binding and gameType binding -- pass `null` here for anything that failed
 *  any of those checks, exactly as if no token had been sent at all.
 *  `answeredInRound` is the caller's own count of this (sittingId, round,
 *  gameType)'s already-committed question_answered rows -- a DB read, kept
 *  out of this function so the decision itself stays pure and testable
 *  without a database (mirrors lib/game/round-lever.ts's split between
 *  resolveRoundTimeLimit and its DB-touching wrapper).
 *
 *  `fallbackSittingId` seeds a BRAND-NEW sitting whenever `presented` is
 *  null (missing/tampered/expired/wrong-student/wrong-game token) -- HIGH 2
 *  fix (22 Aug 2026 round-token rework): every caller MUST pass a
 *  server-generated `crypto.randomUUID()` here, never the client's own
 *  session_id. The old contract ("the client's own current session id,
 *  trusted only as a new sitting's seed") is exactly what let a missing/
 *  expired/wrong-game token reuse the SAME sitting id a still-live round 1
 *  already existed under: `where not exists` in the answer-commit insert
 *  then matched round-1 items as already-answered, and the legitimate retry
 *  409'd as a duplicate with no way for the student to proceed. Minting a
 *  genuinely fresh, unguessable id here instead means a lost/foreign token
 *  can never collide with an existing sitting's rows, no matter what the
 *  client claims its session_id is -- and, as a side effect, resolves MED 6
 *  (a reused sittingId inheriting a stale round-1 time-lever streak via
 *  lib/game/round-lever.ts's loadRoundHistory, keyed on session_id): a fresh
 *  sitting id can never match any prior session_id, so that lookup always
 *  starts from an empty history, exactly as a genuinely new sitting should. */
export function decideRoundToken(
  presented: RoundTokenPayload | null,
  answeredInRound: number,
  roundLen: number,
  fallbackSittingId: string
): { sittingId: string; round: number } {
  if (!presented) return { sittingId: fallbackSittingId, round: 1 }
  if (answeredInRound >= roundLen) return { sittingId: presented.sittingId, round: presented.round + 1 }
  return { sittingId: presented.sittingId, round: presented.round }
}

/** Quiz-specific fullness check (HIGH 1 fix, 22 Aug 2026 round-token
 *  rework): GET /api/questions is called once per ROUND (the whole pool is
 *  fetched up front, then app/quiz/page.tsx picks individual questions
 *  client-side), so unlike decideRoundToken's per-item caller, this route
 *  cannot unconditionally advance on every call -- that was the actual
 *  exploit (a bare GET, with no answer submitted at all, minted a fresh
 *  dedupe key every time).
 *
 *  The wrinkle decideRoundToken alone can't handle: quiz's `question_answered`
 *  rows are logged under one of TWO game_type values depending on which pace
 *  the round being CLOSED was actually played at (quizGameId: 'quiz-rapid' or
 *  'quiz-normal', lib/game/engine.ts) -- not the pace of the round about to
 *  START, which the caller already knows independently and which can differ
 *  (a student can pick a different pace each time they hit Start Round). This
 *  function is handed the ANSWERED round's own `mode` column value (read by
 *  the caller off whichever quiz-* rows already exist for `presented`'s
 *  sitting+round, or null if none exist yet) and resolves roundLength from
 *  THAT, never from the caller's own current pace choice -- getting this
 *  backwards would silently gate on the wrong length the moment a student
 *  switches pace between rounds. A null `answeredRoundMode` (no rows yet, or
 *  the lookup failed) falls back to 'normal' -- roundLength's LARGER value,
 *  same "harder to satisfy, never easier" convention
 *  app/api/word/question/route.ts's own `mode` fallback already uses, so a
 *  lost/absent mode can only make advancing MORE conservative, never less. */
export function decideQuizRoundToken(
  presented: RoundTokenPayload | null,
  answeredInRound: number,
  answeredRoundMode: Mode | null,
  fallbackSittingId: string
): { sittingId: string; round: number } {
  const targetRoundLength = roundLength(answeredRoundMode === 'rapid' ? 'rapid' : 'normal')
  return decideRoundToken(presented, answeredInRound, targetRoundLength, fallbackSittingId)
}
