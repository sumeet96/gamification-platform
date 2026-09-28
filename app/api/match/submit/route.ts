import type { NeonQueryFunction } from '@neondatabase/serverless'
import { randomUUID } from 'node:crypto'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { readBoardToken } from '@/lib/auth/board-token'
import { acknowledgeBoardProgress, loadBoundBoardAttempt, readBoardAttemptProgressSnapshot, type BoardAttempt, type BoardAttemptBinding, type MatchAttemptProgressSnapshot } from '@/lib/games/board-attempt'
import { boardCompleteIsCorrect, scoreBoard, scoreTimedOutBoard, type MatchTerminalReason, type ScoredBoard } from '@/lib/games/match'

type Sql = NeonQueryFunction<false, false>
type MatchAction = 'progress' | 'submit' | 'abandon'

function sameStrings(left: readonly string[], right: readonly string[]) {
  const a = [...left].sort(); const b = [...right].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function readMatchProgress(value: unknown, attempt: BoardAttempt): MatchAttemptProgressSnapshot | null {
  const parsed = readBoardAttemptProgressSnapshot(value)
  if (!parsed || parsed.gameType !== 'match' || attempt.scoringSnapshot.gameType !== 'match') return null
  if (!sameStrings(Object.keys(parsed.placements), attempt.scoringSnapshot.pairs.map((pair) => pair.itemId))) return null
  const available = new Map<string, number>()
  for (const term of attempt.scoringSnapshot.termOrder) available.set(term, (available.get(term) ?? 0) + 1)
  for (const term of Object.values(parsed.placements)) {
    if (term === null) continue
    const remaining = available.get(term) ?? 0
    if (remaining < 1) return null
    available.set(term, remaining - 1)
  }
  return parsed
}

function readAction(value: unknown): MatchAction | null { return value === 'progress' || value === 'submit' || value === 'abandon' ? value : null }
function readVersion(value: unknown): number | null { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null }

async function latestMatchProgress(sql: Sql, attempt: BoardAttempt): Promise<MatchAttemptProgressSnapshot | null> {
  if (attempt.scoringSnapshot.gameType !== 'match') return null
  if (attempt.currentProgressVersion === 0) return { schemaVersion: 1, gameType: 'match', placements: Object.fromEntries(attempt.scoringSnapshot.pairs.map((pair) => [pair.itemId, null])) }
  const rows = await sql.query('select snapshot from board_attempt_progress where attempt_id=$1 and version=$2 limit 1', [attempt.id, attempt.currentProgressVersion]) as Array<{ snapshot: unknown }>
  return rows[0] ? readMatchProgress(rows[0].snapshot, attempt) : null
}

/** One CTE finalizer. Every write depends on `claimed`, whose open/version
 * predicate makes normal submit, abandon and expiry a single-winner race. */
export async function finalizeMatchAttempt(sql: Sql, binding: BoardAttemptBinding, attempt: BoardAttempt, terminalReason: MatchTerminalReason, terminalSource: 'client' | 'pagehide' | 'expiry', expectedProgressVersion: number, forceTimedOut = false): Promise<(ScoredBoard & { roundStopped: boolean }) | null> {
  if (forceTimedOut && (terminalReason !== 'submitted' || terminalSource !== 'expiry')) return null
  const progress = await latestMatchProgress(sql, attempt)
  if (!progress || attempt.scoringSnapshot.gameType !== 'match') return null
  const snapshot = attempt.scoringSnapshot
  const scored = forceTimedOut
    ? scoreTimedOutBoard(snapshot.pairs, progress.placements, snapshot.points)
    : scoreBoard(snapshot.pairs, progress.placements, snapshot.points, terminalReason)
  const pairRows = scored.pairs.map((pair) => ({ item_id: pair.itemId, submitted_text: pair.submitted, is_correct: pair.correct, points_delta: !forceTimedOut && terminalReason === 'submitted' && pair.correct ? snapshot.points.perPair : 0 }))
  const rows = await sql.query(`
    with event_ids as (
      select nextval(pg_get_serial_sequence('events', 'id')) as completion_id,
             nextval(pg_get_serial_sequence('events', 'id')) as stop_id
    ), claimed as (
      update board_attempts set state='closed', finalization_id=$14,
        terminal_reason=$12, terminal_source=$13,
        terminal_at=case when $6::boolean then coalesce(deadline_at, expires_at) else now() end,
        completion_event_id=(select completion_id from event_ids),
        round_stop_event_id=case when $10::boolean then (select stop_id from event_ids) else null end,
        last_activity_at=now()
      where id=$1 and student_id=$2 and course_id=$3::bigint and game_type='match' and current_token_nonce=$4
        and state='open' and current_progress_version=$5::int
        and (
          ($13='expiry' and (expires_at <= now() or deadline_at <= now()))
          or ($13 <> 'expiry' and expires_at > now() and (deadline_at is null or deadline_at > now()))
        )
      returning *
    ), completion as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,mode,lever,round,question_id,adapt_granularity,boards_completed,difficulty_level,time_limit,time_taken_ms,is_correct,points_delta,negative_applied,net_after,terminal_reason,board_attempt_id,occurred_at)
      select completion_event_id,session_id,student_id,course_id,'board_complete','match',mode,lever,client_round,current_token_nonce,'board',board_ordinal,difficulty_level,time_limit,floor(extract(epoch from (terminal_at-opened_at))*1000)::int,$7::boolean,$8::int,$9::boolean,null,case when $10::boolean then 'abandoned' else null end,id,terminal_at from claimed
      returning id,board_attempt_id
    ), pairs as (
      insert into events (session_id,student_id,course_id,event_type,game_type,mode,lever,round,content_item_id,submitted_text,adapt_granularity,boards_completed,difficulty_level,is_correct,points_delta,terminal_reason,board_attempt_id,occurred_at)
      select c.session_id,c.student_id,c.course_id,'question_answered','match',c.mode,c.lever,c.client_round,p.item_id,p.submitted_text,'board',c.board_ordinal,c.difficulty_level,p.is_correct,p.points_delta,case when $10::boolean then 'abandoned' else null end,c.id,c.terminal_at from claimed c join completion complete on complete.board_attempt_id=c.id cross join jsonb_to_recordset($11::jsonb) as p(item_id text,submitted_text text,is_correct boolean,points_delta int)
      returning id
    ), pair_count as (select count(*) as count from pairs), round_stop as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,mode,lever,round,terminal_reason,board_attempt_id,occurred_at)
      select c.round_stop_event_id,c.session_id,c.student_id,c.course_id,'round_stop','match',c.mode,c.lever,c.client_round,'abandoned',c.id,c.terminal_at from claimed c cross join pair_count where $10::boolean
      returning id,board_attempt_id
    )
    select c.id, c.round_stop_event_id is not null as round_stopped from claimed c join completion on completion.board_attempt_id=c.id left join round_stop on round_stop.board_attempt_id=c.id cross join pair_count
  `, [binding.attemptId,binding.studentId,binding.courseId,binding.nonce,expectedProgressVersion,terminalSource === 'expiry',!forceTimedOut && boardCompleteIsCorrect(terminalReason,scored.correctCount,scored.total),scored.bonus + scored.floor,scored.floor !== 0,terminalReason === 'abandoned',JSON.stringify(pairRows),terminalReason,terminalSource,randomUUID()]) as Array<{ id: string; round_stopped: boolean }>
  if (!rows[0]) return null
  let finalScored = scored
  if (terminalReason === 'submitted' && !forceTimedOut) {
    const priorRows = await sql.query(
      `select distinct content_item_id
         from events
        where student_id = $1
          and course_id = $2
          and game_type = 'match'
          and event_type = 'question_answered'
          and is_correct = true
          and board_attempt_id <> $3
          and content_item_id = any($4::text[])`,
      [binding.studentId, binding.courseId, attempt.id, snapshot.pairs.map((p) => p.itemId)],
    ) as Array<{ content_item_id: string }>
    const priorSet = new Set(priorRows.map((r) => r.content_item_id))

    if (priorSet.size > 0) {
      const priorItemIds = [...priorSet]
      await sql.query(
        `update events
            set points_delta = 0
          where board_attempt_id = $1
            and event_type = 'question_answered'
            and content_item_id = any($2::text[])`,
        [attempt.id, priorItemIds],
      )
      const newCorrectCount = scored.pairs.filter((p) => p.correct && !priorSet.has(p.itemId)).length
      if (newCorrectCount === 0 && scored.bonus > 0) {
        await sql.query(
          `update events
              set points_delta = 0
            where board_attempt_id = $1
              and event_type = 'board_complete'
              and points_delta > 0`,
          [attempt.id],
        )
      }
      const adjustedAccrual = newCorrectCount * snapshot.points.perPair
      const adjustedBonus = newCorrectCount > 0 ? scored.bonus : 0
      const adjustedNet = adjustedAccrual + adjustedBonus + scored.floor
      const adjustedPairs = scored.pairs.map((p) => ({
        ...p,
        previouslyMatched: priorSet.has(p.itemId),
      }))
      finalScored = {
        ...scored,
        accrual: adjustedAccrual,
        bonus: adjustedBonus,
        net: adjustedNet,
        pairs: adjustedPairs,
      }
    }
  }
  return { ...finalScored, roundStopped: rows[0].round_stopped }
}

/** A terminal request may have committed while its response was lost. Closed
 * attempts are therefore readable, but only through the attempt-owned event
 * set; a fresh request body never supplies the placements or score. */
async function replayMatchAttempt(sql: Sql, attempt: BoardAttempt): Promise<ScoredBoard | null> {
  if (attempt.scoringSnapshot.gameType !== 'match' || !attempt.terminalReason) return null
  const rows = await sql.query(
    `select content_item_id, submitted_text
       from events
      where board_attempt_id=$1 and event_type='question_answered' and game_type='match'`,
    [attempt.id],
  ) as Array<{ content_item_id: string | null; submitted_text: string | null }>
  if (rows.length !== attempt.scoringSnapshot.pairs.length) return null
  const placements = Object.fromEntries(attempt.scoringSnapshot.pairs.map((pair) => [pair.itemId, null])) as Record<string, string | null>
  for (const row of rows) {
    if (!row.content_item_id || !(row.content_item_id in placements)) return null
    placements[row.content_item_id] = row.submitted_text
  }
  const terminalReason: MatchTerminalReason = attempt.terminalReason === 'submitted' ? 'submitted' : 'abandoned'
  const scored = (attempt.terminalSource === 'expiry' && attempt.deadlineAt !== null)
    ? scoreTimedOutBoard(attempt.scoringSnapshot.pairs, placements, attempt.scoringSnapshot.points)
    : scoreBoard(attempt.scoringSnapshot.pairs, placements, attempt.scoringSnapshot.points, terminalReason)

  if (terminalReason === 'submitted' && !(attempt.terminalSource === 'expiry' && attempt.deadlineAt !== null)) {
    const priorRows = await sql.query(
      `select distinct content_item_id
         from events
        where student_id = $1
          and course_id = $2
          and game_type = 'match'
          and event_type = 'question_answered'
          and is_correct = true
          and board_attempt_id <> $3
          and content_item_id = any($4::text[])`,
      [attempt.studentId, attempt.courseId, attempt.id, attempt.scoringSnapshot.pairs.map((p) => p.itemId)],
    ) as Array<{ content_item_id: string }>
    const priorSet = new Set(priorRows.map((r) => r.content_item_id))
    if (priorSet.size > 0) {
      const newCorrectCount = scored.pairs.filter((p) => p.correct && !priorSet.has(p.itemId)).length
      const adjustedAccrual = newCorrectCount * attempt.scoringSnapshot.points.perPair
      const adjustedBonus = newCorrectCount > 0 ? scored.bonus : 0
      const adjustedNet = adjustedAccrual + adjustedBonus + scored.floor
      const adjustedPairs = scored.pairs.map((p) => ({
        ...p,
        previouslyMatched: priorSet.has(p.itemId),
      }))
      return {
        ...scored,
        accrual: adjustedAccrual,
        bonus: adjustedBonus,
        net: adjustedNet,
        pairs: adjustedPairs,
      }
    }
  }
  return scored
}

function terminalMatchResponse(scored: ScoredBoard, terminalReason: MatchTerminalReason) {
  // A student who abandoned (including server expiry) never earned a reveal.
  // Keep the score facts replayable, but do not return clue-to-term mappings.
  return terminalReason === 'submitted' ? scored : { ...scored, pairs: [] }
}

export async function POST(req: Request) {
  let body: Record<string, unknown>
  try { body = await req.json() } catch { return Response.json({ ok: false, error: 'bad json' }, { status: 400 }) }
  const action = readAction(body.action)
  if (!action) return Response.json({ ok: false, error: 'invalid action' }, { status: 400 })
  const token = typeof body.board_token === 'string' ? readBoardToken(body.board_token) : null
  if (!token || token.gameType !== 'match' || !token.attemptId) return Response.json({ ok: false, error: 'invalid board token' }, { status: 400 })
  const student = await getCurrentStudent()
  if (!student || token.studentId !== student.id) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) return course.reason === 'error' ? serviceUnavailable() : Response.json({ ok: false, error: 'cannot attribute board' }, { status: 401 })
  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })
  const binding: BoardAttemptBinding = { attemptId: token.attemptId, studentId: student.id, courseId: course.courseId, gameType: 'match', nonce: token.nonce, boardId: null, itemIds: token.itemIds }
  const attempt = await loadBoundBoardAttempt(sql, binding)
  if (!attempt) return Response.json({ ok: false, error: 'board attempt not found' }, { status: 409 })
  if (attempt.state !== 'open') {
    const replay = await replayMatchAttempt(sql, attempt)
    return replay
      ? Response.json({ ok: true, duplicate: true,
          ...(attempt.terminalSource === 'expiry' && attempt.deadlineAt !== null ? { timedOut: true } : {}),
          roundStopped: attempt.roundStopEventId !== null,
          ...terminalMatchResponse(replay, attempt.terminalReason === 'submitted' ? 'submitted' : 'abandoned') })
      : Response.json({ ok: false, error: 'board already finalized', duplicate: true }, { status: 409 })
  }
  const version = readVersion(body.progress_version)
  if (!version) return Response.json({ ok: false, error: 'invalid progress version' }, { status: 400 })
  if (action === 'progress') {
    const progress = readMatchProgress({ schemaVersion: 1, gameType: 'match', placements: body.placements }, attempt)
    if (!progress) return Response.json({ ok: false, error: 'invalid placements' }, { status: 400 })
    const acknowledged = await acknowledgeBoardProgress(sql, { ...binding, version, snapshot: progress })
    if (!acknowledged) return Response.json({ ok: false, error: 'stale or rejected placement update' }, { status: 409 })
    return Response.json({ ok: true, progressVersion: acknowledged.version })
  }
  const terminalReason: MatchTerminalReason = action === 'submit' ? 'submitted' : 'abandoned'
  let scored = await finalizeMatchAttempt(sql, binding, attempt, terminalReason, 'client', version - 1)
  let timedOut = false

  // The ordinary claim refuses a deadline-past board in the same SQL statement
  // that closes it. If that refusal was caused by the fixed server deadline,
  // a second expiry claim preserves acknowledged pair facts but awards only
  // the fixed floor penalty.
  if (!scored && attempt.deadlineAt !== null) {
    scored = await finalizeMatchAttempt(sql, binding, attempt, 'submitted', 'expiry', version - 1, true)
    timedOut = scored !== null
  }
  if (!scored) {
    // A concurrent finalizer may have committed after the open-attempt read.
    // Preserve the existing lost-response replay contract instead of turning
    // the winner's terminal facts into a spurious conflict.
    const refreshed = await loadBoundBoardAttempt(sql, binding)
    if (refreshed && refreshed.state !== 'open') {
      const replay = await replayMatchAttempt(sql, refreshed)
      if (replay) return Response.json({ ok: true, duplicate: true,
        ...(refreshed.terminalSource === 'expiry' && refreshed.deadlineAt !== null ? { timedOut: true } : {}),
        roundStopped: refreshed.roundStopEventId !== null,
        ...terminalMatchResponse(replay, refreshed.terminalReason === 'submitted' ? 'submitted' : 'abandoned') })
    }
    return Response.json({ ok: false, error: 'board changed before finalization', duplicate: true }, { status: 409 })
  }
  return Response.json({ ok: true, ...(timedOut ? { timedOut: true } : {}), ...terminalMatchResponse(scored, timedOut ? 'submitted' : terminalReason) })
}
