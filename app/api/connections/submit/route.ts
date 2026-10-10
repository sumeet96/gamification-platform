import { randomUUID } from 'node:crypto'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { readBoardToken } from '@/lib/auth/board-token'
import { parseSafeInt32 } from '@/lib/game/safe-int32'
import {
  evaluateGuess, guessHash, scoreBoard, isMistakeBudgetExhausted, deriveTerminalReason,
  type ConnectionsBoard, type TerminalReason,
} from '@/lib/games/connections'
import { isAttemptExpired, isAttemptTerminalExpired, loadBoundBoardAttempt, type ConnectionsAttemptScoringSnapshot } from '@/lib/games/board-attempt'

// POST /api/connections/submit -- scores Connections play (package A5).
// Mirrors app/api/match/submit/route.ts's security shape (board-token
// verification, the latest-nonce supersession check, and cookie-bound attempt
// identity) but ONE route handles TWO operations,
// distinguished by `body.kind`:
//
//   'guess'    -- one four-tile guess. Fired repeatedly during a board.
//   'complete' -- the board ends (solved / mistake budget spent / abandoned).
//                 Fired once.
//
// DECISION (asked for explicitly by the brief): one route with a
// discriminator, not two files -- the task's own file list only names this
// one submit route, and match's convention of "one POST scores the whole
// unit" doesn't map cleanly onto Connections, where a guess and a board
// completion are genuinely different grains logged at different times. A
// discriminator keeps the board-token verification, student attribution and
// board reconstruction below written ONCE for both operations instead of
// duplicated across two files.
//
// Never trusts a client-supplied score, mistake count, or group membership
// (CLAUDE.md, stated explicitly for this package): `groupsSolved` and
// `mistakes` for board_complete are computed by COUNTING this board serve's
// own already-committed events, never read from the request body. A guess's
// correctness is decided by evaluateGuess against the board reconstructed
// from content_items/connection_* tables, never anything the client asserts.
//
// Never reveals a group's label before it is actually solved, and never
// reveals another group's membership -- see the response shapes below.

function buildBoardFromSnapshot(snapshot: ConnectionsAttemptScoringSnapshot): ConnectionsBoard {
  return {
    boardId: snapshot.boardId,
    subject: '',
    groups: [...snapshot.groups]
      .sort((left, right) => left.ordinal - right.ordinal)
      .map((group) => ({ groupId: group.groupId, label: group.label, tiles: group.members })),
  }
}

/** groups_solved / mistakes so far for one board serve (nonce), counted from
 *  this serve's own already-committed events -- never trusted from the
 *  client. Shared between the 'guess' path (to compute `forced` and
 *  `mistakesAfter`) and the 'complete' path (the actual scoring input). */
async function boardProgress(
  sql: ReturnType<typeof getSql>,
  attemptId: string
): Promise<{ groupsSolved: number; mistakes: number }> {
  const rows = (await sql!`
    select
      count(*) filter (where event_type = 'group_solved') as groups_solved,
      count(*) filter (where event_type = 'guess_submitted' and is_correct = false) as mistakes
    from events
    where board_attempt_id = ${attemptId} and game_type = 'connections'
  `) as Array<{ groups_solved: string | number; mistakes: string | number }>
  return {
    groupsSolved: Number(rows[0]?.groups_solved ?? 0),
    mistakes: Number(rows[0]?.mistakes ?? 0),
  }
}

const TERMINAL_REASONS = ['solved', 'budget', 'abandoned'] as const

