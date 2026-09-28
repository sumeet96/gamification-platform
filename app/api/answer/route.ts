import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { findSeedAnswer } from '@/lib/game/questions.server'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { commitQuizAnswer, resolveQuizServeAnchor } from '@/lib/quiz-serve-anchor'

function parseSelected(body: Record<string, unknown>): number | null | 'invalid' {
  if (body.selected === null) return null
  if (
    typeof body.selected === 'number'
    && Number.isSafeInteger(body.selected)
    && body.selected >= -2147483648
    && body.selected <= 2147483647
  ) return body.selected
  return 'invalid'
}

/** Keep the no-DATABASE_URL seed development path playable. It writes no
 * research event and therefore has no durable marker; this is the only path
 * where request item_id/game_type remain scoring inputs. */
function scoreSeedAnswer(body: Record<string, unknown>, selected: number | null) {
  const itemId = typeof body.item_id === 'string' ? body.item_id : null
  if (!itemId) return Response.json({ ok: false, error: 'missing item_id' }, { status: 400 })

  const gameId = typeof body.game_type === 'string' ? body.game_type : null
  if (!gameId) return Response.json({ ok: false, error: 'missing game_type' }, { status: 400 })

  let game
  try {
    game = getGame(gameId)
  } catch {
    return Response.json({ ok: false, error: 'unknown game_type' }, { status: 400 })
  }
  if (
    (gameId !== 'quiz-normal' && gameId !== 'quiz-rapid')
    || game.primitive !== 'mcq'
    || game.points.kind !== 'flat'
  ) {
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }

  const seed = findSeedAnswer(itemId)
  if (!seed) return Response.json({ ok: false, error: 'unknown item id' }, { status: 404 })
  if (selected !== null && (selected < 0 || selected >= seed.optionCount)) {
    return Response.json({ ok: false, error: 'option index out of range' }, { status: 400 })
  }

  const correct = selected !== null && selected === seed.answer
  const pointsDelta = correct ? game.points.correct : game.points.wrong
  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  return Response.json({
    ok: true,
    correct,
    correctIndex: seed.answer,
    pointsDelta,
    netAfter: netBefore + pointsDelta,
  })
}

// POST /api/answer -- DB mode requires a server-owned serve_nonce. The nonce
// resolves student/course/item/game/release from quiz_serve_anchors; body
// item_id, game_type, session_id and round never form a dedupe/scoring key.
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const selected = parseSelected(body)
  if (selected === 'invalid') {
    return Response.json({ ok: false, error: 'invalid selected' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return scoreSeedAnswer(body, selected)

  const serveNonce = typeof body.serve_nonce === 'string' && body.serve_nonce.length > 0
    ? body.serve_nonce
    : null
  if (!serveNonce) {
    return Response.json({ ok: false, error: 'missing serve_nonce' }, { status: 400 })
  }

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const [course, resolved] = await Promise.all([
    resolveCurrentStudentCourseId(),
    resolveQuizServeAnchor(sql, {
      nonce: serveNonce,
      studentId: student.id,
    }),
  ])
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    return Response.json({ ok: false, error: 'no active course' }, { status: 409 })
  }

  if (resolved.outcome === 'error') return serviceUnavailable()
  if (resolved.outcome === 'not-found') {
    return Response.json({ ok: false, error: 'invalid serve_nonce' }, { status: 409 })
  }

  if (course.courseId !== resolved.anchor.courseId) {
    return Response.json({ ok: false, error: 'no active course' }, { status: 409 })
  }

  // game_type comes only from the DB marker. This also preserves an already
  // issued attempt after courses.active_content_release_id switches: answer
  // redemption never re-filters the marker through the new active release.
  const game = getGame(resolved.anchor.gameType)
  if (game.points.kind !== 'flat') {
    console.error('answer: quiz marker resolved to a non-flat game', resolved.anchor)
    return Response.json({ ok: false, error: 'invalid serve marker' }, { status: 500 })
  }

  const priorSolves = (await sql`
    select id
    from events
    where student_id = ${student.id}
      and course_id = ${course.courseId}
      and content_item_id = ${resolved.anchor.itemId}
      and (game_type = 'quiz-normal' or game_type = 'quiz-rapid' or game_type = 'quiz')
      and event_type = 'question_answered'
      and is_correct = true
    limit 1
  `) as Array<{ id: number }>
  const previouslyAnswered = priorSolves.length > 0

  const committed = await commitQuizAnswer(sql, {
    nonce: serveNonce,
    studentId: student.id,
    courseId: course.courseId,
    selected,
    correctPoints: previouslyAnswered ? 0 : game.points.correct,
    wrongPoints: game.points.wrong,
  })

  if (!committed) return serviceUnavailable()
  if (committed.outcome === 'expired') {
    return Response.json(
      { ok: false, error: 'serve marker expired', retry: 'refetch' },
      { status: 409 }
    )
  }
  if (committed.outcome === 'invalid-selection') {
    return Response.json({ ok: false, error: 'option index out of range' }, { status: 400 })
  }
  if (committed.outcome === 'invalid') {
    return Response.json({ ok: false, error: 'invalid serve_nonce' }, { status: 409 })
  }

  return Response.json({
    ok: true,
    duplicate: committed.outcome === 'replay',
    correct: committed.correct,
    correctIndex: committed.correctIndex,
    pointsDelta: committed.pointsDelta,
    netAfter: committed.netAfter,
    previouslyAnswered,
  })
}
