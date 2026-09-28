import { timeBonusFor } from '../games/crossword.ts'

// Study rule: quitting Match costs the same leaderboard points as timing out
// its six-pair board. Ordinary Match game scoring and pair events stay intact.
export const MATCH_ABANDON_LEADERBOARD_PENALTY = -20
export const LEADERBOARD_SCORING_VERSION = 'v4'

export interface LeaderboardScoreEvent {
  eventId?: string | number | null
  studentId: string
  contentItemId?: string | null
  gameType: string | null
  eventType: string
  pointsDelta: number | null
  boardAttemptId: string | null
  boardId?: string | null
  terminalReason: string | null
  entriesCorrect: number | null
  entriesWrong: number | null
  entriesNotAttempted: number | null
  timeLimit: number | null
  serverTimeTakenMs: number | null
  maxTimeBonus: number | null
}

/** Calculate ranking points from committed, server-authored scoring facts.
 * Connections accrual is posted before board completion, so only a solved
 * attempt transfers those points into standings. Game points remain intact.
 * Anti-farming: each unique question, term, and board contributes to the
 * leaderboard only on its first successful completion per student. */
export function scoreLeaderboardEvents(events: readonly LeaderboardScoreEvent[]): Map<string, number> {
  const result = new Map<string, number>()
  const solvedConnectionsAttempts = new Set<string>()
  const seenSolvedConnectionsBoards = new Set<string>()
  for (const event of events) {
    if (event.gameType === 'connections' && event.eventType === 'board_complete'
      && event.terminalReason === 'solved' && event.boardAttemptId) {
      const boardKey = `${event.studentId}\0${event.boardId ?? event.boardAttemptId}`
      if (!seenSolvedConnectionsBoards.has(boardKey)) {
        seenSolvedConnectionsBoards.add(boardKey)
        solvedConnectionsAttempts.add(event.boardAttemptId)
      }
    }
  }

  // Callers supply event rows in immutable id order. Unique items and boards
  // contribute once per student; client-rotated session and round values
  // cannot repeatedly raise the standing.
  const firstQuizItem = new Set<string>()
  const firstWordItem = new Set<string>()
  const firstCrosswordBoard = new Set<string>()
  const firstMatchItem = new Set<string>()
  const matchAttemptsWithNewItems = new Set<string>()

  for (const event of events) {
    if (event.pointsDelta === null) continue
    let contribution = event.pointsDelta
    if (event.gameType === 'quiz-normal' || event.gameType === 'quiz-rapid') {
      if (!event.contentItemId) continue
      const key = `${event.studentId}\0${event.contentItemId}`
      if (firstQuizItem.has(key)) continue
      firstQuizItem.add(key)
    } else if (event.gameType === 'choose-word') {
      if (event.contentItemId) {
        const key = `${event.studentId}\0${event.contentItemId}`
        if (firstWordItem.has(key)) continue
        firstWordItem.add(key)
      }
    } else if (event.gameType === 'connections') {
      contribution = event.boardAttemptId && solvedConnectionsAttempts.has(event.boardAttemptId)
        && (event.eventType === 'group_solved' || event.eventType === 'board_complete')
        ? contribution : 0
    } else if (event.gameType === 'crossword' && event.eventType === 'board_complete') {
      const boardKey = `${event.studentId}\0${event.boardId ?? event.boardAttemptId}`
      if (firstCrosswordBoard.has(boardKey)) {
        contribution = 0
      } else {
        firstCrosswordBoard.add(boardKey)
        const entries = (event.entriesCorrect ?? 0) + (event.entriesWrong ?? 0) + (event.entriesNotAttempted ?? 0)
        if (entries <= 0 || event.maxTimeBonus === null) {
          throw new Error('Crossword completion lacks an immutable scoring snapshot')
        }
        const rawBonus = timeBonusFor(
          event.serverTimeTakenMs ?? Number.POSITIVE_INFINITY,
          (event.timeLimit ?? 0) * 1000,
          event.maxTimeBonus
        )
        contribution -= Math.round(rawBonus * (event.entriesCorrect ?? 0) / entries)
      }
    } else if (event.gameType === 'match') {
      if (event.terminalReason === 'abandoned') {
        // A partial board can have correct placements, but Exit cannot avoid
        // the same -20 standing as a board whose server timer elapsed. The
        // board completion carries the one penalty; pair rows add nothing.
        contribution = event.eventType === 'board_complete' ? MATCH_ABANDON_LEADERBOARD_PENALTY : 0
      } else if (event.eventType === 'question_answered') {
        if (event.contentItemId) {
          const key = `${event.studentId}\0${event.contentItemId}`
          if (firstMatchItem.has(key)) {
            contribution = 0
          } else {
            firstMatchItem.add(key)
            if (event.boardAttemptId) matchAttemptsWithNewItems.add(event.boardAttemptId)
          }
        } else {
          if (event.boardAttemptId) matchAttemptsWithNewItems.add(event.boardAttemptId)
        }
      } else if (event.eventType === 'board_complete') {
        if (contribution > 0 && event.boardAttemptId && !matchAttemptsWithNewItems.has(event.boardAttemptId)) {
          contribution = 0
        }
      }
    }
    result.set(event.studentId, (result.get(event.studentId) ?? 0) + contribution)
  }
  return result
}

export interface RankedStudent { studentId: string; firstName: string; points: number }
export interface RankedEntry extends RankedStudent { rank: number }

/** Competition rank: ties at fifth are visible; negative point totals are included per 28 Sep rule update. Zero-point (unplayed) totals are excluded. */
export function topFiveWithTies(students: readonly RankedStudent[]): RankedEntry[] {
  const sorted = students.filter((student) => student.points !== 0)
    .sort((a, b) => b.points - a.points || a.firstName.localeCompare(b.firstName) || a.studentId.localeCompare(b.studentId))
  let previousPoints: number | null = null
  let rank = 0
  return sorted.map((student, index) => {
    if (student.points !== previousPoints) rank = index + 1
    previousPoints = student.points
    return { ...student, rank }
  }).filter((student) => student.rank <= 5)
}
