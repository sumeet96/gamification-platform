import { randomUUID } from 'node:crypto'
import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { findSeedAnswer } from '@/lib/game/questions.server'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { getCurrentStudentArmResult } from '@/lib/auth/current-student'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundTimeLimit } from '@/lib/game/round-lever'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import {
  computeQuizServeBucket,
  commitQuizAnswer,
  issueQuizServeAnchor,
  loadPendingQuizServeAnchor,
} from '@/lib/quiz-serve-anchor'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'

// POST /api/questions/serve
// Body itemId/gameType are requests, never scoring authority. In DB mode this
// endpoint snapshots a currently reviewed/live MCQ from the active release
// into a server-owned marker. The answer route trusts only that marker.
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const itemId = typeof body.itemId === 'string' ? body.itemId : null
  const gameType = typeof body.gameType === 'string' ? body.gameType : null
  if (!itemId) return Response.json({ ok: false, error: 'missing itemId' }, { status: 400 })
  if (!gameType) return Response.json({ ok: false, error: 'missing gameType' }, { status: 400 })

  let game
  try {
    game = getGame(gameType)
  } catch {
    return Response.json({ ok: false, error: 'unknown gameType' }, { status: 400 })
  }
  if (
    (gameType !== 'quiz-normal' && gameType !== 'quiz-rapid')
    || game.primitive !== 'mcq'
    || game.points.kind !== 'flat'
  ) {
    return Response.json({ ok: false, error: 'unsupported gameType' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) {
    // Local seed-only development has no durable research event and therefore
    // no DB marker to consume. Keep that existing explicit fallback only.
    if (!findSeedAnswer(itemId)) {
      return Response.json({ ok: false, error: 'unknown item id' }, { status: 404 })
    }
    return Response.json({ ok: true, serveNonce: null, timeLimit: null })
  }

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    return Response.json({ ok: false, error: 'no active course' }, { status: 409 })
  }
  const courseId = course.courseId
  const servingSql = sql
  const studentId = student.id

  const sessionId = typeof body.sessionId === 'string' && body.sessionId.length > 0
    ? body.sessionId
    : null
  if (!sessionId) {
    return Response.json({ ok: false, error: 'missing sessionId' }, { status: 400 })
  }
  const round = body.round === null
    ? null
    : typeof body.round === 'number'
      && Number.isSafeInteger(body.round)
      && body.round >= -2147483648
      && body.round <= 2147483647
      ? body.round
      : 'invalid'
  if (round === 'invalid') {
    return Response.json({ ok: false, error: 'invalid round' }, { status: 400 })
  }

  async function resumeOrClosePending(): Promise<Response | null> {
    // A refresh, a different requested item, or a changed client session must
    // not make an unanswered item disappear from the research record.
    for (let attempt = 0; attempt < 3; attempt++) {
      const pending = await loadPendingQuizServeAnchor(servingSql, studentId, courseId)
      if (pending.outcome === 'error') return serviceUnavailable()
      if (pending.outcome === 'none') return null
      if (pending.outcome !== 'found') return serviceUnavailable()
      const anchor = pending.anchor
      if (!anchor.expired && anchor.gameType === gameType
        && (anchor.remainingTimeSeconds === null || anchor.remainingTimeSeconds > 0)) {
        return Response.json({ ok: true, serveNonce: anchor.nonce,
          timeLimit: anchor.timeLimit, remainingTimeSeconds: anchor.remainingTimeSeconds,
          question: anchor.question, resumed: true })
      }
      const pendingGame = getGame(anchor.gameType)
      if (pendingGame.points.kind !== 'flat') return serviceUnavailable()
      const closed = await commitQuizAnswer(servingSql, {
        nonce: anchor.nonce, studentId, courseId,
        selected: null, correctPoints: pendingGame.points.correct,
        wrongPoints: pendingGame.points.wrong,
      })
      if (!closed || (closed.outcome !== 'inserted' && closed.outcome !== 'replay')) return serviceUnavailable()
    }
    return serviceUnavailable()
  }

  const recovery = await resumeOrClosePending()
  if (recovery) return recovery

  const availability = await getCourseGameAvailability(sql, courseId)
  if (!availability) return serviceUnavailable()
  if (!availability.games.quiz.available) return gameUnavailable()

  const armResult = await getCurrentStudentArmResult()
  if (!armResult.ok) return serviceUnavailable()
  const lever = resolveArmLever(armResult.arm)
  const timeDose = resolveArmTimeDose(armResult.arm)
  // The timer study uses one fixed, server-derived per-item window. Deriving
  // a streak from client-chosen session/round labels would let a student reset
  // the clock by rotating those labels between serves.
  const timeLimit = lever === 'time'
    ? resolveRoundTimeLimit(lever, timeDose, [], 'item')
    : null

  const issued = await issueQuizServeAnchor(sql, {
    nonce: randomUUID(),
    studentId: student.id,
    courseId,
    itemId,
    gameType,
    serveBucket: computeQuizServeBucket(),
    sessionId,
    round,
    lever,
    timeLimit,
  })

  if (issued.outcome === 'issued') {
    return Response.json({ ok: true, serveNonce: issued.nonce, timeLimit: issued.timeLimit })
  }
  if (issued.outcome === 'recently-served') {
    const racedRecovery = await resumeOrClosePending()
    if (racedRecovery) return racedRecovery
    return Response.json({ ok: false, error: 'recently-served' }, { status: 409 })
  }
  if (issued.outcome === 'ineligible') {
    return Response.json({ ok: false, error: 'item unavailable' }, { status: 404 })
  }
  return serviceUnavailable()
}
