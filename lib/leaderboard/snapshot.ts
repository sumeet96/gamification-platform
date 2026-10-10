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
  enabled: true; id: string; arm: 'time-tight' | 'time-off'; section: string | null; standings: RankedEntry[]; capturedAt: string
}
interface StoredSnapshot {
  id: string; section: string | null; experimental_arm: string; standings: RankedEntry[]; captured_at: Date | string; capture_snapshot: string | null
}
interface ScoreRow extends LeaderboardScoreEvent { arm: 'time-tight' | 'time-off'; section?: string | null }
interface RosterRow { arm: 'time-tight' | 'time-off'; section?: string | null; studentId: string; firstName: string }

async function rows<Row>(client: SnapshotClient, text: string, values: unknown[] = []): Promise<Row[]> {
  return (await client.query(text, values)).rows as unknown as Row[]
}

function savedResult(saved: StoredSnapshot[], targetSection: string | null, arm: 'time-tight' | 'time-off'): SnapshotResult {
  if (saved.length < 2) {
    throw new Error('Leaderboard snapshot pair lacks shared capture provenance')
  }
  const firstSnapshot = saved[0].capture_snapshot
  const firstCapturedAt = saved[0].captured_at
  if (!firstSnapshot?.trim()) {
    throw new Error('Leaderboard snapshot pair lacks shared capture provenance')
  }
  for (const s of saved) {
    if (!s.capture_snapshot?.trim()
      || s.capture_snapshot !== firstSnapshot
      || s.captured_at !== firstCapturedAt) {
      throw new Error('Leaderboard snapshot pair lacks shared capture provenance')
    }
  }

  // Match target by section first if student has a section; fallback to arm
  let target = targetSection ? saved.find(row => row.section === targetSection) : undefined
  if (!target) {
    target = saved.find(row => row.experimental_arm === arm)
  }
  if (!target) {
    target = saved[0]
  }

  return { enabled: true, id: target.id, arm: (target.experimental_arm === 'time-off' ? 'time-off' : 'time-tight'),
    section: target.section ?? targetSection, standings: target.standings,
    capturedAt: new Date(target.captured_at).toISOString() }
}