async function replayConnectionsCompletion(
  sql: NonNullable<ReturnType<typeof getSql>>,
  attemptId: string,
  points: ConnectionsAttemptScoringSnapshot['points'],
  studentId: string,
  courseId: string,
  boardId: string,
) {
  const rows = (await sql`
    select groups_solved, mistakes_made, terminal_reason
      from events
     where board_attempt_id = ${attemptId} and event_type = 'board_complete' and game_type = 'connections'
     limit 1
  `) as Array<{ groups_solved: number | null; mistakes_made: number | null; terminal_reason: string | null }>
  const stored = rows[0]
  if (!stored || !stored.terminal_reason || !(TERMINAL_REASONS as readonly string[]).includes(stored.terminal_reason)) return null
  const groupsSolved = stored.groups_solved ?? 0
  const mistakes = stored.mistakes_made ?? 0
  const scored = scoreBoard(groupsSolved, mistakes, points, stored.terminal_reason as TerminalReason)
  const priorSolves = (await sql`
    select 1 from events
    where student_id = ${studentId}
      and course_id = ${courseId}
      and board_id = ${boardId}
      and game_type = 'connections'
      and event_type = 'board_complete'
      and terminal_reason = 'solved'
      and (board_attempt_id is null or board_attempt_id <> ${attemptId})
    limit 1
  `) as Array<{ '?column?': number }>
  const previouslySolved = priorSolves.length > 0
  if (previouslySolved) {
    scored.net = 0
    scored.accrual = 0
    scored.bonus = 0
    scored.mistakeCost = 0
    scored.floor = 0
  }
  return { groupsSolved, mistakes, previouslySolved, ...scored }
}

// Claim, score and close one attempt in a single statement. The claim is the
// first referenced CTE: no terminal row can be written after another request
// has already closed this attempt.
export async function finalizeConnectionsAttempt(sql: NonNullable<ReturnType<typeof getSql>>, input: {
  attemptId: string; studentId: string; courseId: string; nonce: string
  progressVersion: number
  terminalSource?: 'client' | 'pagehide' | 'expiry'
  behavior?: { complete?: unknown; deselectCount?: unknown; shuffleCount?: unknown; timeTakenMs?: unknown }
}) {
  // Optional client observations never decide scoring or closure. Missing or
  // malformed observations stay unknown; do not lose the terminal event for them.
  const observedInt = (raw: unknown): number | null =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 2147483647 ? raw : null
  // A re-served attempt resets page-local counters. Old clients also lack the
  // explicit coverage signal. Keep those observations NULL, never partial totals.
  const behavior = input.terminalSource === 'expiry' || input.behavior?.complete !== true ? undefined : input.behavior
  return sql.query(`
    with event_ids as (
      select nextval(pg_get_serial_sequence('events', 'id')) as completion_id,
             nextval(pg_get_serial_sequence('events', 'id')) as stop_id
    ), claimed as (
      update board_attempts a set state='closed', finalization_id=$5,
        terminal_reason=case
          when (select count(*) from events e where e.board_attempt_id=a.id and e.event_type='group_solved')
            = jsonb_array_length(a.scoring_snapshot->'groups') then 'solved'
          when (select count(*) from events e where e.board_attempt_id=a.id and e.event_type='guess_submitted' and e.is_correct=false)
            >= ((a.scoring_snapshot->'points'->>'maxMistakes')::int) then 'budget'
          else 'abandoned'
        end,
        terminal_source=$6, terminal_at=case when $6='expiry' then coalesce(deadline_at, expires_at) else now() end,
        completion_event_id=(select completion_id from event_ids),
        round_stop_event_id=case when
          (select count(*) from events e where e.board_attempt_id=a.id and e.event_type='group_solved')
            < jsonb_array_length(a.scoring_snapshot->'groups')
          and (select count(*) from events e where e.board_attempt_id=a.id and e.event_type='guess_submitted' and e.is_correct=false)
            < ((a.scoring_snapshot->'points'->>'maxMistakes')::int)
          then (select stop_id from event_ids) else null end
      where id=$1 and student_id=$2 and course_id=$3 and game_type='connections'
        and current_token_nonce=$4 and state='open' and current_progress_version=$7
        and (
          ($6='expiry' and (expires_at <= now() or (deadline_at is not null and deadline_at <= now())))
          or ($6 <> 'expiry' and expires_at > now() and (deadline_at is null or deadline_at > now()))
        )
      returning *
    ), progress as (
      select c.*, (select count(*)::int from events e where e.board_attempt_id=c.id and e.event_type='group_solved') as groups,
        (select count(*)::int from events e where e.board_attempt_id=c.id and e.event_type='guess_submitted' and e.is_correct=false) as mistakes
      from claimed c
    ), facts as (
      select p.*,
        case when terminal_reason='solved' and mistakes=0 then (scoring_snapshot->'points'->>'perfectBonus')::int else 0 end
          + mistakes * ((scoring_snapshot->'points'->>'mistakePenalty')::int)
          + case when terminal_reason='budget' and groups <= ((scoring_snapshot->'points'->>'floorAtOrBelow')::int)
              then ((scoring_snapshot->'points'->>'floorPenalty')::int) else 0 end as terminal_delta,
        (select coalesce(sum(e.points_delta),0) from events e
          where e.student_id=p.student_id and e.course_id=p.course_id and e.session_id=p.session_id
            and e.round=p.client_round and e.game_type='connections') as prior_net,
        (select count(*) from events e where e.student_id=p.student_id and e.course_id=p.course_id
          and e.session_id=p.session_id and e.round=p.client_round and e.game_type='connections'
          and e.event_type='board_complete') + 1 as completed_count
      from progress p
    ), complete as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,round,question_id,board_id,board_attempt_id,groups_solved,mistakes_made,terminal_reason,points_delta,occurred_at,
        mode,lever,time_limit,adapt_granularity,boards_completed,deselect_count,shuffle_count,time_taken_ms,is_correct,negative_applied,net_after)
      select completion_event_id,session_id,student_id,course_id,'board_complete','connections',client_round,current_token_nonce,board_id,id,groups,mistakes,
        terminal_reason,terminal_delta,terminal_at,
        mode,lever,time_limit,'board',completed_count,$8::int,$9::int,$10::int,terminal_reason='solved',
        terminal_reason='budget' and groups <= ((scoring_snapshot->'points'->>'floorAtOrBelow')::int)
          and ((scoring_snapshot->'points'->>'floorPenalty')::int) <> 0,
        case when prior_net+terminal_delta between -2147483648 and 2147483647 then (prior_net+terminal_delta)::int else null end
      from facts returning id,board_attempt_id
    ), stopped as (
      insert into events (id,session_id,student_id,course_id,event_type,game_type,round,terminal_reason,board_attempt_id,occurred_at)
      select p.round_stop_event_id,p.session_id,p.student_id,p.course_id,'round_stop','connections',p.client_round,'abandoned',p.id,p.terminal_at from progress p
      where p.terminal_reason='abandoned' returning id,board_attempt_id
    )
    select c.id, c.round_stop_event_id is not null as round_stopped from claimed c join complete x on x.board_attempt_id=c.id left join stopped s on s.board_attempt_id=c.id
  `, [input.attemptId,input.studentId,input.courseId,input.nonce,randomUUID(),input.terminalSource ?? 'client',input.progressVersion,
    observedInt(behavior?.deselectCount),observedInt(behavior?.shuffleCount),observedInt(behavior?.timeTakenMs)])
}

