import { randomInt } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import type { NeonQueryFunction } from '@neondatabase/serverless'
import { readConnectionsCompletion } from '@/lib/games/connections-completion'
import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArmResult, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { issueBoardToken } from '@/lib/auth/board-token'
import { shuffleBoardTiles, CONNECTIONS_TIME_LIMIT, type ConnectionsTile } from '@/lib/games/connections'
import { selectConnectionsBoard, type EligibleConnectionsBoard } from '@/lib/games/connections-board-select'
import { getGame, type PartitionBoardPoints } from '@/lib/games/registry'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { createBoardAttempt, isAttemptTerminalExpired, isBoardOrdinal, loadCurrentBoardAttempt, readBoardAttemptScoringSnapshot } from '@/lib/games/board-attempt'
import { expireBoardAttempt } from '@/lib/games/expire-board-attempt'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'
import { resolveArmLever } from '@/lib/game/experimental-arm'

interface ConnectionsServeClock {
  remainingTimeSeconds: number | null
  deadlineAtEpochMs: number | null
  measuredAtEpochMs: number | null
  processingTimeMs: number | null
}

async function readConnectionsServeClock(
  sql: NeonQueryFunction<false, false>,
  attemptId: string,
  lever: unknown,
  requestStartedAt: number,
): Promise<ConnectionsServeClock> {
  const rows = await sql`
    with measurement as materialized (
      select clock_timestamp() as measured_at
    )
    select
      case when a.deadline_at is null then null
        else floor(extract(epoch from a.deadline_at) * 1000)::double precision
      end as deadline_at_epoch_ms,
      floor(extract(epoch from m.measured_at) * 1000)::double precision as measured_at_epoch_ms
    from board_attempts a
    cross join measurement m
    where a.id = ${attemptId}
  ` as Array<{ deadline_at_epoch_ms: number | null; measured_at_epoch_ms: number }>
  if (rows.length !== 1) throw new Error('Connections attempt clock was not found')

  const deadlineAtEpochMs = rows[0].deadline_at_epoch_ms
  const measuredAtEpochMs = rows[0].measured_at_epoch_ms
  // Include the clock query so latency before its measurement is not charged
  // twice. Its return transit is unmeasurable here; DB still gates scoring.
  const processingTimeMs = Math.max(0, performance.now() - requestStartedAt)
  if (lever === 'none') {
    if (deadlineAtEpochMs !== null) throw new Error('Untimed Connections attempt has a deadline')
    return { remainingTimeSeconds: null, deadlineAtEpochMs: null, measuredAtEpochMs: null, processingTimeMs: null }
  }
  if (lever !== 'time'
    || typeof deadlineAtEpochMs !== 'number'
    || !Number.isSafeInteger(deadlineAtEpochMs)
    || typeof measuredAtEpochMs !== 'number'
    || !Number.isSafeInteger(measuredAtEpochMs)) {
    throw new Error('Timed Connections attempt has an invalid clock')
  }

  return {
    remainingTimeSeconds: Math.max(0, Math.ceil((deadlineAtEpochMs - measuredAtEpochMs) / 1000)),
    deadlineAtEpochMs,
    measuredAtEpochMs,
    processingTimeMs,
  }
}

