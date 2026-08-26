import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { findSeedAnswer } from '@/lib/game/questions.server'
import { attributeStudent, insertAnswerAtomic, findCommittedAnswer } from '@/lib/game/answer-commit'
import { getCurrentStudent, getCurrentStudentArm, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { readBoardToken } from '@/lib/auth/board-token'
import { resolveQuizTokenAnchor, ITEM_TOKEN_TTL_SECONDS } from '@/lib/games/quiz-token-anchor'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundLeverTimeLimit } from '@/lib/game/round-lever'

// POST /api/answer -- scores one MCQ question (Package 2 of the rotating-
// session_id/round fix, docs/architecture/answer-scoring-anchor-design.md).
//
// THE WRITE-SIDE REKEY IS THE POINT OF THIS FILE (design doc, "THE central
// property: rekey the WRITE, not just the read"). A presented, verified
// token is an AUTHORISATION artefact proving this actor was served this exact
// question. It is NOT the dedupe key: `resolveQuizTokenAnchor` independently
// re-resolves the oldest still-live, un-redeemed `board_token_issued` marker
// for (student, item, game type) and THAT anchor's own nonce -- never
// `tokenPayload.nonce` -- is what gets written to `answer_nonce`.
//
// FAIL CLOSED ON A NULL ANCHOR (Rule 1): if resolveQuizTokenAnchor finds no
// eligible marker, this route 409s with `retry: 'refetch'` -- it NEVER falls
// back to the presented token's own nonce.
//
// The item id this route scores comes ONLY from `tokenPayload.itemIds[0]` --
// `body.item_id` is never read in code.
//
// CLIENT CONTRACT -- three distinguishable response shapes on failure:
//   * `{duplicate:true, correct, correctIndex, pointsDelta, netAfter}` -- GENUINE replay (HTTP 409)
//   * `{error:'token superseded'|'token expired', retry:'refetch'}` -- token rejected, no score recorded (HTTP 409 / 400)
//   * `{error:...}` -- any other failure
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  // null = no option selected (time-pressure lever timeout). Always scored as
  // wrong, never a validation error -- anything else must be a real integer index.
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
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }

  const sql = getSql()

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  // Verify the token BEFORE trusting anything else in the body
  const token = typeof body.token === 'string' ? body.token : null
  if (!token) return Response.json({ ok: false, error: 'missing token' }, { status: 400 })
  const tokenPayload = readBoardToken(token)
  if (!tokenPayload) {
    return Response.json({ ok: false, error: 'token expired', retry: 'refetch' }, { status: 400 })
  }
  if (tokenPayload.gameType !== gameId) {
    console.error('answer: token gameType mismatch', {
      token_game_type: tokenPayload.gameType,
      expected: gameId,
    })
    return Response.json({ ok: false, error: 'token is not valid for this game' }, { status: 400 })
  }
  const itemId = tokenPayload.itemIds.length === 1 ? tokenPayload.itemIds[0] : null
  if (!itemId) return Response.json({ ok: false, error: 'invalid token payload' }, { status: 400 })
  if (tokenPayload.studentId !== student.id) {
    console.error('answer: token student mismatch', {
      token_student_id: tokenPayload.studentId,
      cookie_student_id: student.id,
    })
    return Response.json({ ok: false, error: 'token does not belong to this student' }, { status: 401 })
  }

  const sessionId = typeof body.session_id === 'string' ? body.session_id : null
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })
  const round = typeof body.round === 'number' ? body.round : null

  // RULE 1 -- the commit resolves its own nonce
  let anchor: { nonce: string } | null = null
  if (sql) {
    anchor = await resolveQuizTokenAnchor(sql, {
      studentId: student.id,
      itemId,
      gameType: gameId,
      ttlSeconds: ITEM_TOKEN_TTL_SECONDS,
    })
    if (!anchor) {
      return Response.json({ ok: false, error: 'token superseded', retry: 'refetch' }, { status: 409 })
    }
  }

  const clientStudentId = typeof body.client_student_id === 'string' ? body.client_student_id : null
  const attribution = await attributeStudent(clientStudentId, 'answer', {
    session_id: sessionId,
    item_id: itemId,
  })
  let studentIdForInsert = attribution.studentIdForInsert
  const actorKey = student.id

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

  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  const netAfter = netBefore + pointsDelta

  const difficultyHonored = tokenPayload.difficultyHonored
  const requestedDifficultyLevel = typeof body.difficulty_level === 'number' ? body.difficulty_level : null
  const difficultyLevel = difficultyHonored ? requestedDifficultyLevel : null

  if (sql && anchor) {
    const serverTimeLimit = await resolveRoundLeverTimeLimit(
      serverLever,
      serverTimeDose,
      'item',
      studentIdForInsert
        ? { sql, studentId: studentIdForInsert, sessionId, round, gameType: gameId, eventType: 'question_answered' }
        : null,
      'answer'
    )

    // THE WRITE-SIDE REKEY (Rule 1): `answer_nonce` is `anchor.nonce`, resolved
    // fresh from the DB. Targets db/035's events_answer_nonce_uidx.
    const insertAnswerEvent = (studentId: string | null) =>
      sql`
        insert into events
          (session_id, student_id, course_id, event_type, game_type, mode, lever, round, question_id,
           content_item_id, selected_option, difficulty_level, time_limit, time_taken_ms,
           is_correct, points_delta, negative_applied, net_after, actor_key, answer_nonce)
        values
          (${sessionId}, ${studentId}, ${studentId === null ? null : courseId}, 'question_answered', ${gameId},
           ${typeof body.mode === 'string' ? body.mode : null},
           ${serverLever},
           ${round},
           ${usedSeedFallback ? 'seed-fallback' : null},
           ${itemId}, ${selected},
           ${difficultyLevel},
           ${serverTimeLimit},
           ${typeof body.time_taken_ms === 'number' ? body.time_taken_ms : null},
           ${correct}, ${pointsDelta}, ${!correct}, ${netAfter},
           ${actorKey}, ${anchor.nonce})
        on conflict (answer_nonce) where event_type = 'question_answered' and answer_nonce is not null
          do nothing
        returning id
      ` as unknown as Promise<Array<{ id: unknown }>>

    const commit = await insertAnswerAtomic(insertAnswerEvent, studentIdForInsert, 'answer')

    if (commit.outcome === 'conflict') {
      const recorded = await findCommittedAnswer(sql, anchor.nonce, actorKey, 'answer')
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
          },
          { status: 409 }
        )
      }
      return Response.json({ ok: false, error: 'already answered', duplicate: true }, { status: 409 })
    }
    if (commit.outcome === 'error') {
      return Response.json({ ok: false, error: 'failed to record answer' }, { status: 500 })
    }
  }

  return Response.json({ ok: true, correct, correctIndex: answerIndex, pointsDelta, netAfter })
}
