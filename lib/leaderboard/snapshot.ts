import { randomUUID } from 'node:crypto'
import { LEADERBOARD_SCORING_VERSION, scoreLeaderboardEvents, topFiveWithTies,
  type LeaderboardScoreEvent, type RankedEntry } from './score.ts'

// Interactive query seam: pg.Client in the route, the same PostgreSQL queries
// in live regression probes. Never use independent Neon HTTP calls here.
export interface SnapshotClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>
}

export interface SnapshotContext { courseId: string; studentId: string; boundaryAt: Date }
export type SnapshotResult = { enabled: false } | {
  enabled: true; id: string; arm: 'time-tight' | 'time-off'; standings: RankedEntry[]; capturedAt: string
}
interface StoredSnapshot {
  id: string; experimental_arm: string; standings: RankedEntry[]; captured_at: Date | string; capture_snapshot: string | null
}
interface ScoreRow extends LeaderboardScoreEvent { arm: 'time-tight' | 'time-off' }
interface RosterRow { arm: 'time-tight' | 'time-off'; studentId: string; firstName: string }

async function rows<Row>(client: SnapshotClient, text: string, values: unknown[] = []): Promise<Row[]> {
  return (await client.query(text, values)).rows as unknown as Row[]
}

function savedResult(saved: StoredSnapshot[], arm: 'time-tight' | 'time-off'): SnapshotResult {
  const tight = saved.find(row => row.experimental_arm === 'time-tight')
  const off = saved.find(row => row.experimental_arm === 'time-off')
  if (saved.length !== 2 || !tight || !off || !tight.capture_snapshot?.trim()
    || tight.capture_snapshot !== off.capture_snapshot
    || tight.captured_at !== off.captured_at) {
    // Historical/partial batches are immutable. Do not fill the other arm
    // using a newer capture or pretend old rows have MVCC provenance.
    throw new Error('Leaderboard snapshot pair lacks shared capture provenance')
  }
  const target = arm === 'time-tight' ? tight : off
  return { enabled: true, id: target.id, arm, standings: target.standings,
    capturedAt: new Date(target.captured_at).toISOString() }
}

/** One repeatable-read snapshot owns approval, enrollment, scores, roster and
 * both immutable rows. created_at < boundary remains the accepted authored-time
 * eligibility rule; PostgreSQL MVCC decides committed visibility at capture.
 * captured_at is the first capture SELECT's statement start, not commit time.
 * capture_snapshot records the actual visibility token for research provenance. */
