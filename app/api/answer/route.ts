import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { findSeedAnswer } from '@/lib/game/questions.server'
import { attributeStudent, insertAnswerAtomic, findCommittedAnswer } from '@/lib/game/answer-commit'
import { getCurrentStudent, getCurrentStudentArm, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundLeverTimeLimit } from '@/lib/game/round-lever'
import { issueRoundToken, verifyRoundToken } from '@/lib/auth/round-token'

// POST /api/answer -- the scoring route (package Q1). This is the ONLY place a
// `question_answered` event gets written; app/api/events/route.ts refuses that
// event type from the client. The client sends the item id and which option it
// picked; this route is the one that knows the answer key, decides correctness,
// and prices the result off the game registry (lib/games/registry.ts) -- never
// off anything the client sent. That is what makes the events table an
// admissible research dataset instead of a mirror of whatever the browser claims
// happened.
//
// Looks the item up in `content_items` first (the live pool served by
// app/api/questions/route.ts), then falls back to the seed answer key
// (lib/game/questions.server.ts -- server-only, never imported by a client
// file) so the quiz keeps scoring correctly with no DATABASE_URL configured --
// the same "always playable" contract the questions route already promises
// for reading the pool.
//
// student_id is never accepted from the body -- exactly like app/api/events/route.ts,
// it comes from the signed session cookie only, via getCurrentStudent().
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const itemId = typeof body.item_id === 'string' ? body.item_id : null
  if (!itemId) return Response.json({ ok: false, error: 'missing item_id' }, { status: 400 })

  // null = no option selected (time-pressure lever timeout). Always scored as
  // wrong, never a validation error -- anything else must be a real integer index,
  // range-checked against the item's own option count below.
  let selected: number | null
  if (body.selected === null) {
    selected = null
  } else if (typeof body.selected === 'number' && Number.isInteger(body.selected)) {
    selected = body.selected
  } else {
    return Response.json({ ok: false, error: 'invalid selected' }, { status: 400 })
  }

  const gameId = typeof body.game_type === 'string' ? body.game_type : null
  if (!gameId) return Response.json({ ok: false, error: 'missing game_type' }, { status: 400 })
  let game
  try {
    game = getGame(gameId)
  } catch {
    return Response.json({ ok: false, error: 'unknown game_type' }, { status: 400 })
  }
  if (game.points.kind !== 'flat') {
    // The quiz is the only caller today and both quiz entries in the registry are
    // flat-scored. A non-flat game id here is a caller bug, not a scoreable event.
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }

  const sql = getSql()

  // ROUND TOKEN (dedupe-hole closure, 22 Aug 2026): session_id and round are
  // no longer read from the body at all -- both now come exclusively from the
  // signed round token GET /api/questions minted for this round
  // (lib/auth/round-token.ts). Before this, a rewritten sessionStorage
  // session_id or a hand-edited `round` field let a client re-answer/re-score
  // the same item without limit, because the per-round dedupe key
  // (session_id, round, content_item_id) was only as strong as its weakest,
  // unauthenticated component. body.session_id/body.round are still accepted
  // on the wire (harmless, and app/quiz/page.tsx still sends session_id for
  // other purposes) but are never read below.
  //
  // Requires a signed-in student whenever sql is configured -- a stricter
  // posture than this route had before (it used to permit a fully anonymous
  // POST to score against a real content_items row, via attributeStudent's
  // student=null path). A round token can only ever be minted by GET
  // /api/questions for an authenticated student in the first place (see that
  // route's header), so an anonymous caller here could never have a genuine
  // one anyway -- this is a side effect of the token requirement, not a
  // separate auth tightening, and is called out explicitly for the
  // adversarial review this change gets before it ships.
  let sessionId: string | null = null
  let round: number | null = null
  let tokenStudentId: string | null = null
  if (sql) {
    const cookieStudent = await getCurrentStudent()
    if (!cookieStudent) {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    const verified = verifyRoundToken(typeof body.round_token === 'string' ? body.round_token : null)
    if (!verified) {
      return Response.json({ ok: false, error: 'missing or invalid round token' }, { status: 400 })
    }
    if (verified.payload.studentId !== cookieStudent.id || verified.payload.gameType !== 'quiz') {
      console.error('answer: round token does not belong to this student or game, refusing to score', {
        cookie_student_id: cookieStudent.id,
        token_student_id: verified.payload.studentId,
        token_game_type: verified.payload.gameType,
      })
      return Response.json({ ok: false, error: 'round token does not belong to this student' }, { status: 400 })
    }
    if (verified.expired) {
      // Expected lifecycle event, not an attack: a genuinely slow student can
      // outlast ROUND_TOKEN_TTL_SECONDS. Never a dead end -- `expired: true`
      // is a distinct, recoverable signal the client uses to end the round
      // gracefully (same as a natural finish) instead of retrying a token
      // that can never become valid again. No event is written for this
      // attempt (nothing was scored), which is correct: the item was never
      // actually graded, so there is nothing to preserve a row for.
      return Response.json({ ok: false, error: 'round expired', expired: true }, { status: 409 })
    }
    sessionId = verified.payload.sittingId
    round = verified.payload.round
    tokenStudentId = verified.payload.studentId
  }

  // Refreshed on every response that reaches this far (same sitting, same
  // round, fresh iat/expiry) so a genuinely long round -- up to 20 questions
  // -- never runs out of a valid token between answers. `null` whenever no
  // token was involved in the first place (sql not configured).
  const refreshedRoundToken =
    sql && tokenStudentId && sessionId && round !== null
      ? issueRoundToken(sessionId, round, tokenStudentId, 'quiz')
      : null

  // Student attribution + the client/cookie mismatch guard now live in
  // lib/game/answer-commit.ts (package A3 extraction) so the
  // choose-the-right-word answer route shares the exact same behaviour --
  // see that file's header. Same log line, same downgrade-to-null rule as
  // before this refactor.
  const clientStudentId = typeof body.client_student_id === 'string' ? body.client_student_id : null
  const attribution = await attributeStudent(clientStudentId, 'answer', {
    session_id: sessionId,
    item_id: itemId,
  })
  const student = attribution.student
  let studentIdForInsert = attribution.studentIdForInsert

  // events.course_id: resolved server-side, never from the client -- same
  // rule as student_id, see attributeStudent's own header. Only attempted
  // when sql is configured (a null sql means the seed-fallback path below,
  // which never inserts anything -- resolving a course here would be a
  // wasted Neon round-trip at best, and could spuriously break the "always
  // playable with no DATABASE_URL" contract at worst) and when this row will
  // actually carry a non-null student_id (studentIdForInsert survives
  // attributeStudent's mismatch guard).
  //
  // REVERSED (adversarial review of the course_id wiring, 21 Aug 2026): this
  // used to fail closed (403/503) on 'no-enrollment'/'error', which inverted
  // the FK-retry's own purpose -- preserving an event when attribution fails,
  // never rejecting it. 'error' (a transient Neon fetch) and 'no-enrollment'
  // now downgrade this commit to student_id = null, course_id = null instead
  // of refusing the request -- exactly the shape db/032's CHECK constraint
  // (`student_id is null or course_id is not null`) exists to allow. A
  // student must never have an already-graded answer rejected mid-quiz
  // because of a transient enrollment SELECT; a countable anonymous row beats
  // a gap in the research dataset. 'no-session' is unchanged: genuine auth,
  // not an attribution failure, and stays a hard 401 (not expected to be
  // reachable here anyway, since studentIdForInsert non-null already implies
  // getCurrentStudent() succeeded, the same cached call resolveCurrentStudentCourseId uses).
  let courseId: string | null = null
  if (sql && studentIdForInsert) {
    const courseResult = await resolveCurrentStudentCourseId()
    if (!courseResult.ok) {
      if (courseResult.reason === 'no-session') {
        console.error('answer: could not resolve a course for this student, refusing to score an unattributable event', {
          student_id: studentIdForInsert,
          reason: courseResult.reason,
          session_id: sessionId,
          item_id: itemId,
        })
        return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
      }
      console.warn('answer: could not resolve a course for this student, preserving the event anonymously', {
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

  // HIGH 1 fix (14 Aug 2026, second independent adversarial review of the
  // experimental-arm package): `lever`/`time_limit` written below are now
  // ALWAYS this route's own view of the student's actual assigned arm,
  // never anything the client claims -- see lib/game/round-lever.ts's
  // header for the exploit this closes (a devtools-tampered sessionStorage
  // GameConfig could set config.lever='time' and an inflated
  // config.timeDose and have both logged as truth). body.lever/body.time_limit
  // are never read.
  const arm = await getCurrentStudentArm()
  const serverLever = resolveArmLever(arm)
  const serverTimeDose = resolveArmTimeDose(arm)

  // The answer key, looked up server-side only -- never trusted from the client.
  let answerIndex: number | null = null
  let optionCount: number | null = null
  let usedSeedFallback = false

  if (sql) {
    try {
      const rows = (await sql`
        select answer, options from content_items where id = ${itemId} and kind = 'mcq'
      `) as Array<{ answer: number; options: string[] }>
      if (rows.length > 0) {
        answerIndex = rows[0].answer
        optionCount = rows[0].options.length
      }
    } catch (err) {
      console.error('answer: content_items lookup failed', err)
    }
  }
  if (answerIndex === null) {
    // FIX 5: this is the seed-fallback path -- either there's no DB, or this
    // item id isn't in content_items. Either way the student is about to be
    // scored off the seed bank, not real course content, and that must never
    // be silently indistinguishable from a normal content_items row.
    const seed = findSeedAnswer(itemId)
    if (seed) {
      answerIndex = seed.answer
      optionCount = seed.optionCount
      usedSeedFallback = true
      console.warn('answer: scoring from seed fallback bank, not content_items', { itemId, sessionId })
    }
  }
  if (answerIndex === null || optionCount === null) {
    return Response.json({ ok: false, error: 'unknown item id' }, { status: 404 })
  }
  if (selected !== null && (selected < 0 || selected >= optionCount)) {
    return Response.json({ ok: false, error: 'option index out of range' }, { status: 400 })
  }

  const correct = selected !== null && selected === answerIndex
  const pointsDelta = correct ? game.points.correct : game.points.wrong

  // `round_net_before` is client-supplied context, not a scoring input -- it only
  // shapes the informational `net_after` column. If it's wrong, only that running
  // total is off; `is_correct` and `points_delta` (the facts the paper rests on)
  // are always computed above, from the server-side answer key and the registry.
  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  const netAfter = netBefore + pointsDelta

  if (sql && sessionId) {
    // FIX 2 (reworked): one scored commit per (student, session, round,
    // item, boards_completed) -- now enforced by the INSERT itself, not a
    // preceding SELECT. `on conflict ... do nothing returning id` targets
    // db/008's events_answer_commit_uidx; `rows.length > 0` is how
    // insertAnswerAtomic (lib/game/answer-commit.ts) tells "this call won
    // the row" apart from "some other commit already holds this key" without
    // a second query. FIX 5 (cont.): `question_id` is a legacy column from
    // the old `questions` table -- every content_items-driven insert here
    // has always written it as null (content_item_id is the forward path
    // now, db/004). That makes it free, additive-only real estate to carry a
    // fallback marker without a migration: 'seed-fallback' only ever appears
    // on rows scored off the seed bank, never on a real content_items row.
    // Reconstructed from this (student, session, round)'s own prior
    // question_answered rows -- see lib/game/round-lever.ts's header. `null`
    // whenever serverLever isn't 'time' (unassigned/no-session student),
    // matching the pre-existing client logging convention.
    const serverTimeLimit = await resolveRoundLeverTimeLimit(
      serverLever,
      serverTimeDose,
      'item',
      student ? { sql, studentId: student.id, sessionId, round, gameType: gameId, eventType: 'question_answered' } : null,
      'answer'
    )

    // FIX 6 (adversarial review, 21 Aug 2026, shared defect with
    // app/api/word/answer/route.ts -- see that file's identical comment for
    // the full reasoning): `on conflict` alone no longer catches a double
    // score once a preserve-anonymously row (student_id null, added by
    // 4271ea9) can exist for this same (session_id, round, item) -- the
    // uidx keys on student_id too, so a null-student row and a real-student
    // row for the same item are different keys to it. The `where not
    // exists (...)` below is an additional, application-level guard on
    // session_id + round + content_item_id alone (any student_id), run
    // inside this one INSERT statement so it does not reopen the
    // SELECT-then-INSERT race FIX 2 above closed. It closes the sequential
    // case (an earlier commit must already be visible before this item can
    // be re-served/re-submitted); the remaining narrow concurrent case is
    // closed properly by db/034 (DRAFT, NOT YET APPLIED), which drops
    // student_id from events_answer_commit_uidx's key.
    const insertAnswerEvent = (studentId: string | null) =>
      sql`
        insert into events
          (session_id, student_id, course_id, event_type, game_type, mode, lever, round, question_id,
           content_item_id, selected_option, difficulty_level, time_limit, time_taken_ms,
           is_correct, points_delta, negative_applied, net_after)
        select ${sessionId}, ${studentId}, ${studentId === null ? null : courseId}, 'question_answered', ${gameId},
           ${typeof body.mode === 'string' ? body.mode : null},
           ${serverLever},
           ${round},
           ${usedSeedFallback ? 'seed-fallback' : null}, ${itemId}, ${selected},
           ${typeof body.difficulty_level === 'number' ? body.difficulty_level : null},
           ${serverTimeLimit},
           ${typeof body.time_taken_ms === 'number' ? body.time_taken_ms : null},
           ${correct}, ${pointsDelta}, ${!correct}, ${netAfter}
        where not exists (
          select 1 from events e2
          where e2.event_type = 'question_answered'
            and e2.game_type = ${gameId}
            and e2.session_id = ${sessionId}
            and e2.round is not distinct from ${round}
            and e2.content_item_id = ${itemId}
        )
        on conflict (session_id, round, content_item_id, student_id, boards_completed)
          where event_type = 'question_answered' and content_item_id is not null
          do nothing
        returning id
      ` as unknown as Promise<Array<{ id: unknown }>>
    // FIX 4: mirror app/api/events/route.ts's retry -- a stale session cookie
    // pointing at a students row that's gone (branch reset, re-seed) fails
    // the FK on student_id. Retrying once with a null student_id keeps the
    // row (and the research dataset) instead of silently losing this answer.
    // Now folded into insertAnswerAtomic's three-way classification -- see
    // lib/game/answer-commit.ts.
    const commit = await insertAnswerAtomic(insertAnswerEvent, studentIdForInsert, 'answer')

    if (commit.outcome === 'conflict') {
      // A genuine duplicate -- some other commit (a concurrent request, or an
      // earlier one) already holds this key. Idempotent: look up what that
      // commit actually recorded and return the SAME result, so a client
      // that submitted successfully but never saw the response (dropped
      // network, retry) does not lose the points it already earned. Falls
      // back to a bare rejection if the lookup itself fails or the row is
      // somehow gone -- never fabricate a result. Deliberately still `ok:
      // false` / 409, not `ok: true`: the existing client (app/quiz/page.tsx)
      // only branches on `!res.ok || !data.ok` and has no duplicate-specific
      // handling at all -- flipping this to `ok: true` would make it treat a
      // replay as a brand-new score and double-count the round total, which
      // is the exact bug this fix exists to prevent. The extra fields here
      // are additive so a future client update can use them without a
      // breaking change to this contract.
      const recorded = await findCommittedAnswer(sql, sessionId, round, itemId, gameId, commit.studentIdUsed, 'answer')
      if (recorded) {
        return Response.json(
          {
            ok: false,
            error: 'already answered',
            duplicate: true,
            correct: recorded.isCorrect,
            correctIndex: answerIndex,
            pointsDelta: recorded.pointsDelta,
            netAfter: recorded.netAfter,
            roundToken: refreshedRoundToken,
          },
          { status: 409 }
        )
      }
      return Response.json({ ok: false, error: 'already answered', duplicate: true, roundToken: refreshedRoundToken }, { status: 409 })
    }
    // REVERSED (adversarial review of the course_id wiring, 21 Aug 2026):
    // FIX 4's original contract silently returned a score even when
    // commit.outcome === 'error', reasoning that a lost log row was worth
    // less than failing a student's already-decided answer. That trade-off
    // stops being safe now that a pre-migration deploy (events.course_id not
    // yet applied to live Neon) makes EVERY insert fail with the same
    // non-retryable 42703 undefined_column -- silently discarding the ENTIRE
    // research dataset while every student keeps seeing ok:true. Scoring
    // correctness (making that condition loud) now outranks best-effort
    // logging: 'error' is a hard failure, never folded into a success
    // response. 'error' must still never be treated the same as 'conflict' --
    // an insert failure is not evidence of a duplicate.
    if (commit.outcome === 'error') {
      return Response.json({ ok: false, error: 'failed to record answer' }, { status: 500 })
    }
  }

  return Response.json({ ok: true, correct, correctIndex: answerIndex, pointsDelta, netAfter, roundToken: refreshedRoundToken })
}