/** One repeatable-read snapshot owns approval, enrollment, scores, roster and
 * section-partitioned immutable rows. created_at < boundary remains the accepted authored-time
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
      const [gate] = await rows<{ experimental_arm: string; section?: string | null; approved: boolean; roster_present: boolean; roster_incomplete: boolean }>(client, `
        select en.experimental_arm,
          cr.section,
          c.leaderboard_approved_at is not null and nullif(btrim(c.leaderboard_approval_reference), '') is not null as approved,
          exists(select 1 from course_roster where course_id = c.id) as roster_present,
          exists(select 1 from course_roster where course_id = c.id
            and (full_name is null or btrim(full_name) = '' or section is null or btrim(section) = '')) as roster_incomplete
        from course_enrollments en join courses c on c.id = en.course_id
        left join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id
        where en.student_id = $1 and en.course_id = $2
      `, [studentId, courseId])
      if (!gate || !gate.approved || !gate.roster_present || gate.roster_incomplete
        || (gate.experimental_arm !== 'time-tight' && gate.experimental_arm !== 'time-off')) {
        await client.query('commit')
        return { enabled: false }
      }
      const arm = gate.experimental_arm as 'time-tight' | 'time-off'
      const studentSection = gate.section ?? null
      const existing = await rows<StoredSnapshot>(client, `
        select id, section, experimental_arm, standings, captured_at::text, capture_snapshot
        from leaderboard_snapshots where course_id = $1 and boundary_at = $2 and scoring_version = $3
      `, [courseId, boundaryIso, LEADERBOARD_SCORING_VERSION])
      if (existing.length > 0) {
        const result = savedResult(existing, studentSection, arm)
        await client.query('commit')
        return result
      }
      const events = await rows<ScoreRow>(client, `
        select cr.section, en.experimental_arm as "arm",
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
        left join course_roster cr on cr.course_id = e.course_id and cr.claimed_by = e.student_id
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
        select cr.section, en.experimental_arm as "arm", en.student_id as "studentId", split_part(btrim(cr.full_name), ' ', 1) as "firstName"
        from course_enrollments en join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id
        where en.course_id = $1 and en.experimental_arm in ('time-tight', 'time-off')
          and cr.full_name is not null and btrim(cr.full_name) <> ''
      `, [courseId])

      const sectionSettings = await rows<{ section: string; timer_arm: string }>(client, `
        select section, timer_arm from course_section_settings where course_id = $1
      `, [courseId]).catch(() => [] as { section: string; timer_arm: string }[])
      const armBySection = new Map(sectionSettings.map(s => [s.section, s.timer_arm]))

      const distinctSections = Array.from(new Set(
        roster.map(r => r.section).filter((s): s is string => typeof s === 'string' && s.trim() !== '')
      )).sort()

      let saved: StoredSnapshot[]
      if (distinctSections.length > 0) {
        // Partitioned by section
        const inserts: Array<{ id: string; section: string; arm: string; standings: RankedEntry[] }> = []
        for (const sec of distinctSections) {
          const secArm = (armBySection.get(sec) ?? (sec === 'Section B' ? 'time-off' : 'time-tight')) as 'time-tight' | 'time-off'
          const secScores = scoreLeaderboardEvents(events.filter(row => row.section === sec))
          const secRoster = roster.filter(row => row.section === sec && secScores.has(row.studentId))
          const secStandings = topFiveWithTies(secRoster.map(s => ({
            studentId: s.studentId, firstName: s.firstName, points: secScores.get(s.studentId) ?? 0,
          })))
          inserts.push({
            id: `lbs_${randomUUID()}`,
            section: sec,
            arm: secArm,
            standings: secStandings,
          })
        }

        const values: unknown[] = []
        const placeholders: string[] = []
        let p = 1
        for (const item of inserts) {
          placeholders.push(`($${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++},$${p++}::jsonb,$${p++},$${p++},$${p++})`)
          values.push(
            item.id,
            courseId,
            item.section,
            item.arm,
            boundaryIso,
            boundaryIso,
            LEADERBOARD_SCORING_VERSION,
            JSON.stringify(item.standings),
            item.standings.length,
            capture.capturedAt,
            capture.captureSnapshot
          )
        }
        saved = await rows<StoredSnapshot>(client, `
          insert into leaderboard_snapshots
            (id,course_id,section,experimental_arm,boundary_at,cutoff_at,scoring_version,standings,entry_count,captured_at,capture_snapshot)
          values ${placeholders.join(', ')}
          returning id,section,experimental_arm,standings,captured_at::text,capture_snapshot
        `, values)
      } else {
        // Fallback for fixtures / unsectioned environments
        const standingsFor = (targetArm: 'time-tight' | 'time-off') => {
          const scores = scoreLeaderboardEvents(events.filter(row => row.arm === targetArm))
          return topFiveWithTies(roster.filter(row => row.arm === targetArm && scores.has(row.studentId)).map(student => ({
            studentId: student.studentId, firstName: student.firstName, points: scores.get(student.studentId) ?? 0,
          })))
        }
        const tight = standingsFor('time-tight'), off = standingsFor('time-off')
        saved = await rows<StoredSnapshot>(client, `
          insert into leaderboard_snapshots
            (id,course_id,section,experimental_arm,boundary_at,cutoff_at,scoring_version,standings,entry_count,captured_at,capture_snapshot)
          values ($1,$2,null,'time-tight',$3,$3,$4,$5::jsonb,$6,$7,$8),
                 ($9,$2,null,'time-off',$3,$3,$4,$10::jsonb,$11,$7,$8)
          returning id,section,experimental_arm,standings,captured_at::text,capture_snapshot
        `, [`lbs_${randomUUID()}`,courseId,boundaryIso,LEADERBOARD_SCORING_VERSION,JSON.stringify(tight),tight.length,
          capture.capturedAt,capture.captureSnapshot,`lbs_${randomUUID()}`,JSON.stringify(off),off.length])
      }

      const result = savedResult(saved, studentSection, arm)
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
