import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { matchesTerm } from '@/lib/games/match'
import { isOfferedOption } from '@/lib/games/word'
import { attributeStudent, insertAnswerAtomic, findCommittedAnswer } from '@/lib/game/answer-commit'
import { getCurrentStudent, getCurrentStudentArmResult, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { readBoardToken } from '@/lib/auth/board-token'
import { resolveWordTokenAnchor, ITEM_TOKEN_TTL_SECONDS } from '@/lib/games/word-token-anchor'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundLeverTimeLimit } from '@/lib/game/round-lever'
import type { EventLever } from '@/lib/game/engine'

const WORD_GAME_TYPE = 'choose-word'

// POST /api/word/answer -- scores one choose-the-right-word item (package A3,
// reworked for the answer-scoring anchor design, revision 2 --
// docs/architecture/answer-scoring-anchor-design.md -- package 1 of pkg
// 0/pkg 1/pkg 2/pkg 3). Mirrors app/api/answer/route.ts for everything
// downstream of attribution (both share lib/game/answer-commit.ts for the
// client/cookie mismatch guard, the atomic insert-is-the-lock dedupe, and the
// FK-violation retry), but quiz is UNCHANGED by this package (pkg 0's single
// ON CONFLICT conjunct aside) -- see that file's own comments; it still
// dedupes on db/008's index, not a token.
//
// THE WRITE-SIDE REKEY IS THE POINT OF THIS FILE (design doc, "THE central
// property: rekey the WRITE, not just the read"). A presented, verified
// token is now demoted to an AUTHORISATION artefact -- it proves this actor
// was served this exact item -- and nothing more. It is NOT the dedupe key
// any more: `resolveWordTokenAnchor` (lib/games/word-token-anchor.ts, "Rule
// 1") independently re-resolves the oldest still-live, un-redeemed
// `board_token_issued` marker for (student, item, game type) and THAT
// anchor's own nonce -- never `tokenPayload.nonce` -- is what gets written to
// `answer_nonce` below. A client that mints N concurrent tokens for the same
// item (by re-hitting GET /api/word/question before submitting) collapses
// all N submits onto the SAME anchor nonce, so 19 of 20 concurrent submits
// hit db/035's events_answer_nonce_uidx and 409, exactly the property a
// read-only "is this nonce still current" check (the previous design here,
// and the one reachable by 20 concurrent GETs) could never provide -- see the
// design doc's header for the full argument, and
// lib/games/crossword-serve-anchor.ts's FIFTH FIX for the working pattern
// this was copied from (board_complete keyed to anchor.nonce, not
// tokenPayload.nonce).
//
// FAIL CLOSED ON A NULL ANCHOR (Rule 1): if resolveWordTokenAnchor finds no
// eligible marker, this route 409s with `retry: 'refetch'` -- it NEVER falls
// back to the presented token's own nonce. That fallback is "mint on demand"
// in its final disguise (design doc). A null anchor here means either the
// student's live marker already redeemed (a genuine race the client should
// just re-fetch past) or the marker fell outside the TTL window -- either
// way, nothing about it is a scoreable duplicate, so this response carries
// NO `duplicate` field (see the "Client contract" section below).
//
// The item id this route scores comes ONLY from `tokenPayload.itemIds[0]` --
// `body.item_id` is never read at all, not even as a cross-check. A client
// that could still supply its own item id could ask for a token naming item
// A and submit an answer for item B, decoupling the server's "this item was
// actually served" guarantee from what actually gets scored.
//
// Never trusts `selected_text` as the answer on its own two counts: (1) it is
// re-checked against the item's own `term`/`distractors` columns
// (isOfferedOption, lib/games/word.ts) so a client cannot submit an arbitrary
// string that was never actually offered, and (2) correctness itself is
// decided by matchesTerm (lib/games/match.ts) against the item's real `term`
// and declared `variants`, re-read from content_items by item_id -- never off
// anything the client claims is correct.
//
// CLIENT CONTRACT -- three distinguishable response shapes on the failure
// path (design doc, "Client contract"), so app/games/word/page.tsx can never
// mistake an unscored token-supersession/expiry for a scored duplicate (the
// "phantom wrong-answer that inflated the round tally" the design doc's
// header warns about):
//   * `{duplicate:true, correct, pointsDelta, netAfter}` -- a GENUINE replay:
//     insertAnswerAtomic's own unique-index conflict fired, and
//     findCommittedAnswer recovered what the winning commit actually scored.
//   * `{error:'token superseded'|'token expired', retry:'refetch'}` -- no
//     `duplicate` field. Nothing was scored; the client should silently fetch
//     a fresh question and must NOT touch roundTotals.
//   * `{error:...}` -- any other failure, no `retry` field. A genuine error
//     (bad request, not signed in, DB failure).
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  // null = no answer selected (time-pressure lever timeout, mirrors
  // app/api/answer/route.ts's `selected`). Always scored as wrong, never a
  // validation error -- anything else must be a non-empty string, membership-
  // checked against the item's real options below.
  let selectedText: string | null
  if (body.selected_text === null) {
    selectedText = null
  } else if (typeof body.selected_text === 'string') {
    selectedText = body.selected_text
  } else {
    return Response.json({ ok: false, error: 'invalid selected_text' }, { status: 400 })
  }

  const game = getGame('choose-word')
  if (game.points.kind !== 'flat') {
    // Registry guard, mirrors app/api/answer/route.ts's flat-shape check --
    // choose-word is FlatPoints today; a future re-shape here is a caller
    // bug, not a scoreable event.
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // Explicit 401: a null getCurrentStudent() means actorKey below would
  // resolve to null, and db/035's index refuses to arbitrate a null
  // actor_key/answer_nonce row (its own WHERE clause requires both non-null)
  // -- so an unauthenticated request against a configured DB would otherwise
  // fall straight through to a scored, UNDEDUPABLE `question_answered` row.
  // This route has no no-DB fallback to preserve (see the `if (!sql)` line
  // just above), so no further gating is needed beyond `sql` already being
  // present. getCurrentStudent is cache()-wrapped
  // (lib/auth/current-student.ts), so calling it again inside
  // attributeStudent below is not a second Neon round trip.
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  // Verify the token BEFORE trusting anything else in the body -- same
  // ordering discipline as app/api/match/submit/route.ts's FIX 1. This is
  // now the ENTIRE role the presented token plays: signature, TTL,
  // studentId-vs-cookie, gameType, and (below) which item id it claims. It is
  // never consulted again after that -- in particular, `tokenPayload.nonce`
  // is read nowhere past this block. See the file header.
  const token = typeof body.token === 'string' ? body.token : null
  if (!token) return Response.json({ ok: false, error: 'missing token' }, { status: 400 })
  const tokenPayload = readBoardToken(token)
  if (!tokenPayload) {
    // Covers a bad signature, a tampered payload, AND an expired token
    // (readBoardToken's own iat+TTL check, lib/auth/board-token.ts) -- all
    // collapse to the same "get a fresh question" response. `retry:
    // 'refetch'` and no `duplicate` field -- see the file header's client
    // contract: nothing was scored here, so the client must silently
    // re-fetch and must not touch roundTotals.
    return Response.json({ ok: false, error: 'token expired', retry: 'refetch' }, { status: 400 })
  }
  if (tokenPayload.gameType !== WORD_GAME_TYPE) {
    // A token minted for a different game (e.g. a future quiz token, once
    // package 2 mints one) redeemed here -- never a legitimate client bug,
    // so this deliberately does NOT get `retry: 'refetch'` -- it is not a
    // routine expiry/supersession, it's a mismatched token that should never
    // occur from the real client.
    console.error('word/answer: token gameType mismatch', {
      token_game_type: tokenPayload.gameType,
      expected: WORD_GAME_TYPE,
    })
    return Response.json({ ok: false, error: 'token is not valid for this game' }, { status: 400 })
  }
  // The item id comes ONLY from here -- see the file header's CRITICAL note.
  // A word token always names exactly one item (GET /api/word/question mints
  // `issueBoardToken([chosen.id], ...)`); anything else is a malformed token.
  const itemId = tokenPayload.itemIds.length === 1 ? tokenPayload.itemIds[0] : null
  if (!itemId) return Response.json({ ok: false, error: 'invalid token payload' }, { status: 400 })
  if (tokenPayload.studentId !== student.id) {
    // A token minted for one student redeemed by another -- never a
    // legitimate client bug, log it loudly. 401, not 400: this is an
    // identity check against the cookie, load-bearing the same way the
    // unauthenticated-request check above is.
    console.error('word/answer: token student mismatch', {
      token_student_id: tokenPayload.studentId,
      cookie_student_id: student.id,
    })
    return Response.json({ ok: false, error: 'token does not belong to this student' }, { status: 401 })
  }

  const sessionId = typeof body.session_id === 'string' ? body.session_id : null
  // Required: still written to this row's own session_id column
  // (NOT NULL) -- /api/events lifecycle rows and this question_answered row
  // must keep sharing one session_id (the join between them is the study's
  // primary outcome, "Must not regress" in the design doc). No longer part
  // of any dedupe or supersession decision -- see Rule 1 below.
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })
  const round = typeof body.round === 'number' ? body.round : null

  // RULE 1 -- the commit resolves its own nonce (design doc). Independently
  // re-derives which `board_token_issued` marker this commit actually
  // belongs to, from (student, item, game type) alone -- NOT from
  // `tokenPayload.nonce`, which a client can rotate at will by re-hitting GET
  // /api/word/question before ever submitting. `resolveWordTokenAnchor`
  // (lib/games/word-token-anchor.ts) picks the OLDEST still-live, un-redeemed
  // marker, so any number of concurrently-minted tokens for this same item
  // resolve to the SAME anchor and therefore the SAME `answer_nonce` below --
  // that collapse is the entire security property this package exists to
  // provide.
  //
  // FAIL CLOSED: a null anchor is a 409, never a fallback to
  // `tokenPayload.nonce`. See the file header's client contract -- this is
  // the `retry: 'refetch'` shape, no `duplicate` field, because nothing was
  // scored on this call.
  // ttlSeconds is ITEM_TOKEN_TTL_SECONDS (5 min), not BOARD_TOKEN_TTL_SECONDS
  // (30 min) -- revision 3 (Rule 1b, docs/architecture/answer-scoring-anchor-
  // design.md): the item-scoped TTL that also sizes db/035's serve_bucket
  // width, so this route's anchor window always matches the bucket the
  // marker was actually written against. See lib/games/word-token-anchor.ts.
  const anchor = await resolveWordTokenAnchor(sql, {
    studentId: student.id,
    itemId,
    gameType: WORD_GAME_TYPE,
    ttlSeconds: ITEM_TOKEN_TTL_SECONDS,
  })
  if (!anchor) {
    return Response.json({ ok: false, error: 'token superseded', retry: 'refetch' }, { status: 409 })
  }

  const clientStudentId = typeof body.client_student_id === 'string' ? body.client_student_id : null
  const attribution = await attributeStudent(clientStudentId, 'word/answer', {
    session_id: sessionId,
    item_id: itemId,
  })
  let studentIdForInsert = attribution.studentIdForInsert

  // actor_key (db/035): the AUTHENTICATED student id off the signed session
  // cookie, written on EVERY question_answered row this route commits --
  // deliberately independent of studentIdForInsert, which the mismatch guard
  // above and the course-resolution downgrade further below can both null
  // out. A student whose enrollment lookup fails persistently must still get
  // a row that can be looked up idempotently on a 'conflict' outcome (see
  // findCommittedAnswer, lib/game/answer-commit.ts) -- do not null actor_key
  // alongside student_id.
  const actorKey = student.id

  // events.course_id: same resolution + preserve-anonymously posture as
  // app/api/answer/route.ts -- see that file's identical comment for the full
  // reasoning. 'error'/'no-enrollment' downgrade this commit to
  // student_id = null, course_id = null rather than rejecting the request;
  // 'no-session' is unchanged (genuine auth, not an attribution failure).
  let courseId: string | null = null
  if (studentIdForInsert) {
    const courseResult = await resolveCurrentStudentCourseId()
    if (!courseResult.ok) {
      if (courseResult.reason === 'no-session') {
        console.error('word/answer: could not resolve a course for this student, refusing to score an unattributable event', {
          student_id: studentIdForInsert,
          reason: courseResult.reason,
          session_id: sessionId,
          item_id: itemId,
        })
        return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
      }
      console.warn('word/answer: could not resolve a course for this student, preserving the event anonymously', {
        student_id: studentIdForInsert,
        reason: courseResult.reason,
        session_id: sessionId,
        item_id: itemId,
      })
      studentIdForInsert = null
    } else {
      courseId = courseResult.courseId
    }
  }

  // The answer key, looked up server-side only -- never trusted from the
  // client, and by the TOKEN's item id (already resolved above), not
  // anything from the body.
  let item: { term: string; variants: string[]; distractors: string[] } | null = null
  try {
    const rows = (await sql`
      select term, variants, distractors
      from content_items
      where id = ${itemId} and kind = 'term_definition'
    `) as Array<{ term: string; variants: unknown; distractors: unknown }>
    if (rows.length > 0) {
      const r = rows[0]
      item = {
        term: r.term,
        variants: Array.isArray(r.variants) ? (r.variants as string[]) : [],
        distractors: Array.isArray(r.distractors) ? (r.distractors as string[]) : [],
      }
    }
  } catch (err) {
    console.error('word/answer: content_items lookup failed', err)
  }
  if (!item) return Response.json({ ok: false, error: 'unknown item id' }, { status: 404 })

  // The client must not be able to submit a string that was never one of the
  // options this item could have produced -- checked against the SAME
  // deterministic term+up-to-3-distractors set the question route serves
  // (lib/games/word.ts).
  if (selectedText !== null && !isOfferedOption(selectedText, item.term, item.distractors)) {
    return Response.json({ ok: false, error: 'selected_text was never offered for this item' }, { status: 400 })
  }

  const correct = selectedText !== null && matchesTerm(selectedText, { itemId, clue: '', term: item.term, variants: item.variants })
  const pointsDelta = correct ? game.points.correct : game.points.wrong

  // `round_net_before` is client-supplied context, not a scoring input -- see
  // app/api/answer/route.ts's identical comment. `is_correct` and
  // `points_delta` are always computed above, from the server-side answer key
  // and the registry.
  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  const netAfter = netBefore + pointsDelta

  // Never assert a difficulty_level the item didn't actually carry. Unlike
  // the pre-token version, this is now decided from `tokenPayload.difficultyHonored`
  // -- the server's decision AT ISSUE TIME (app/api/word/question/route.ts),
  // not re-derived here -- same rule as match's token: it stops submit from
  // being tricked into logging a difficulty level that was never actually
  // honoured by what got served. All term rows are NULL difficulty today, so
  // this is always false for now -- that is the correct behaviour, not a gap.
  const difficultyHonored = tokenPayload.difficultyHonored
  const requestedDifficultyLevel = typeof body.difficulty_level === 'number' ? body.difficulty_level : null
  const difficultyLevel = difficultyHonored ? requestedDifficultyLevel : null

  const mode = typeof body.mode === 'string' ? body.mode : null
  const timeTakenMs = typeof body.time_taken_ms === 'number' ? body.time_taken_ms : null

  // Server-authoritative lever/time_limit, matching app/api/answer/route.ts.
  // body.lever and body.time_limit are NEVER read: GameConfig is rehydrated
  // from sessionStorage (lib/game/game-context.tsx) and configBelongsTo only
  // checks ownerGameId, so a devtools-edited config could set lever='time'
  // with an inflated timeDose and have both logged as the student's arm.
  // Membership is exactly the class of field this project never takes from a
  // client. See lib/game/round-lever.ts for how the round's streak is
  // reconstructed server-side.
  // P4 fix (1 Sep 2026, DECISIONS.md "events.lever is a three-value
  // vocabulary"): getCurrentStudentArm's collapsed null made a transient
  // Neon lookup ERROR indistinguishable from "never assigned" -- both wrote
  // lever:'none'. getCurrentStudentArmResult keeps a genuine lookup failure
  // (already retried once inside resolveActiveEnrollment) apart from a real
  // null arm; `resolvedArm` is null ONLY on that failure, and `lever` falls
  // back to the literal 'unresolved' instead of 'none' in that case. The
  // answer is still scored and saved either way; only the lever label (and
  // `timeLimit` below) written to this row changes.
  const armResult = await getCurrentStudentArmResult()
  const resolvedArm = armResult.ok
    ? { lever: resolveArmLever(armResult.arm), timeDose: resolveArmTimeDose(armResult.arm) }
    : null
  const lever: EventLever = resolvedArm?.lever ?? 'unresolved'
  // `null` whenever the arm lookup itself failed (`resolvedArm === null`):
  // resolveRoundLeverTimeLimit needs a real Lever, and an unresolved arm has
  // none to give it, so this skips straight to null rather than guess a time
  // window for a condition we could not confirm.
  const timeLimit = resolvedArm
    ? await resolveRoundLeverTimeLimit(
        resolvedArm.lever,
        resolvedArm.timeDose,
        'item',
        studentIdForInsert
          ? { sql, studentId: studentIdForInsert, sessionId, round, gameType: 'choose-word', eventType: 'question_answered' }
          : null,
        'word/answer'
      )
    : null

  // `submitted_text` (db/007) carries the student's actual answer -- the
  // misconception signal ("which wrong option did they choose"). `selected_option`
  // stays null: it is an int column for MCQ indices, not a term string.
  //
  // THE WRITE-SIDE REKEY (Rule 1, see the file header): `answer_nonce` below
  // is `anchor.nonce`, resolved fresh from the DB just above -- NEVER
  // `tokenPayload.nonce`. db/035's events_answer_nonce_uidx is what makes a
  // nonce single-use; the anchor resolution above is what guarantees every
  // concurrently-minted token for this item redeems against the SAME nonce,
  // so the index actually has something to collapse onto. There is no
  // separate sliding-window guard here (unlike an earlier, abandoned design)
  // because the anchor is resolved fresh on every call, off durable DB state,
  // not off anything the client presented.
  const insertAnswerEvent = (studentId: string | null) =>
    sql`
      insert into events
        (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
         content_item_id, selected_option, submitted_text, adapt_granularity,
         difficulty_level, time_limit, time_taken_ms,
         is_correct, points_delta, negative_applied, net_after, actor_key, answer_nonce)
      values
        (${sessionId}, ${studentId}, ${studentId === null ? null : courseId}, 'question_answered', 'choose-word', ${mode}, ${lever}, ${round},
         ${itemId}, ${null}, ${selectedText}, 'item',
         ${difficultyLevel}, ${timeLimit}, ${timeTakenMs},
         ${correct}, ${pointsDelta}, ${!correct}, ${netAfter}, ${actorKey}, ${anchor.nonce})
      on conflict (answer_nonce) where event_type = 'question_answered' and answer_nonce is not null
        do nothing
      returning id
    ` as unknown as Promise<Array<{ id: unknown }>>
  const commit = await insertAnswerAtomic(insertAnswerEvent, studentIdForInsert, 'word/answer')

  if (commit.outcome === 'conflict') {
    // A GENUINE duplicate -- insertAnswerAtomic's own unique-index conflict
    // fired, meaning some other commit (concurrent, or an earlier retry)
    // already redeemed this anchor's nonce. Idempotent response: look up
    // what the winning commit actually recorded and return the same
    // correct/pointsDelta/netAfter, `duplicate: true` -- the FIRST of the
    // three client-contract shapes described in the file header. Still `ok:
    // false` / 409 so the existing client (app/games/word/page.tsx, which
    // already special-cases `data.duplicate` on the failure path into a
    // terminal 'duplicateAnswer' phase) keeps its current behaviour.
    const recorded = await findCommittedAnswer(sql, anchor.nonce, actorKey, 'word/answer')
    if (recorded) {
      return Response.json(
        {
          ok: false,
          error: 'already answered',
          duplicate: true,
          correct: recorded.isCorrect,
          correctText: item.term,
          pointsDelta: recorded.pointsDelta,
          netAfter: recorded.netAfter,
        },
        { status: 409 }
      )
    }
    return Response.json({ ok: false, error: 'already answered', duplicate: true }, { status: 409 })
  }
  // REVERSED, mirrors app/api/answer/route.ts's identical fix: 'error' used
  // to fall through to a success response (a lost log row traded for not
  // failing an already-decided answer). That trade-off stops being safe once
  // a pre-migration deploy makes every insert fail the same non-retryable
  // way -- 'error' is now a hard failure, never folded into the 'conflict'
  // (duplicate) path or a success response.
  if (commit.outcome === 'error') {
    return Response.json({ ok: false, error: 'failed to record answer' }, { status: 500 })
  }

  return Response.json({ ok: true, correct, correctText: item.term, pointsDelta, netAfter })
}