export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const kind = body.kind
  if (kind !== 'guess' && kind !== 'complete') {
    return Response.json({ ok: false, error: 'invalid kind' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const boardToken = typeof body.board_token === 'string' ? body.board_token : null
  if (!boardToken) return Response.json({ ok: false, error: 'missing board token' }, { status: 400 })
  const tokenPayload = readBoardToken(boardToken)
  if (!tokenPayload) {
    return Response.json({ ok: false, error: 'invalid or expired board token' }, { status: 400 })
  }
  if (tokenPayload.studentId !== student.id) {
    console.error('connections/submit: board token student mismatch', {
      token_student_id: tokenPayload.studentId,
      cookie_student_id: student.id,
    })
    return Response.json({ ok: false, error: 'board token does not belong to this student' }, { status: 400 })
  }
  // Every connections-issued token carries a boardId (see board/route.ts) --
  // its absence means this token was never actually issued by that route.
  if (!tokenPayload.boardId) {
    return Response.json({ ok: false, error: 'board token missing board id' }, { status: 400 })
  }

  const sessionId = typeof body.session_id === 'string' ? body.session_id : null
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })

  // The attempt binding below is the authority for attempt-backed tokens.
  // Do not require a board_token_issued marker under this browser session:
  // restoring a tab deliberately rotates that client telemetry id while the
  // server-owned attempt remains valid and replayable.

  // The board token and its matching cookie already identify the actor. The
  // locked board_attempts row is the only source for persisted event identity,
  // course, session, and round; request fields are never a fallback for them.
  // We resolve the active course solely to locate that locked row.
  let courseId: string | null = null
  const courseResult = await resolveCurrentStudentCourseId()
  if (!courseResult.ok) {
    if (courseResult.reason === 'no-session') {
      console.error('connections/submit: could not resolve a course for this student, refusing to score an unattributable event', {
        student_id: student.id,
        reason: courseResult.reason,
        session_id: sessionId,
        board_id: tokenPayload.boardId,
      })
      return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
    }
    if (courseResult.reason === 'error' && tokenPayload.courseId) {
      console.warn('connections/submit: transient course-resolution failure, falling back to HMAC-verified serve-time courseId from token', {
        student_id: student.id,
        reason: courseResult.reason,
        session_id: sessionId,
        board_id: tokenPayload.boardId,
        course_id: tokenPayload.courseId,
      })
      courseId = tokenPayload.courseId
    } else {
      console.warn('connections/submit: could not resolve a course for this attempt', {
        student_id: student.id,
        reason: courseResult.reason,
        session_id: sessionId,
        board_id: tokenPayload.boardId,
      })
    }
  } else {
    courseId = courseResult.courseId
  }

  // The signed board token carries the opaque, server-minted attempt identity.
  // Client round/session values remain telemetry only; they never authorize a
  // mutation or terminal transition. A score-affecting Connections request
  // must retain attributable course scope, because that scope is part of the
  // immutable attempt binding.
  if (!courseId || !tokenPayload.attemptId || tokenPayload.gameType !== 'connections') {
    return Response.json({ ok: false, error: 'board attempt cannot be verified' }, { status: 409 })
  }
  const attempt = await loadBoundBoardAttempt(sql, {
    attemptId: tokenPayload.attemptId,
    studentId: student.id,
    courseId,
    gameType: 'connections',
    nonce: tokenPayload.nonce,
    boardId: tokenPayload.boardId,
    itemIds: tokenPayload.itemIds,
  })
  if (!attempt) {
    return Response.json({ ok: false, error: 'board attempt already finalised', duplicate: true }, { status: 409 })
  }
  if (attempt.scoringSnapshot.gameType !== 'connections') {
    return Response.json({ ok: false, error: 'invalid board attempt snapshot' }, { status: 409 })
  }
  const snapshot = attempt.scoringSnapshot
  const points = snapshot.points
  if (attempt.state !== 'open') {
    if (kind !== 'complete') return Response.json({ ok: false, error: 'board attempt already finalised', duplicate: true }, { status: 409 })
    const replay = await replayConnectionsCompletion(sql, attempt.id, points, student.id, courseId, tokenPayload.boardId)
    return replay
      ? Response.json({ ok: true, duplicate: true, roundStopped: attempt.roundStopEventId !== null, ...replay })
      : Response.json({ ok: false, error: 'board attempt already finalised', duplicate: true }, { status: 409 })
  }
  if (isAttemptExpired(attempt) || (kind === 'guess' && isAttemptTerminalExpired(attempt))) {
    return Response.json({ ok: false, error: 'board attempt expired', expired: true }, { status: 409 })
  }
  const board = buildBoardFromSnapshot(snapshot)

  if (kind === 'guess') {
    const progressVersion = parseSafeInt32(body.progress_version)
    if (!progressVersion.ok || progressVersion.value === null || progressVersion.value < 0) {
      return Response.json({ ok: false, error: 'invalid progress_version' }, { status: 400 })
    }
    const guessedRaw = body.guessed_item_ids
    if (!Array.isArray(guessedRaw) || !guessedRaw.every((x) => typeof x === 'string')) {
      return Response.json({ ok: false, error: 'invalid guess payload' }, { status: 400 })
    }
    const guessedItemIds = guessedRaw as string[]

    const { groupsSolved: groupsSolvedBefore, mistakes: priorMistakes } = await boardProgress(sql, attempt.id)

    // FIX 2 (A5 adversarial review): once the mistake budget is spent, no
    // FURTHER guess may be recorded or scored -- correct or not. Without
    // this, a client that keeps guessing past the budget could still solve
    // the remaining groups (accrual has no cap of its own), making busting
    // the budget strictly better than stopping. priorMistakes is counted
    // fresh from this serve's own already-committed events above, never
    // trusted from the client, so this cannot be bypassed by a client that
    // simply omits its own local mistake counter. The exact guess that
    // brings mistakes TO the budget is still recorded normally below (this
    // check only refuses the NEXT one) -- isMistakeBudgetExhausted is the
    // same predicate the client's own auto-complete effect mirrors locally.
    if (isMistakeBudgetExhausted(priorMistakes, points)) {
      return Response.json(
        { ok: false, error: 'mistake budget exhausted', duplicate: false, budgetExhausted: true, terminalReason: 'budget' },
        { status: 409 }
      )
    }

    const evaluation = evaluateGuess(board, guessedItemIds, groupsSolvedBefore)
    if (!evaluation.ok) {
      // Malformed: never scored, never charged a mistake, no event written.
      return Response.json({ ok: false, error: 'malformed guess', reason: evaluation.reason }, { status: 400 })
    }

    const hash = guessHash(guessedItemIds)
    const timeTakenMs = typeof body.time_taken_ms === 'number' ? body.time_taken_ms : null
    // FIX 3 (A5 adversarial review): guess_submitted carries NO points --
    // accrual has exactly one home now, group_solved below (see this route's
    // header and app/api/stats/route.ts). `pointsDelta` here is a display-
    // only value for the JSON response (the client shows it as feedback);
    // it is never written to the DB row's points_delta column, which is
    // always null for this event type.
    const priorSolves = (await sql`
      select 1 from events
      where student_id = ${student.id}
        and course_id = ${courseId}
        and board_id = ${tokenPayload.boardId}
        and game_type = 'connections'
        and event_type = 'board_complete'
        and terminal_reason = 'solved'
        and (board_attempt_id is null or board_attempt_id <> ${attempt.id})
      limit 1
    `) as Array<{ '?column?': number }>
    const previouslySolved = priorSolves.length > 0
    const pointsDelta = evaluation.correct && !previouslySolved ? points.perGroup : 0
    // one_away is a first-class boolean column (db/011, amended in place
    // before that migration was ever applied) -- it does NOT ride inside
    // submitted_text. submitted_text keeps its documented purpose (db/007:
    // "the free-text answer a student actually gave when selected_option
    // cannot represent it") and on this row holds ONLY the four guessed
    // tile ids, sorted, nothing else.
    const submittedText = JSON.stringify([...guessedItemIds].sort())

    const insertGuessEvent = () => sql.query(`
      with locked as (
        select a.* from board_attempts a
        where a.id=$1 and a.student_id=$2 and a.course_id=$3 and a.game_type='connections'
          and a.current_token_nonce=$4 and a.state='open' and a.expires_at > now()
          and (a.deadline_at is null or a.deadline_at > now())
          and a.current_progress_version=$14
        for update
      ), eligible as (
        select c.* from locked c
        where (select count(*) from events e where e.board_attempt_id=c.id
               and e.event_type='guess_submitted' and e.is_correct=false)
              < ((c.scoring_snapshot->'points'->>'maxMistakes')::int)
      ), guessed as (
        insert into events
          (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
           question_id, board_id, guess_hash, submitted_text, is_correct, points_delta,
           is_forced, one_away, negative_applied, adapt_granularity, time_taken_ms, board_attempt_id)
        select session_id,student_id,course_id,'guess_submitted','connections',null,'none',client_round,
               current_token_nonce,board_id,$5,$6,$7,null,$8,$9,$10,'board',$11::int,id
        from eligible
        on conflict (question_id, guess_hash) where event_type='guess_submitted' do nothing
        returning id,session_id,student_id,course_id,round,question_id,board_id,board_attempt_id
      ), solved as (
        insert into events
          (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
           question_id, board_id, group_ordinal, is_forced, points_delta, adapt_granularity, board_attempt_id)
        select e.session_id,e.student_id,e.course_id,'group_solved','connections',null,'none',e.round,
               e.question_id,e.board_id,$12::int,$8,$13::int,'board',e.board_attempt_id
        from guessed e where $7::boolean
        on conflict (question_id, group_ordinal) where event_type='group_solved' do nothing
        returning board_attempt_id
      ), advanced as (
        update board_attempts a
        set last_activity_at=now(), current_progress_version=a.current_progress_version+1
        from guessed g
        where a.id=g.board_attempt_id
        returning a.id
      )
      select g.id from guessed g join advanced a on a.id=g.board_attempt_id
    `, [attempt.id, student.id, courseId, tokenPayload.nonce, hash, submittedText,
      evaluation.correct, evaluation.forced, evaluation.oneAway, !evaluation.correct,
      timeTakenMs, evaluation.groupOrdinal ?? null, previouslySolved ? 0 : points.perGroup, progressVersion.value]) as unknown as Promise<Array<{ id: unknown }>>
    let inserted: Array<{ id: unknown }>
    try {
      inserted = await insertGuessEvent()
    } catch (err) {
      console.error('connections/submit: failed to record guess', err)
      return Response.json({ ok: false, error: 'failed to record guess' }, { status: 500 })
    }
    const commit = inserted.length > 0 ? 'inserted' : 'conflict'

    if (commit === 'conflict') {
      const currentAttempt = await loadBoundBoardAttempt(sql, {
        attemptId: tokenPayload.attemptId,
        studentId: student.id,
        courseId,
        gameType: 'connections',
        nonce: tokenPayload.nonce,
        boardId: tokenPayload.boardId,
        itemIds: tokenPayload.itemIds,
      })
      if (currentAttempt?.state === 'open' && currentAttempt.currentProgressVersion !== progressVersion.value) {
        return Response.json({ ok: false, error: 'board progress superseded', stale: true }, { status: 409 })
      }
      // ALREADY-GUESSED (including an already-solved group's exact tiles --
      // the only way to name a group's 4 tiles at all is this exact hash, so
      // "already solved" and "this literal guess was already submitted" are
      // the same event here). Read back what the winning attempt recorded
      // rather than re-scoring, per the brief. `forced` is read from the
      // stored row (the state at the ORIGINAL insert); every other field
      // (including `pointsDelta`, a display-only value never stored -- FIX 3
      // above) is recomputed from `evaluation`, a pure function of (board,
      // guessedItemIds) alone, so it is identical either way.
      let stored: Array<{ is_forced: boolean | null }> | null = null
      let storedForced = evaluation.forced
      try {
        stored = (await sql`
          select is_forced from events
          where board_attempt_id = ${attempt.id} and guess_hash = ${hash} and event_type = 'guess_submitted'
          limit 1
        `) as Array<{ is_forced: boolean | null }>
        if (stored.length > 0) {
          storedForced = stored[0].is_forced ?? evaluation.forced
        }
      } catch (err) {
        console.error('connections/submit: stored-guess lookup failed', err)
      }
      if (stored === null || stored.length === 0) {
        // A zero-row CTE can also mean its attempt claim was rejected. The
        // guess and group_solved rows now commit together, so never create a
        // recovery group event unless this attempt already has its guess.
        return Response.json({ ok: false, error: 'board progress superseded', stale: true }, { status: 409 })
      }
      const group = evaluation.correct ? board.groups[evaluation.groupOrdinal!] : null
      return Response.json(
        {
          ok: false,
          error: 'already guessed',
          duplicate: true,
          correct: evaluation.correct,
          groupId: group?.groupId ?? null,
          groupOrdinal: evaluation.groupOrdinal,
          groupLabel: group?.label ?? null,
          oneAway: evaluation.oneAway,
          forced: storedForced,
          pointsDelta,
        },
        { status: 409 }
      )
    }
    // A new correct guess and its group_solved accrual are one CTE above.
    // Revealing the label here therefore cannot be separated from scoring.
    const groupLabel = evaluation.correct ? board.groups[evaluation.groupOrdinal!].label : null

    return Response.json({
      ok: true,
      correct: evaluation.correct,
      groupId: evaluation.correct ? board.groups[evaluation.groupOrdinal!].groupId : null,
      groupOrdinal: evaluation.correct ? evaluation.groupOrdinal : null,
      groupLabel,
      oneAway: evaluation.oneAway,
      forced: evaluation.forced,
      mistakesAfter: priorMistakes + (evaluation.correct ? 0 : 1),
      pointsDelta,
      progressVersion: progressVersion.value + 1,
    })
  }

  // kind === 'complete' -----------------------------------------------------
  const terminalReasonClaimed = typeof body.terminal_reason === 'string' ? body.terminal_reason : null
  if (!terminalReasonClaimed || !(TERMINAL_REASONS as readonly string[]).includes(terminalReasonClaimed)) {
    return Response.json({ ok: false, error: 'invalid terminal_reason' }, { status: 400 })
  }

  // Never trust a client-supplied score or mistake count: both are counted
  // fresh from this serve's own already-committed events.
  let groupsSolved: number
  let mistakes: number
  try {
    ;({ groupsSolved, mistakes } = await boardProgress(sql, attempt.id))
  } catch (err) {
    console.error('connections/submit: board progress lookup failed', err)
    return Response.json({ ok: false, error: 'failed to compute board state' }, { status: 500 })
  }

  // The terminal reason is DERIVED from server-known state, never taken from
  // the request body -- see deriveTerminalReason's comment for why that
  // distinction is load-bearing rather than stylistic.
  const terminalReason: TerminalReason = deriveTerminalReason(groupsSolved, mistakes, points)

  // Kept only as a research signal: a mismatch means the client's view of the
  // board diverged from the server's, which is worth being able to count
  // later. It never feeds scoring.
  if (terminalReasonClaimed !== terminalReason) {
    console.warn(
      `connections/submit: terminal_reason claimed '${terminalReasonClaimed}' but derived '${terminalReason}' ` +
        `(groupsSolved=${groupsSolved}, mistakes=${mistakes})`
    )
  }

  const scored = scoreBoard(groupsSolved, mistakes, points, terminalReason)

  // Dedupe on the nonce via the SAME index match's board_complete rows use
  // (db/007's events_board_nonce_uidx, on question_id where event_type =
  // 'board_complete') -- no new index needed, per the brief. FIX 3 (A5
  // adversarial review): points_delta here is mistakeCost + bonus + floor --
  // NOT accrual, which already went out per-group on group_solved above (see
  // this route's header). Every component of the score now has exactly one
  // home: group_solved carries perGroup accrual, board_complete carries
  // mistakeCost + perfectBonus + floor, guess_submitted carries nothing.
  // Summing points_delta over (group_solved, board_complete) for this nonce
  // equals scoreBoard().net exactly -- asserted in
  // tests/connections.test.ts.
  let commit: { outcome: 'inserted' | 'conflict' | 'error'; roundStopped?: boolean }
  try {
    let finalized = await finalizeConnectionsAttempt(sql, {
      attemptId: attempt.id, studentId: student.id, courseId, nonce: tokenPayload.nonce,
      progressVersion: attempt.currentProgressVersion,
      terminalSource: 'client',
      behavior: { complete: body.observations_complete, deselectCount: body.deselect_count, shuffleCount: body.shuffle_count, timeTakenMs: body.time_taken_ms },
    })
    if (finalized.length === 0 && attempt.deadlineAt !== null) {
      finalized = await finalizeConnectionsAttempt(sql, {
        attemptId: attempt.id, studentId: student.id, courseId, nonce: tokenPayload.nonce,
        progressVersion: attempt.currentProgressVersion,
        terminalSource: 'expiry',
        behavior: { complete: body.observations_complete, deselectCount: body.deselect_count, shuffleCount: body.shuffle_count, timeTakenMs: body.time_taken_ms },
      })
    }
    commit = { outcome: finalized.length > 0 ? 'inserted' : 'conflict', roundStopped: finalized[0]?.round_stopped === true }
  } catch (err) {
    console.error('connections/submit: attempt finalization failed', err)
    commit = { outcome: 'error' }
  }

  if (commit.outcome === 'conflict') {
    // FIX 7 (A5 adversarial review): a lost response to the FIRST 'complete'
    // (network drop, tab suspend) used to leave a Retry stuck here forever --
    // this branch returned a bare 409 with nothing to reconcile, so
    // lastScored stayed null and Next Board stayed disabled; only Exit
    // escaped. Now mirrors the 'guess' path's duplicate handling: read back
    // what the winning attempt actually recorded and recompute its full
    // breakdown (scoreBoard is pure, so this reproduces the original
    // response exactly), so the client can proceed as if this request had
    // succeeded the first time.
    try {
      const stored = (await sql`
        select groups_solved, mistakes_made, terminal_reason
        from events
        where question_id = ${tokenPayload.nonce} and event_type = 'board_complete'
        limit 1
      `) as Array<{ groups_solved: number | null; mistakes_made: number | null; terminal_reason: string | null }>
      if (stored.length > 0 && stored[0].terminal_reason) {
        const storedGroupsSolved = stored[0].groups_solved ?? 0
        const storedMistakes = stored[0].mistakes_made ?? 0
        const storedScored = scoreBoard(
          storedGroupsSolved,
          storedMistakes,
          points,
          stored[0].terminal_reason as TerminalReason
        )
        const priorSolves = (await sql`
          select 1 from events
          where student_id = ${student.id}
            and course_id = ${courseId}
            and board_id = ${tokenPayload.boardId}
            and game_type = 'connections'
            and event_type = 'board_complete'
            and terminal_reason = 'solved'
            and (board_attempt_id is null or board_attempt_id <> ${attempt.id})
          limit 1
        `) as Array<{ '?column?': number }>
        const previouslySolved = priorSolves.length > 0
        if (previouslySolved) {
          storedScored.net = 0
          storedScored.accrual = 0
          storedScored.bonus = 0
          storedScored.mistakeCost = 0
          storedScored.floor = 0
        }
        return Response.json(
          { ok: false, error: 'already completed', duplicate: true, roundStopped: attempt.roundStopEventId !== null, groupsSolved: storedGroupsSolved, mistakes: storedMistakes, previouslySolved, ...storedScored },
          { status: 409 }
        )
      }
    } catch (err) {
      console.error('connections/submit: stored-completion lookup failed', err)
    }
    // Lookup failed or found nothing (should not happen given the conflict
    // this branch is inside) -- fall back to the bare rejection rather than
    // fabricate a result.
    return Response.json({ ok: false, error: 'already completed', duplicate: true }, { status: 409 })
  }
  if (commit.outcome === 'error') {
    return Response.json({ ok: false, error: 'failed to record board completion' }, { status: 500 })
  }

  const priorSolves = (await sql`
    select 1 from events
    where student_id = ${student.id}
      and course_id = ${courseId}
      and board_id = ${tokenPayload.boardId}
      and game_type = 'connections'
      and event_type = 'board_complete'
      and terminal_reason = 'solved'
      and (board_attempt_id is null or board_attempt_id <> ${attempt.id})
    limit 1
  `) as Array<{ '?column?': number }>
  const previouslySolved = priorSolves.length > 0

  if (previouslySolved) {
    try {
      await sql`
        update events
        set points_delta = 0
        where board_attempt_id = ${attempt.id} and game_type = 'connections'
      `
    } catch (err) {
      console.error('connections/submit: zeroing replay events failed', err)
    }
    scored.net = 0
    scored.accrual = 0
    scored.bonus = 0
    scored.mistakeCost = 0
    scored.floor = 0
  }

  return Response.json({ ok: true, roundStopped: commit.roundStopped === true, groupsSolved, mistakes, previouslySolved, ...scored })
}
