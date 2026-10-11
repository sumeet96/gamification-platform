import type { NeonQueryFunction } from '@neondatabase/serverless'
import { scoreBoard, type TerminalReason } from './connections.ts'
import type { PartitionBoardPoints } from './registry.ts'

/** Read the committed outcome, including its actual payout, rather than
 * reclassifying an old attempt from boards solved after it closed. */
export async function readConnectionsCompletion(sql: NeonQueryFunction<false, false>, attemptId: string, points: PartitionBoardPoints) {
  const rows = await sql`
    select e.groups_solved, e.mistakes_made, e.terminal_reason, e.points_delta,
      a.round_stop_event_id is not null as round_stopped,
      a.terminal_source='expiry' and a.deadline_at is not null as timed_out,
      exists (select 1 from events old where old.student_id=a.student_id and old.course_id=a.course_id
        and old.board_id=a.board_id and old.game_type='connections'
        and old.event_type='board_complete' and old.terminal_reason='solved'
        and (old.board_attempt_id is null or old.board_attempt_id <> a.id)
        and old.occurred_at <= a.opened_at) as previously_solved,
      (select coalesce(sum(g.points_delta), 0)::int from events g
       where g.board_attempt_id=a.id and g.event_type='group_solved') as accrual
    from board_attempts a join events e on e.id=a.completion_event_id
    where a.id=${attemptId} and a.game_type='connections' and a.state='closed'
      and e.board_attempt_id=a.id and e.event_type='board_complete' and e.game_type='connections'
  ` as Array<{ groups_solved: number; mistakes_made: number; terminal_reason: TerminalReason;
    points_delta: number; round_stopped: boolean; timed_out: boolean; previously_solved: boolean; accrual: number }>
  const row = rows[0]
  if (!row || !['solved', 'budget', 'abandoned'].includes(row.terminal_reason)
    || !Number.isInteger(row.groups_solved) || row.groups_solved < 0 || row.groups_solved > 4
    || !Number.isInteger(row.mistakes_made) || row.mistakes_made < 0
    || !Number.isInteger(row.points_delta) || !Number.isInteger(row.accrual)
    || typeof row.round_stopped !== 'boolean' || typeof row.timed_out !== 'boolean'
    || typeof row.previously_solved !== 'boolean') return null
  const scored = scoreBoard(row.groups_solved, row.mistakes_made, points, row.terminal_reason)
  const previouslySolved = row.previously_solved
  // Practice attempts record zero payout at birth; retain factual counts.
  if (previouslySolved) {
    scored.bonus = 0
    scored.mistakeCost = 0
    scored.floor = 0
  }
  scored.accrual = row.accrual
  scored.net = row.accrual + row.points_delta
  return { groupsSolved: row.groups_solved, mistakes: row.mistakes_made,
    terminalReason: row.terminal_reason, timedOut: row.timed_out,
    roundStopped: row.round_stopped, previouslySolved, ...scored }
}

