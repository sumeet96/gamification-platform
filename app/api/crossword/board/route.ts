import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArmResult, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { issueBoardToken, readBoardToken, BOARD_TOKEN_ISSUED_EVENT_TYPE, BOARD_TOKEN_TTL_SECONDS } from '@/lib/auth/board-token'
import { selectCrosswordBoard, type EligibleCrosswordBoard } from '@/lib/games/crossword-board-select'
import { resolveCrosswordTimeWindowSeconds } from '@/lib/games/crossword-lever'
import { resolveCrosswordServeAnchor } from '@/lib/games/crossword-serve-anchor'
import { checkBudget, computeClueNumbers } from '@/lib/games/crossword'
import { getGame } from '@/lib/games/registry'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { createBoardAttempt, isAttemptExpired, isBoardOrdinal, loadCurrentBoardAttempt, loadLatestBoardAttemptProgress, type CrosswordAttemptScoringSnapshot } from '@/lib/games/board-attempt'
import { expireBoardAttempt } from '@/lib/games/expire-board-attempt'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'

async function loadServerElapsedMs(sql: NonNullable<ReturnType<typeof getSql>>, attemptId: string): Promise<number | null> {
  try {
    const [row] = await sql`
      select greatest(0, floor(extract(epoch from (clock_timestamp() - opened_at)) * 1000))::bigint as elapsed_ms
      from board_attempts where id = ${attemptId}
    ` as Array<{ elapsed_ms: string | number }>
    const elapsed = Number(row?.elapsed_ms)
    return Number.isFinite(elapsed) && elapsed >= 0 ? elapsed : null
  } catch (error) {
    console.error('crossword/board: elapsed-time lookup failed', error)
    return null
  }
}

// GET /api/crossword/board -- serves one crossword board (package A6).
// Mirrors app/api/connections/board/route.ts's structure closely: least-
// recently-served selection, a signed per-serve board token, a
// BOARD_TOKEN_ISSUED_EVENT_TYPE marker for the same supersession check
// connections'/match's submit routes use. No setup screen, no countdown UI
// in this build -- crossword declares `lever: 'time'` (lib/games/registry.ts)
// and this route now DOES resolve that lever's window (see
// `timeLimitSeconds` on the response below), but purely for a later client
// slice to display; nothing here enforces it. The window IS resolved here
// (never trusted from the client either way), but it is submit/route.ts that
// is AUTHORITATIVE: as of the MED 3 fix (8 Aug 2026), this route SNAPSHOTS
// the resolved value onto the board_token_issued row's `time_limit` column at
// issue time, and submit reads that snapshot back rather than independently
// re-resolving -- so the window a student is shown and the window they are
// actually scored against can never drift apart, even if another crossword
// board completes in between the two calls.
//
// THE ANSWER KEY MUST NEVER REACH THE CLIENT: crossword_entries.fragment is
// selected below ONLY to compute `length` (the client needs cell counts to
// render blank cells) and is never included in the JSON response. Scoring
// and the one legitimate answer-reveal channel (`reveal` on a genuine
// board-complete) live entirely in app/api/crossword/submit/route.ts, off
// the same crossword_entries rows this route reads, never off anything
// echoed back by the client. Verified by inspecting the actual JSON below,
// not by reading this comment.
//
// Board selection is least-recently-served ONLY (lib/games/crossword-board-
// select.ts) -- recency reorders, never excludes. No difficulty tiebreak:
// crossword_boards has no difficulty column at all (unlike connection_boards,
// which has one, just unpopulated) -- see that module's header.
//
// CHECK-BUDGET STATE FOR THE SERVE BEING ISSUED (HIGH 1 fix, 9 Aug 2026
// adversarial review): this route used to tell the client nothing about the
// check budget at all -- app/games/crossword/page.tsx's fetchBoard seeded
// `checksRemaining` from the flat total budget on EVERY serve, so after a
// round that spent checks, round 2 (which -- see
// lib/games/crossword-serve-anchor.ts's "THIRD FIX" header -- correctly gets
// a fresh budget once round 1 genuinely completed) was fine, but a MID-CYCLE
// re-GET (a page refresh before completing) was not: the client would show a
// full fresh budget while the server, correctly anchored to the still-open
// cycle, had already spent some of it, so the client promised a free (soft)
// check the server would score as a permanent hard one. `checksRemaining`
// below is computed from the SAME `resolveCrosswordServeAnchor` submit.ts
// scores against, called AFTER this GET's own board_served/board_token_issued
// rows are inserted, so it reports the authoritative state for the serve
// actually being handed back -- fresh for a genuine round boundary, carried
// over for a mid-cycle re-GET, in both cases exactly what submit.ts will
// later compute. On a lookup failure, `checksRemaining` is set to 0 (the
// WHOLE budget, not the flat default) -- fail toward warning the student that
// checks may be limited, never toward promising a free check the server might
// disagree with.