// GET /api/connections/board -- serves one Connections board (package A5).
// Mirrors app/api/match/board/route.ts's structure closely: least-recently-
// served selection, a signed per-serve board token, a
// BOARD_TOKEN_ISSUED_EVENT_TYPE marker for the same supersession check
// match's submit route uses. See docs/NEXT_SESSION_BUILD_BRIEF.md §3/§5/§7
// and lib/games/connections.ts's header for what is deliberately NOT reused:
// no resolveLever(), no BOARD_TIME_BASE, no difficulty tiebreak -- this game
// is lever: 'none' (confirmed by the user 6 Aug 2026).
//
// THE PARTITION MUST NEVER REACH THE CLIENT: boards are pre-authored
// (connection_groups / connection_boards, db/011), so unlike match there is
// no "compose a board from items" step here -- but the same rule applies with
// the same force. The response carries 16 shuffled tiles (contentItemId +
// display text) and the board token, and NOTHING that reveals which 4 belong
// together: no groupId, no label, no membership map. Scoring and group-label
// reveal happen server-side in app/api/connections/submit/route.ts, off the
// same connection_groups rows this route reads, never off anything echoed
// back by the client. This is acceptance criterion §9.4 -- verified by
// inspecting the actual JSON below, not by reading this comment.
//
// Board selection is least-recently-served ONLY (lib/games/connections-board-
// select.ts) -- recency reorders, never excludes, same reasoning as match's
// header on the 8-board lockout it used to have. No difficulty tiebreak: no
// connection_boards row has one yet, and this build doesn't honour one even
// if it did (§6 of the brief).

