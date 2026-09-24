import { timeBonusFor } from '../games/crossword.ts'

// Study rule: quitting Match costs the same leaderboard points as timing out
// its six-pair board. Ordinary Match game scoring and pair events stay intact.
export const MATCH_ABANDON_LEADERBOARD_PENALTY = -20
export const LEADERBOARD_SCORING_VERSION = 'v2'

export interface LeaderboardScoreEvent {
  eventId?: string | number | null
  studentId: string
  contentItemId?: string | null
  gameType: string | null
  eventType: string
  pointsDelta: number | null
  boardAttemptId: string | null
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
 * attempt transfers those points into standings. Game points remain intact. */
export function scoreLeaderboardEvents(events: readonly LeaderboardScoreEvent[]): Map<string, number> {
  const result = new Map<string, number>()
  const solvedConnections = new Set<string>()
  const firstQuizItem = new Set<string>()
  for (const event of events) {
    if (event.gameType === 'connections' && event.eventType === 'board_complete'
      && event.terminalReason === 'solved' && event.boardAttemptId) {
      solvedConnections.add(event.boardAttemptId)
    }
  }

  // Callers supply event rows in immutable id order. A quiz item contributes
  // once per student across normal/rapid rounds and releases; client-rotated
  // session and round values cannot repeatedly raise the standing.
  for (const event of events) {
    if (event.pointsDelta === null) continue
    let contribution = event.pointsDelta
    if (event.gameType === 'quiz-normal' || event.gameType === 'quiz-rapid') {
      if (!event.contentItemId) continue
      const key = `${event.studentId}\0${event.contentItemId}`
      if (firstQuizItem.has(key)) continue
      firstQuizItem.add(key)
    } else if (event.gameType === 'connections') {
      contribution = event.boardAttemptId && solvedConnections.has(event.boardAttemptId)
        && (event.eventType === 'group_solved' || event.eventType === 'board_complete')
        ? contribution : 0
    } else if (event.gameType === 'match' && event.terminalReason === 'abandoned') {
      // A partial board can have correct placements, but Exit cannot avoid
      // the same -20 standing as a board whose server timer elapsed. The
      // board completion carries the one penalty; pair rows add nothing.
      contribution = event.eventType === 'board_complete' ? MATCH_ABANDON_LEADERBOARD_PENALTY : 0
    } else if (event.gameType === 'crossword' && event.eventType === 'board_complete') {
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
    result.set(event.studentId, (result.get(event.studentId) ?? 0) + contribution)
  }
  return result
}

export interface RankedStudent { studentId: string; firstName: string; points: number }
export interface RankedEntry extends RankedStudent { rank: number }

/** Competition rank: ties at fifth are visible; zero/negative totals are not. */
export function topFiveWithTies(students: readonly RankedStudent[]): RankedEntry[] {
  const sorted = students.filter((student) => student.points > 0)
    .sort((a, b) => b.points - a.points || a.firstName.localeCompare(b.firstName) || a.studentId.localeCompare(b.studentId))
  let previousPoints: number | null = null
  let rank = 0
  return sorted.map((student, index) => {
    if (student.points !== previousPoints) rank = index + 1
    previousPoints = student.points
    return { ...student, rank }
  }).filter((student) => student.rank <= 5)
}