export async function captureLeaderboardSnapshot(client: SnapshotClient, context: SnapshotContext): Promise<SnapshotResult> {
  const { courseId, studentId, boundaryAt } = context
  const boundaryIso = boundaryAt.toISOString()
  for (let attempt = 0; attempt < 3; attempt++) {
    await client.query('begin isolation level repeatable read')
    try {
      await client.query("set local lock_timeout = '5s'")
      await client.query("set local statement_timeout = '15s'")
      await client.query("set local idle_in_transaction_session_timeout = '15s'")
      // This is the FIRST data statement and therefore fixes the MVCC snapshot.
      // A waiting contender may have an older snapshot; its conflicting INSERT
      // must roll back and retry, never mix a fresh read into this transaction.
      const [capture] = await rows<{ capturedAt: string; captureSnapshot: string }>(client, `
        select statement_timestamp()::text as "capturedAt", pg_current_snapshot()::text as "captureSnapshot",
          pg_advisory_xact_lock(hashtextextended($1, 0))
      `, [`leaderboard:${courseId}:${boundaryIso}:${LEADERBOARD_SCORING_VERSION}`])
      if (!capture || new Date(capture.capturedAt).getTime() < boundaryAt.getTime()) {
        throw new Error('Leaderboard capture precedes its refresh boundary')
      }
      const [gate] = await rows<{ experimental_arm: string; approved: boolean; roster_present: boolean; roster_incomplete: boolean }>(client, `
        select en.experimental_arm,
          c.leaderboard_approved_at is not null and nullif(btrim(c.leaderboard_approval_reference), '') is not null as approved,
          exists(select 1 from course_roster where course_id = c.id) as roster_present,
          exists(select 1 from course_roster where course_id = c.id
            and (full_name is null or btrim(full_name) = '' or section is null or btrim(section) = '')) as roster_incomplete
        from course_enrollments en join courses c on c.id = en.course_id
        where en.student_id = $1 and en.course_id = $2
      `, [studentId, courseId])
      if (!gate || !gate.approved || !gate.roster_present || gate.roster_incomplete
        || (gate.experimental_arm !== 'time-tight' && gate.experimental_arm !== 'time-off')) {
        await client.query('commit')
        return { enabled: false }
      }
      const arm = gate.experimental_arm
      const existing = await rows<StoredSnapshot>(client, `
        select id, experimental_arm, standings, captured_at::text, capture_snapshot
        from leaderboard_snapshots where course_id = $1 and boundary_at = $2 and scoring_version = $3
      `, [courseId, boundaryIso, LEADERBOARD_SCORING_VERSION])
      if (existing.length > 0) {
        const result = savedResult(existing, arm)
        await client.query('commit')
        return result
      }
      const events = await rows<ScoreRow>(client, `
        select en.experimental_arm as "arm",
          e.id as "eventId", e.student_id as "studentId", e.content_item_id as "contentItemId",
          e.game_type as "gameType", e.event_type as "eventType",
          e.points_delta as "pointsDelta", e.board_attempt_id as "boardAttemptId",
          coalesce(e.board_id, a.board_id) as "boardId",
          e.terminal_reason as "terminalReason", e.entries_correct as "entriesCorrect",
          e.entries_wrong as "entriesWrong", e.entries_not_attempted as "entriesNotAttempted",
          e.time_limit as "timeLimit", e.server_time_taken_ms as "serverTimeTakenMs",
          (a.scoring_snapshot->'points'->>'maxTimeBonus')::int as "maxTimeBonus"
        from events e
        join course_enrollments en on en.student_id = e.student_id and en.course_id = e.course_id
        left join board_attempts a on a.id = e.board_attempt_id
        left join content_items ci on ci.id = e.content_item_id
        left join sources s on s.id = ci.source_id
        left join content_releases r on r.id = ci.content_release_id
        where e.course_id = $1 and en.experimental_arm in ('time-tight', 'time-off')
          and e.created_at < $2 and e.points_delta is not null
          and (e.game_type not in ('quiz-normal', 'quiz-rapid') or (
            e.event_type = 'question_answered' and ci.kind = 'mcq'
            and s.course_id = e.course_id and r.course_id = e.course_id
            and r.published_at is not null and ci.reviewed_at is not null
          ))
        order by e.id asc
      `, [courseId, boundaryIso])
      const roster = await rows<RosterRow>(client, `
        select en.experimental_arm as "arm", en.student_id as "studentId", split_part(btrim(cr.full_name), ' ', 1) as "firstName"
        from course_enrollments en join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id
        where en.course_id = $1 and en.experimental_arm in ('time-tight', 'time-off')
          and cr.full_name is not null and btrim(cr.full_name) <> ''
      `, [courseId])
      const standingsFor = (arm: 'time-tight' | 'time-off') => {
        const scores = scoreLeaderboardEvents(events.filter(row => row.arm === arm))
        return topFiveWithTies(roster.filter(row => row.arm === arm && scores.has(row.studentId)).map(student => ({
          studentId: student.studentId, firstName: student.firstName, points: scores.get(student.studentId) ?? 0,
        })))
      }
      const tight = standingsFor('time-tight'), off = standingsFor('time-off')
      const saved = await rows<StoredSnapshot>(client, `
        insert into leaderboard_snapshots
          (id,course_id,experimental_arm,boundary_at,cutoff_at,scoring_version,standings,entry_count,captured_at,capture_snapshot)
        values ($1,$2,'time-tight',$3,$3,$4,$5::jsonb,$6,$7,$8),
               ($9,$2,'time-off',$3,$3,$4,$10::jsonb,$11,$7,$8)
        returning id,experimental_arm,standings,captured_at::text,capture_snapshot
      `, [`lbs_${randomUUID()}`,courseId,boundaryIso,LEADERBOARD_SCORING_VERSION,JSON.stringify(tight),tight.length,
        capture.capturedAt,capture.captureSnapshot,`lbs_${randomUUID()}`,JSON.stringify(off),off.length])
      const result = savedResult(saved, arm)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback')
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
      const constraint = typeof error === 'object' && error !== null && 'constraint' in error ? error.constraint : null
      if ((code === '40001' || code === '55P03' || (code === '23505' && constraint === 'leaderboard_snapshots_natural_key'))
        && attempt < 2) continue
      throw error
    }
  }
  throw new Error('Leaderboard capture retry limit reached')
}