export async function GET(req: Request) {
  const requestStartedAt = performance.now()
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const sessionId = searchParams.get('session_id')
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })
  const roundParam = searchParams.get('round')
  const ordinalParam = searchParams.get('board_ordinal')
  if (!isBoardOrdinal(roundParam) || !isBoardOrdinal(ordinalParam)) {
    return Response.json({ ok: false, error: 'missing or invalid board identity' }, { status: 400 })
  }
  const round = Number(roundParam)
  const boardOrdinal = Number(ordinalParam)

  const sql = getSql()
  if (!sql) {
    console.warn('connections/board: database not configured, cannot serve a board')
    return serviceUnavailable()
  }

  // Course scoping (20 Aug 2026, re-pointed to course_id): resolved
  // server-side from the student's own enrollment, never a client-supplied
  // hint -- an unscoped serve is a research-data-corrupting bug the moment a
  // second course exists, and this fails closed (409) rather than falling
  // back to the whole pool for a student whose course can't be resolved.
  // Filters directly on connection_boards.course_id (db/030) -- pooled
  // boards have no source_id at all (db/011), so there is no sources join
  // available the way the content routes have.
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    console.warn('connections/board: could not resolve a course for this student, refusing to serve any board', {
      student_id: student.id,
    })
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }
  const courseId = course.courseId

  // Replay a live attempt before reading approval-gated authoring tables.
  // A board already served remains scoreable even if an instructor retires a
  // member while the student is working.
  let openAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'connections' })
  if (openAttempt && isAttemptTerminalExpired(openAttempt)) {
    try {
      await expireBoardAttempt(sql, openAttempt)
    } catch (error) {
      console.error('connections/board: request-time expiry failed', { attemptId: openAttempt.id, error })
      return serviceUnavailable()
    }
    openAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'connections' })
    if (openAttempt && isAttemptTerminalExpired(openAttempt)) return serviceUnavailable()
  }
  if (openAttempt && !isAttemptTerminalExpired(openAttempt) && openAttempt.scoringSnapshot.gameType === 'connections') {
    const snapshot = openAttempt.scoringSnapshot
    const tilesById = new Map(snapshot.groups.flatMap((group) => group.members.map((member) => [member.contentItemId, member] as const)))
    const tiles = snapshot.tileOrder.map((id) => tilesById.get(id)).filter((tile): tile is { contentItemId: string; text: string } => tile !== undefined)
    if (tiles.length !== 16) return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
    let progressRows: Array<{ event_type: 'guess_submitted' | 'group_solved'; group_ordinal: number | null; is_correct: boolean | null }>
    try {
      progressRows = await sql`
        select event_type, group_ordinal, is_correct
        from events
        where board_attempt_id = ${openAttempt.id}
          and game_type = 'connections'
          and event_type in ('guess_submitted', 'group_solved')
      ` as typeof progressRows
    } catch (error) {
      console.error('connections/board: failed to load replay progress', { attemptId: openAttempt.id, error })
      return serviceUnavailable()
    }
    const solvedOrdinals = new Set(progressRows
      .filter((row) => row.event_type === 'group_solved' && row.group_ordinal !== null)
      .map((row) => row.group_ordinal as number))
    const solvedGroups = snapshot.groups
      .filter((group) => solvedOrdinals.has(group.ordinal))
      .map((group) => ({ groupId: group.groupId, groupOrdinal: group.ordinal, label: group.label,
        tileIds: group.members.map((member) => member.contentItemId) }))
    const mistakes = progressRows.filter((row) => row.event_type === 'guess_submitted' && row.is_correct === false).length
    const boardToken = issueBoardToken(openAttempt.servedItemIds, student.id, false, snapshot.boardId, 'connections', Math.floor(openAttempt.openedAt.getTime() / 1000), courseId, openAttempt.id, openAttempt.currentTokenNonce)
    const priorSolves = (await sql`
      select 1 from events
      where student_id = ${student.id}
        and course_id = ${courseId}
        and board_id = ${snapshot.boardId}
        and game_type = 'connections'
        and event_type = 'board_complete'
        and terminal_reason = 'solved'
        and (board_attempt_id is null or board_attempt_id <> ${openAttempt.id})
      limit 1
    `) as Array<{ '?column?': number }>
    const isPracticeMode = priorSolves.length > 0
    let serveClock: ConnectionsServeClock
    try {
      serveClock = await readConnectionsServeClock(sql, openAttempt.id, openAttempt.lever, requestStartedAt)
    } catch (error) {
      console.error('connections/board: failed to measure replay deadline', { attemptId: openAttempt.id, error })
      return serviceUnavailable()
    }
    return Response.json({ ok: true, tiles, boardToken, difficultyHonored: false, boardId: snapshot.boardId,
      progressVersion: openAttempt.currentProgressVersion, solvedGroups, mistakes, observationsComplete: false,
      remainingTimeSeconds: serveClock.remainingTimeSeconds, lever: openAttempt.lever,
      deadlineAtEpochMs: serveClock.deadlineAtEpochMs, measuredAtEpochMs: serveClock.measuredAtEpochMs,
      processingTimeMs: serveClock.processingTimeMs,
      attemptSessionId: openAttempt.sessionId, clientRound: openAttempt.clientRound,
      boardOrdinal: openAttempt.boardOrdinal, createdByRequest: false, isPracticeMode })
  }

  // An exact closed identity is a replay, including closure during selection.
  async function closedIdentityResponse(): Promise<Response | null> {
    const rows = await sql!`
      select id, session_id, client_round, board_ordinal, scoring_snapshot
      from board_attempts
      where student_id=${student!.id} and course_id=${courseId}
        and session_id=${sessionId} and game_type='connections'
        and client_round=${round} and board_ordinal=${boardOrdinal} and state='closed'
      limit 1
    ` as Array<{ id: string; session_id: string; client_round: number; board_ordinal: number; scoring_snapshot: unknown }>
    const closed = rows[0]
    if (!closed) return null
    const snapshot = readBoardAttemptScoringSnapshot(closed.scoring_snapshot)
    if (!snapshot || snapshot.gameType !== 'connections') return serviceUnavailable()
    const result = await readConnectionsCompletion(sql!, closed.id, snapshot.points)
    if (!result) return serviceUnavailable()
    return Response.json({
      ok: true, closed: true, attemptSessionId: closed.session_id,
      clientRound: closed.client_round, boardOrdinal: closed.board_ordinal,
      ...result,
    })
  }
  const closedResponse = await closedIdentityResponse()
  if (closedResponse) return closedResponse

  const availability = await getCourseGameAvailability(sql, courseId)
  if (!availability) return serviceUnavailable()
  if (!availability.games.connections.available) return gameUnavailable()

  let allBoards: EligibleConnectionsBoard[]
  try {
    // Eligibility is BOARD-level. A candidate must already have the complete
    // geometry and every field required by the payload, so random selection
    // cannot choose a malformed approved board and turn it into a 500.
    // See DECISIONS.md "Serving is gated on approval, 17 Aug 2026".
    allBoards = (await sql`
      select id, subject, difficulty
      from connection_boards b
      where retired_at is null
        and course_id = ${courseId}
        and b.content_release_id = (select active_content_release_id from courses where id = ${courseId})
        and (select count(*) from connection_board_groups cbg where cbg.board_id = b.id) = 4
        and (select count(distinct cbg.group_id) from connection_board_groups cbg where cbg.board_id = b.id) = 4
        and (select count(distinct cbg.ordinal) from connection_board_groups cbg where cbg.board_id = b.id) = 4
        and not exists (
          select 1 from connection_board_groups cbg
          where cbg.board_id = b.id and cbg.ordinal not between 0 and 3
        )
        and not exists (
          select 1
          from connection_board_groups cbg
          left join connection_group_members gm on gm.group_id = cbg.group_id
          where cbg.board_id = b.id
          group by cbg.group_id
          having count(gm.content_item_id) <> 4
        )
        and (
          select count(distinct gm.content_item_id)
          from connection_board_groups cbg
          join connection_group_members gm on gm.group_id = cbg.group_id
          join connection_groups cg on cg.id = cbg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where cbg.board_id = b.id
            and cg.content_release_id = b.content_release_id
            and cg.retired_at is null
            and btrim(cg.label) <> ''
            and ci.content_release_id = b.content_release_id
            and ci.kind = 'term_definition'
            and ci.reviewed_at is not null
            and ci.retired_at is null
            and ci.term is not null and btrim(ci.term) <> ''
        ) = 16
        and not exists (
          select 1 from connection_board_groups cbg
          join connection_groups cg on cg.id = cbg.group_id
          join connection_group_members gm on gm.group_id = cbg.group_id
          join content_items ci on ci.id = gm.content_item_id
          where cbg.board_id = b.id
            and (cg.content_release_id is distinct from b.content_release_id
              or cg.retired_at is not null
              or cg.label is null or btrim(cg.label) = ''
              or ci.content_release_id is distinct from b.content_release_id
              or ci.kind <> 'term_definition'
              or ci.retired_at is not null
              or ci.reviewed_at is null
              or ci.term is null or btrim(ci.term) = '')
        )
    `) as EligibleConnectionsBoard[]
  } catch (err) {
    console.error('connections/board: connection_boards query failed', err)
    return serviceUnavailable()
  }
  if (allBoards.length === 0) {
    console.warn('connections/board: no live boards exist')
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }

  // Least-recently-served ranking, keyed on the AUTHENTICATED student's whole
  // history with connections (any session, any round) -- fails open on the
  // lookup itself, same trade-off match/board.ts makes: losing "prefer
  // least-recently-served" for one board is a data-quality regression, not
  // the security property the token below depends on.
  let lastServed = new Map<string, number>()
  try {
    const served = (await sql`
      select board_id, max(created_at) as last_served
      from events
      where event_type = 'board_served'
        and game_type = 'connections'
        and student_id = ${student.id}
        and board_id is not null
      group by board_id
    `) as Array<{ board_id: string; last_served: string | Date }>
    lastServed = new Map(served.map((r) => [r.board_id, new Date(r.last_served).getTime()]))
  } catch (err) {
    console.error('connections/board: last-served lookup failed', err)
  }

  // targetDifficulty is always null -- §6 of the brief, no difficulty
  // tiebreak in this build. See connections-board-select.ts's doc comment for
  // why this is passed explicitly rather than baked in silently.
  const selection = selectConnectionsBoard(allBoards, lastServed, null)
  if (!selection) {
    console.warn('connections/board: selectConnectionsBoard returned null despite a non-empty pool')
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }

  // Full board contents, WITH group id/label -- this row shape must never be
  // sent to the client as-is. 16 rows expected (4 groups x 4 members); see
  // db/011's cardinality note for why the DB itself cannot enforce that count
  // and the authoring-time verification query it documents instead.
  let rows: Array<{
    group_ordinal: number
    group_id: string
    group_label: string
    content_item_id: string
    tile_text: string
  }>
  try {
    rows = (await sql`
      select
        cbg.ordinal as group_ordinal,
        cg.id as group_id,
        cg.label as group_label,
        ci.id as content_item_id,
        ci.term as tile_text
      from connection_board_groups cbg
      join connection_boards b on b.id = cbg.board_id
      join connection_groups cg on cg.id = cbg.group_id
      join connection_group_members gm on gm.group_id = cg.id
      join content_items ci on ci.id = gm.content_item_id
      where cbg.board_id = ${selection.boardId}
        and b.course_id = ${courseId}
        and ci.content_release_id = b.content_release_id
        and ci.retired_at is null
        and ci.reviewed_at is not null
      order by cbg.ordinal, gm.ordinal
    `) as typeof rows
  } catch (err) {
    console.error('connections/board: board contents query failed', err)
    return serviceUnavailable()
  }
  if (rows.length !== 16) {
    // A live board should always have exactly 16 rows (authoring-time
    // invariant, db/011's header) -- a mismatch here means a member was
    // retired without the board being retired alongside it ('member-retired'
    // reason, db/011). Fail closed rather than serve a short board.
    console.error('connections/board: board does not have exactly 16 live tiles', {
      board_id: selection.boardId,
      found: rows.length,
    })
    return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
  }

  const allItemIds = rows.map((r) => r.content_item_id).sort()

  // difficultyHonored is always false in this build -- no connection_boards
  // row has a difficulty value (§6). Threaded through explicitly (not
  // omitted) for the exact reason CLAUDE.md flags for A3's badge bug: an
  // absent field and a genuinely-false field must read the same to the
  // client, but the route must still SEND it, not silently rely on the
  // client's own default.
  const difficultyHonored = false
  // FIX 1 (A5 adversarial review): the seed MUST NOT be derivable from
  // anything the client can see. It used to be sha256(nonce) -- and the
  // nonce rides the boardToken in plaintext base64url JSON (signed, not
  // encrypted, see lib/auth/board-token.ts's header), so a client could
  // decode its own nonce, replay sha256 + mulberry32 itself, and read the
  // partition straight off which pre-shuffle slot (and therefore which
  // group) each served tile came from. Verified: exact recovery, every
  // trial, zero mistakes, +100 a board -- see
  // tests/connections-shuffle-security.test.ts, which genuinely attempts
  // that reconstruction rather than just checking the response for an
  // absent groupId key.
  //
  // Now a CSPRNG value with no relationship to the nonce, the board id, or
  // any other token field -- the client never needs the seed at all, only
  // the already-shuffled tiles. Still logged verbatim to shuffle_seed on
  // board_served below: that column's job is analysis-time reproducibility
  // (the served order is reconstructable from the log), not client-side
  // derivation, and logging the actual value used satisfies that without
  // exposing anything -- shuffle_seed is a server-only event column, never
  // returned in this route's JSON response.
  const seed = randomInt(0, 0x100000000) // uniform over the full uint32 range
  const tiles: ConnectionsTile[] = shuffleBoardTiles(
    rows.map((r) => ({ contentItemId: r.content_item_id, text: r.tile_text })),
    seed
  )

  const groups = [...new Map(rows.map((row) => [row.group_id, {
    groupId: row.group_id,
    label: row.group_label,
    ordinal: row.group_ordinal,
    members: rows.filter((member) => member.group_id === row.group_id)
      .map((member) => ({ contentItemId: member.content_item_id, text: member.tile_text })),
  }])).values()]
  const armResult = await getCurrentStudentArmResult()
  if (!armResult.ok) return serviceUnavailable()
  const effectiveLever = resolveArmLever(armResult.arm)
  const timeLimit = effectiveLever === 'time' ? CONNECTIONS_TIME_LIMIT : null

  const attempt = await createBoardAttempt(sql, {
    studentId: student.id, courseId, sessionId, gameType: 'connections', round, boardOrdinal,
    boardId: selection.boardId, itemIds: allItemIds, shuffleSeed: seed, mode: null,
    lever: effectiveLever, timeLimit, deadlineInSeconds: timeLimit,
    scoringSnapshot: {
      schemaVersion: 1, gameType: 'connections', boardId: selection.boardId, groups,
      tileOrder: tiles.map((tile) => tile.contentItemId), points: getGame('connections').points as PartitionBoardPoints,
    },
  })
  if (!attempt || attempt.scoringSnapshot.gameType !== 'connections') {
    const racedClosed = await closedIdentityResponse()
    if (racedClosed) return racedClosed
    return Response.json({ ok: false, error: 'failed to create board attempt' }, { status: 409 })
  }
  const snapshot = attempt.scoringSnapshot
  const tilesById = new Map(snapshot.groups.flatMap((group) => group.members.map((member) => [member.contentItemId, member] as const)))
  const servedTiles = snapshot.tileOrder.map((id) => tilesById.get(id)).filter((tile): tile is { contentItemId: string; text: string } => tile !== undefined)
  if (servedTiles.length !== 16) return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
  const boardToken = issueBoardToken(attempt.servedItemIds, student.id, difficultyHonored, snapshot.boardId, 'connections', Math.floor(attempt.openedAt.getTime() / 1000), courseId, attempt.id, attempt.currentTokenNonce)

  // Two server-only marker/log rows, same split match uses (board_token_issued
  // for the security supersession check; board_served is Connections' own
  // addition, §7 of the brief, carrying board_id + the shuffle seed). Both
  // keyed on the nonce via question_id so they cross-reference the guess/
  // board_complete rows this serve will eventually produce. shuffle_seed is
  // a first-class bigint column (db/011, amended in place before this
  // migration was ever applied) -- it does NOT ride in submitted_text; see
  // db/011's header for why that first draft was rejected.
  const priorSolves = (await sql`
    select 1 from events
    where student_id = ${student.id}
      and course_id = ${courseId}
      and board_id = ${snapshot.boardId}
      and game_type = 'connections'
      and event_type = 'board_complete'
      and terminal_reason = 'solved'
      and (board_attempt_id is null or board_attempt_id <> ${attempt.id})
    limit 1
  `) as Array<{ '?column?': number }>
  const isPracticeMode = priorSolves.length > 0

  let serveClock: ConnectionsServeClock
  try {
    serveClock = await readConnectionsServeClock(sql, attempt.id, attempt.lever, requestStartedAt)
  } catch (error) {
    console.error('connections/board: failed to measure fresh deadline', { attemptId: attempt.id, error })
    return serviceUnavailable()
  }

  return Response.json({
    ok: true,
    tiles: servedTiles,
    boardToken,
    difficultyHonored,
    // FIX 6 (A5 review): the plain board id, not secret -- it does not reveal
    // the partition (unlike the shuffle seed above, which is never returned
    // here) -- so the client can attach it to board_reported_ambiguous and
    // that event can actually be joined back to a board (see
    // app/api/events/route.ts and app/games/connections/page.tsx's
    // reportAmbiguous()).
    boardId: snapshot.boardId,
    progressVersion: attempt.currentProgressVersion,
    observationsComplete: attempt.createdByRequest,
    remainingTimeSeconds: serveClock.remainingTimeSeconds,
    lever: attempt.lever,
    deadlineAtEpochMs: serveClock.deadlineAtEpochMs,
    measuredAtEpochMs: serveClock.measuredAtEpochMs,
    processingTimeMs: serveClock.processingTimeMs,
    attemptSessionId: attempt.sessionId,
    clientRound: attempt.clientRound,
    boardOrdinal: attempt.boardOrdinal,
    createdByRequest: attempt.createdByRequest,
    solvedGroups: [],
    mistakes: 0,
    isPracticeMode,
  })
}
