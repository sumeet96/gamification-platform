import { getSql } from '@/lib/db/client'
import { loadExpiredBoardAttempts, loadLatestBoardAttemptProgress } from '@/lib/games/board-attempt'
import { finalizeMatchAttempt } from '@/app/api/match/submit/route'
import { finalizeConnectionsAttempt } from '@/app/api/connections/submit/route'
import { finalizeCrosswordAttempt } from '@/app/api/crossword/submit/route'
import { applyCheckedWrongOverride, gradeBoard, scoreBoard, timeBonusFor, type CrosswordBoard } from '@/lib/games/crossword'

export const runtime = 'nodejs'

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET
  return Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })
  const attempts = await loadExpiredBoardAttempts(sql)
  let closed = 0
  for (const attempt of attempts) {
    try {
      if (attempt.gameType === 'match') {
        const scored = await finalizeMatchAttempt(sql, {
          attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
          gameType: 'match', nonce: attempt.currentTokenNonce, boardId: null, itemIds: attempt.servedItemIds,
        }, attempt, 'abandoned', 'expiry', attempt.currentProgressVersion)
        if (scored) closed++
      } else if (attempt.gameType === 'connections' && attempt.scoringSnapshot.gameType === 'connections') {
        const p = attempt.scoringSnapshot.points
        const rows = await finalizeConnectionsAttempt(sql, {
          attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
          nonce: attempt.currentTokenNonce, reason: 'abandoned', perGroup: p.perGroup,
          terminalSource: 'expiry',
          perfectBonus: p.perfectBonus, mistakePenalty: p.mistakePenalty,
          floorAtOrBelow: p.floorAtOrBelow, floorPenalty: p.floorPenalty,
        })
        if (rows.length) closed++
      } else if (attempt.gameType === 'crossword' && attempt.scoringSnapshot.gameType === 'crossword') {
        const snapshot = attempt.scoringSnapshot
        const progress = await loadLatestBoardAttemptProgress(sql, attempt)
        const cells = progress?.gameType === 'crossword' ? progress.cells : {}
        const board: CrosswordBoard = { boardId: snapshot.boardId, subject: '', entries: snapshot.entries.map(({ contentItemId, answer, x, y, direction }) => ({ contentItemId, answer, x, y, direction })) }
        const grading = applyCheckedWrongOverride(gradeBoard(board, new Map(Object.entries(cells))), new Set(progress?.gameType === 'crossword' ? progress.hardCheckedItemIds : []))
        const checksUsed = progress?.gameType === 'crossword' ? progress.checksUsed : 0
        const elapsed = attempt.expiresAt.getTime() - attempt.openedAt.getTime()
        const scored = scoreBoard(grading, checksUsed, board.entries.length, snapshot.points, timeBonusFor(elapsed, snapshot.timeWindowSeconds * 1000, snapshot.points.maxTimeBonus))
        const rows = await finalizeCrosswordAttempt(sql, {
          attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
          nonce: attempt.currentTokenNonce, terminalReason: 'abandoned', terminalSource: 'expiry',
          checksUsed, correct: grading.correct, wrong: grading.wrong, notAttempted: grading.notAttempted,
          timeLimit: snapshot.timeWindowSeconds, clientElapsed: null, serverElapsed: elapsed,
          lever: attempt.lever ?? 'none', perfect: scored.perfect, net: scored.net, negativeApplied: grading.wrong > 0,
        })
        if (rows.length) closed++
      }
    } catch (error) {
      console.error('stale-board-expiry: attempt finalization failed', { attemptId: attempt.id, error })
    }
  }
  return Response.json({ ok: true, examined: attempts.length, closed })
}