export async function GET(req: Request) {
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

  const sql = getSql()
  if (!sql) {
    console.warn('crossword/board: database not configured, cannot serve a board')
    return serviceUnavailable()
  }

  // Course scoping (20 Aug 2026, re-pointed to course_id): resolved
  // server-side from the student's own enrollment, never a client-supplied
  // hint -- an unscoped serve is a research-data-corrupting bug the moment a
  // second course exists, and this fails closed (409) rather than falling
  // back to the whole pool for a student whose course can't be resolved.
  // Filters directly on crossword_boards.course_id (db/030) -- pooled
  // boards (scope='subject', db/029) have source_id null by design, so
  // there is no sources join available the way the content routes have.
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    console.warn('crossword/board: could not resolve a course for this student, refusing to serve any board', {
      student_id: student.id,
    })
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }
  const courseId = course.courseId

  // A currently open attempt is replayed solely from its immutable snapshot.
  // Do this before consulting approval-gated live rows: a later withdrawal
  // must not erase a board the student was already served.
  let openAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'crossword' })
  if (openAttempt && isAttemptExpired(openAttempt)) {
    try {
      await expireBoardAttempt(sql, openAttempt)
    } catch (error) {
      console.error('crossword/board: request-time expiry failed', { attemptId: openAttempt.id, error })
      return serviceUnavailable()
    }
    openAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'crossword' })
    if (openAttempt && isAttemptExpired(openAttempt)) return serviceUnavailable()
  }
  if (openAttempt && !isAttemptExpired(openAttempt) && openAttempt.scoringSnapshot.gameType === 'crossword') {
    const serverElapsedMs = await loadServerElapsedMs(sql, openAttempt.id)
    if (serverElapsedMs === null) return serviceUnavailable()
    const snapshot = openAttempt.scoringSnapshot
    const progress = await loadLatestBoardAttemptProgress(sql, openAttempt)
    const saved = progress?.gameType === 'crossword' ? progress : null
    const checkBudgetTotal = snapshot.points.softCheckBudget + snapshot.points.hardCheckBudget
    const boardToken = issueBoardToken(openAttempt.servedItemIds, student.id, false, snapshot.boardId, 'crossword', Math.floor(openAttempt.openedAt.getTime() / 1000), courseId, openAttempt.id, openAttempt.currentTokenNonce)
    const priorCompletions = (await sql`
      select 1 from events
      where student_id = ${student.id}
        and course_id = ${courseId}
        and board_id = ${snapshot.boardId}
        and game_type = 'crossword'
        and event_type = 'board_complete'
        and points_delta > 0
        and (board_attempt_id is null or board_attempt_id <> ${openAttempt.id})
      limit 1
    `) as Array<{ '?column?': number }>
    const isPracticeMode = priorCompletions.length > 0
    return Response.json({
      ok: true, boardId: snapshot.boardId, width: snapshot.width, height: snapshot.height,
      entries: snapshot.entries.map((entry) => ({ contentItemId: entry.contentItemId, clue: entry.clue, x: entry.x, y: entry.y, direction: entry.direction, length: entry.answer.length, ordinal: entry.ordinal })),
      boardToken, timeLimitSeconds: snapshot.timeWindowSeconds, serverElapsedMs,
      checksRemaining: Math.max(0, checkBudgetTotal - (saved?.checksUsed ?? 0)),
      grid: saved?.cells ?? {}, progressVersion: openAttempt.currentProgressVersion,
      attemptSessionId: openAttempt.sessionId, clientRound: openAttempt.clientRound,
      boardOrdinal: openAttempt.boardOrdinal, createdByRequest: false, isPracticeMode,
    })
  }

  const availability = await getCourseGameAvailability(sql, courseId)
  if (!availability) return serviceUnavailable()
  if (!availability.games.crossword.available) return gameUnavailable()

  let allBoardRows: Array<{ id: string; subject: string; width: number; height: number }>
  try {
    allBoardRows = (await sql`
      select id, subject, width, height
      from crossword_boards b
      where retired_at is null
        and course_id = ${courseId}
        and b.content_release_id = (select active_content_release_id from courses where id = ${courseId})
        and b.width > 0 and b.height > 0
        and (select count(*) from crossword_entries ce where ce.board_id = b.id) >= 6
        and (
          select count(distinct ci.source_id)
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and ci.content_release_id = b.content_release_id
            and ci.reviewed_at is not null and ci.retired_at is null
        ) >= 2
        and (
          select count(distinct ce.content_item_id) = count(*)
          from crossword_entries ce
          where ce.board_id = b.id
        )
        and not exists (
          select 1
          from crossword_entries ce
          join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
          group by ci.source_id
          having count(*) > case cardinality((
            select cr.selected_source_ids
            from content_releases cr
            where cr.id = b.content_release_id
          ))
            when 2 then 10
            when 3 then 7
            else 6
          end
        )
        and not exists (
          select 1 from crossword_entries ce
          left join content_items ci on ci.id = ce.content_item_id
          where ce.board_id = b.id
            and (ci.id is null
              or ci.retired_at is not null
              or ci.reviewed_at is null
              or ci.content_release_id is distinct from b.content_release_id
              or ci.kind is distinct from 'term_definition'
              or ce.clue is null or btrim(ce.clue) = ''
              or ce.fragment is null or btrim(ce.fragment) = ''
              or ce.x < 0 or ce.x >= b.width or ce.y < 0 or ce.y >= b.height
              or ce.direction not in ('H', 'V')
              or (ce.direction = 'H' and ce.x + char_length(ce.fragment) > b.width)
              or (ce.direction = 'V' and ce.y + char_length(ce.fragment) > b.height))
        )
    `) as typeof allBoardRows
  } catch (err) {
    console.error('crossword/board: crossword_boards query failed', err)
    return serviceUnavailable()
  }
  if (allBoardRows.length === 0) {
    console.warn('crossword/board: no live boards exist')
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }

  const dimsByBoard = new Map(allBoardRows.map((b) => [b.id, { width: b.width, height: b.height }]))
  // difficulty is always null -- crossword_boards has no such column, see
  // crossword-board-select.ts's header.
  const allBoards: EligibleCrosswordBoard[] = allBoardRows.map((b) => ({
    id: b.id,
    subject: b.subject,
    difficulty: null,
  }))

  // Least-recently-served ranking, keyed on the AUTHENTICATED student's whole
  // history with crossword (any session, any round) -- fails open on the
  // lookup itself, same trade-off connections/board's identical block makes:
  // losing "prefer least-recently-served" for one board is a data-quality
  // regression, not the security property the token below depends on.
  let lastServed = new Map<string, number>()
  try {
    const served = (await sql`
      select board_id, max(created_at) as last_served
      from events
      where event_type = 'board_served'
        and game_type = 'crossword'
        and student_id = ${student.id}
        and board_id is not null
      group by board_id
    `) as Array<{ board_id: string; last_served: string | Date }>
    lastServed = new Map(served.map((r) => [r.board_id, new Date(r.last_served).getTime()]))
  } catch (err) {
    console.error('crossword/board: last-served lookup failed', err)
  }

  const selection = selectCrosswordBoard(allBoards, lastServed)
  if (!selection) {
    console.warn('crossword/board: selectCrosswordBoard returned null despite a non-empty pool')
    return Response.json({ ok: false, error: 'not enough boards' }, { status: 409 })
  }
  const dims = dimsByBoard.get(selection.boardId)
  if (!dims) {
    // Cannot happen: selection.boardId always comes from allBoards, whose ids
    // are exactly dimsByBoard's keys -- guarded anyway rather than asserted.
    console.error('crossword/board: selected board has no recorded dimensions', { board_id: selection.boardId })
    return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
  }

  // Entry rows -- WITH the answer fragment, needed ONLY to compute `length`
  // below. `fragment` itself is never put on the response object; see the
  // header.
  let rows: Array<{
    content_item_id: string
    clue: string
    x: number
    y: number
    direction: string
    fragment: string
    ordinal: number
  }>
  try {
    rows = (await sql`
      select ce.content_item_id, ce.clue, ce.x, ce.y, ce.direction, ce.fragment, ce.ordinal
      from crossword_entries ce
      join crossword_boards b on b.id = ce.board_id
      join content_items ci on ci.id = ce.content_item_id
      where ce.board_id = ${selection.boardId}
        and b.course_id = ${courseId}
        and ci.content_release_id = b.content_release_id
        and ci.retired_at is null
        and ci.reviewed_at is not null
      order by ce.ordinal
    `) as typeof rows
  } catch (err) {
    console.error('crossword/board: board entries query failed', err)
    return serviceUnavailable()
  }
  if (rows.length === 0) {
    // A live board should always have at least one live entry -- a mismatch
    // here means every entry's content_item was retired without the board
    // itself being retired alongside it ('member-retired' reason,
    // db/013's crossword_boards_retired_reason_check). Fail closed rather
    // than serve an empty grid.
    console.error('crossword/board: selected board has no live entries', { board_id: selection.boardId })
    return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
  }

  // CAUGHT IN REVIEW: rows.length===0 above only catches EVERY entry being
  // retired. If SOME but not all of a board's entries are retired, this
  // route used to silently serve a truncated grid -- width/height still
  // describing the full authored layout, but with real cells missing and
  // no way for the client to tell "this cell is genuinely blank" from "this
  // cell's entry doesn't exist anymore". Unlike Connections (a fixed 16
  // tiles, checked with a hard `=== 16`), crossword boards have no fixed
  // size to assert against, so the check here is against the board's own
  // total placed-entry count instead of a magic number -- same "fail closed,
  // a human must retire the board" posture as Connections', parameterised
  // per board rather than hardcoded.
  let totalPlaced: number
  try {
    const total = (await sql`
      select count(*) as n from crossword_entries where board_id = ${selection.boardId}
    `) as Array<{ n: string | number }>
    totalPlaced = Number(total[0]?.n ?? 0)
  } catch (err) {
    console.error('crossword/board: total-entry-count query failed', err)
    return serviceUnavailable()
  }
  if (rows.length !== totalPlaced) {
    console.error('crossword/board: board has a partially retired entry set -- refusing to serve a truncated grid', {
      board_id: selection.boardId,
      live: rows.length,
      total: totalPlaced,
    })
    return Response.json({ ok: false, error: 'failed to load board' }, { status: 500 })
  }

  const allItemIds = rows.map((r) => r.content_item_id).sort()

  // difficultyHonored is always false in this build -- no crossword_boards
  // row has (or could have) a difficulty value. Threaded through explicitly
  // (not omitted), same reasoning as connections/board/route.ts: an absent
  // field and a genuinely-false field must read the same to the client, but
  // the client's own default must never be relied on for that.
  const difficultyHonored = false
  // Resolved BEFORE the marker inserts below, so it can be SNAPSHOTTED onto
  // the board_token_issued row (MED 3 fix, 8 Aug 2026 adversarial review):
  // the window used to be independently re-derived at GET (display, here)
  // and again at POST (scoring, submit/route.ts). If another crossword board
  // completed in between those two calls, the student could be scored
  // against a window they were never shown. Snapshotting it once, at issue
  // time, onto the same `time_limit` column board_complete already writes
  // (see that route's header) means submit reads back the EXACT value this
  // response returns, never a fresh, possibly-drifted re-resolution. A
  // resolution failure here (caught inside resolveCrosswordTimeWindowSeconds
  // itself) fails open to the base window, never blocks serving the board.
  //
  // timeDose (Wave 2 gap-closure, 14 Aug 2026): crossword's lever itself
  // stays forced to 'time' regardless of arm (registry.ts's own design,
  // untouched here) but the DOSE within that lever must still reflect this
  // student's server-authoritative arm, same as every other 'time'-lever
  // game -- resolveArmTimeDose falls back to TIGHT_TIME_DOSE for a null arm
  // (no enrollment, legacy 'none', or a lookup failure), never a live or
  // generous dose the student never earned.
  const armResult = await getCurrentStudentArmResult()
  if (!armResult.ok) return serviceUnavailable()
  const timeDose = resolveArmTimeDose(armResult.arm)
  const effectiveLever = resolveArmLever(armResult.arm)
  const timeLimitSeconds = effectiveLever === 'time'
    ? await resolveCrosswordTimeWindowSeconds(sql, student.id, 'crossword/board', timeDose)
    : null

  const clueNumbers = computeClueNumbers(rows.map((r) => ({ contentItemId: r.content_item_id, x: r.x, y: r.y })))
  const crosswordGame = getGame('crossword')
  if (crosswordGame.points.kind !== 'grid') return Response.json({ ok: false, error: 'invalid crossword scoring shape' }, { status: 500 })
  const scoringSnapshot: CrosswordAttemptScoringSnapshot = {
    schemaVersion: 1,
    gameType: 'crossword',
    boardId: selection.boardId,
    width: dims.width,
    height: dims.height,
    entries: rows.map((r) => ({
      contentItemId: r.content_item_id, clue: r.clue, x: r.x, y: r.y,
      direction: r.direction === 'H' ? 'H' : 'V', answer: r.fragment,
      ordinal: clueNumbers.get(r.content_item_id) ?? 0,
    })),
    points: crosswordGame.points,
    timeWindowSeconds: timeLimitSeconds,
  }
  const attempt = await createBoardAttempt(sql, {
    studentId: student.id, courseId, sessionId, gameType: 'crossword', round: Number(roundParam),
    boardOrdinal: Number(ordinalParam), boardId: selection.boardId, itemIds: allItemIds,
    scoringSnapshot, mode: null, lever: effectiveLever, timeLimit: timeLimitSeconds,
  })
  if (!attempt || attempt.scoringSnapshot.gameType !== 'crossword') {
    return Response.json({ ok: false, error: 'failed to create board attempt' }, { status: 409 })
  }
  const boardToken = issueBoardToken(attempt.servedItemIds, student.id, difficultyHonored, selection.boardId, 'crossword', Math.floor(attempt.openedAt.getTime() / 1000), courseId, attempt.id, attempt.currentTokenNonce)
  const serverElapsedMs = await loadServerElapsedMs(sql, attempt.id)
  if (serverElapsedMs === null) return serviceUnavailable()

  // HIGH 1 FIX: the authoritative check-budget state for the serve just
  // issued -- see this file's header. Called AFTER the marker rows above are
  // committed, so this GET's own board_served row is itself a candidate
  // resolveCrosswordServeAnchor can anchor to. `budget` is the flat total
  // (soft + hard); a null anchor (lookup failure, structurally "should not
  // happen" for a serve this route just inserted) fails toward the WHOLE
  // budget spent -- `checksRemaining: 0` -- never toward a fresh one, per this
  // file's header on why a wrong guess must warn, not promise.
  const game = getGame('crossword')
  const points = game.points.kind === 'grid' ? game.points : null
  let checksRemaining = 0
  if (points) {
    const anchor = await resolveCrosswordServeAnchor(sql, student.id, selection.boardId, BOARD_TOKEN_TTL_SECONDS)
    const budget = checkBudget(rows.length, points)
    checksRemaining = anchor ? Math.max(0, budget - anchor.checksUsed) : 0
    if (!anchor) {
      console.error('crossword/board: no eligible serve anchor for the board just issued -- reporting 0 checks remaining', {
        board_id: selection.boardId,
      })
    }
  } else {
    console.error('crossword/board: crossword game config has non-grid points shape, cannot compute check budget')
  }

  // ORDINAL FIX (11 Aug 2026): `ordinal` below is no longer the raw stored
  // crossword_entries.ordinal (a 0-indexed authoring-time entry key that
  // happened to double as a display number, the actual bug -- see
  // computeClueNumbers's header in lib/games/crossword.ts). It is now the
  // properly computed, 1-indexed, direction-shared crossword clue number,
  // computed fresh on every serve from these same `rows` so the grid's
  // corner numbers and the Across/Down clue lists (both driven by this one
  // field client-side) can never disagree with each other or with what was
  // stored.
  const priorCompletions = (await sql`
    select 1 from events
    where student_id = ${student.id}
      and course_id = ${courseId}
      and board_id = ${selection.boardId}
      and game_type = 'crossword'
      and event_type = 'board_complete'
      and points_delta > 0
      and (board_attempt_id is null or board_attempt_id <> ${attempt.id})
    limit 1
  `) as Array<{ '?column?': number }>
  const isPracticeMode = priorCompletions.length > 0

  return Response.json({
    ok: true,
    boardId: selection.boardId,
    width: dims.width,
    height: dims.height,
    entries: rows.map((r) => {
      const ordinal = clueNumbers.get(r.content_item_id)
      if (ordinal === undefined) {
        // Cannot happen: clueNumbers is computed from these exact rows, so
        // every content_item_id has an entry -- guarded anyway rather than
        // asserted, same posture as this file's other "should not happen"
        // checks.
        console.error('crossword/board: computed clue number missing for a served entry', {
          board_id: selection.boardId,
          content_item_id: r.content_item_id,
        })
      }
      return {
        contentItemId: r.content_item_id,
        clue: r.clue,
        x: r.x,
        y: r.y,
        direction: r.direction,
        length: r.fragment.length, // cell count only -- fragment text itself is never sent
        ordinal: ordinal ?? 0,
      }
    }),
    boardToken,
    timeLimitSeconds,
    serverElapsedMs,
    checksRemaining,
    attemptSessionId: attempt.sessionId,
    clientRound: attempt.clientRound,
    boardOrdinal: attempt.boardOrdinal,
    createdByRequest: attempt.createdByRequest,
    isPracticeMode,
  })
}
