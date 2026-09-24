import type { NeonQueryFunction } from '@neondatabase/serverless'
import type { BoardAttempt } from '@/lib/games/board-attempt'
import { loadLatestBoardAttemptProgress } from '@/lib/games/board-attempt'
import { finalizeMatchAttempt } from '@/app/api/match/submit/route'
import { finalizeConnectionsAttempt } from '@/app/api/connections/submit/route'
import { finalizeCrosswordAttempt } from '@/app/api/crossword/submit/route'
import { applyCheckedWrongOverride, gradeBoard, scoreBoard, timeBonusFor, type CrosswordBoard } from '@/lib/games/crossword'

type Sql = NeonQueryFunction<false, false>

/** Close one deadline-past attempt from its immutable serve and acknowledged
 * progress snapshots. Every finalizer claims `state='open'`, so this is safe
 * to call from both the bounded cron worker and a returning student's GET. */
export async function expireBoardAttempt(sql: Sql, attempt: BoardAttempt): Promise<boolean> {
  if (attempt.gameType === 'match') {
    const timedOut = attempt.deadlineAt !== null
    return Boolean(await finalizeMatchAttempt(sql, {
      attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
      gameType: 'match', nonce: attempt.currentTokenNonce, boardId: null, itemIds: attempt.servedItemIds,
    }, attempt, timedOut ? 'submitted' : 'abandoned', 'expiry', attempt.currentProgressVersion, timedOut))
  }

  if (attempt.gameType === 'connections' && attempt.scoringSnapshot.gameType === 'connections') {
    const rows = await finalizeConnectionsAttempt(sql, {
      attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
      nonce: attempt.currentTokenNonce, progressVersion: attempt.currentProgressVersion, terminalSource: 'expiry',
    })
    return rows.length > 0
  }

  if (attempt.gameType === 'crossword' && attempt.scoringSnapshot.gameType === 'crossword') {
    const snapshot = attempt.scoringSnapshot
    const progress = await loadLatestBoardAttemptProgress(sql, attempt)
    const cells = progress?.gameType === 'crossword' ? progress.cells : {}
    const board: CrosswordBoard = {
      boardId: snapshot.boardId,
      subject: '',
      entries: snapshot.entries.map(({ contentItemId, answer, x, y, direction }) => ({ contentItemId, answer, x, y, direction })),
    }
    const grading = applyCheckedWrongOverride(
      gradeBoard(board, new Map(Object.entries(cells))),
      new Set(progress?.gameType === 'crossword' ? progress.hardCheckedItemIds : []),
    )
    const checksUsed = progress?.gameType === 'crossword' ? progress.checksUsed : 0
    const elapsed = attempt.expiresAt.getTime() - attempt.openedAt.getTime()
    const scored = scoreBoard(
      grading,
      checksUsed,
      board.entries.length,
      snapshot.points,
      timeBonusFor(elapsed, (snapshot.timeWindowSeconds ?? 0) * 1000, snapshot.points.maxTimeBonus),
    )
    const rows = await finalizeCrosswordAttempt(sql, {
      attemptId: attempt.id, studentId: attempt.studentId, courseId: attempt.courseId,
      nonce: attempt.currentTokenNonce, terminalReason: 'abandoned', terminalSource: 'expiry',
      progressVersion: attempt.currentProgressVersion,
      checksUsed, correct: grading.correct, wrong: grading.wrong, notAttempted: grading.notAttempted,
      timeLimit: snapshot.timeWindowSeconds, clientElapsed: null, serverElapsed: elapsed,
      lever: attempt.lever ?? 'none', perfect: scored.perfect, net: scored.net,
      negativeApplied: grading.wrong > 0,
    })
    return rows.length > 0
  }

  return false
}
