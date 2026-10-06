import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArmResult, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { issueBoardToken } from '@/lib/auth/board-token'
import { BOARD_SIZE } from '@/lib/games/match'
import { selectBoard, shuffle, type EligibleRow } from '@/lib/games/match-board-select'
import { createBoardAttempt, isAttemptTerminalExpired, isBoardOrdinal, loadCurrentBoardAttempt, loadLatestBoardAttemptProgress, type MatchAttemptScoringSnapshot } from '@/lib/games/board-attempt'
import { expireBoardAttempt } from '@/lib/games/expire-board-attempt'
import { getGame, type BoardPoints } from '@/lib/games/registry'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundTimeLimit } from '@/lib/game/round-lever'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'

// GET /api/match/board -- serves one match-the-following board (package A1).
//
// THE ANSWER KEY MUST NEVER REACH THE CLIENT: the response carries clue ids +
// clue text, and a bare list of the six correct term strings shuffled
// independently of clue order. There is deliberately no id on a term and no
// clue-order alignment -- nothing in this payload lets the browser recover
// which term answers which clue. Scoring happens server-side in
// app/api/match/submit/route.ts, off the same content_items row this route
// reads, never off anything echoed back by the client.
//
// The board is a BIJECTION (lib/games/match.ts): six clues, six terms, no
// distractors padded in -- scoreBoard's permutation math depends on that.
//
// FIX 1 (A1 rework): the response also carries a server-signed `boardToken`
// (lib/auth/board-token.ts) binding this exact set of item ids to this
// student. /api/match/submit will not score anything that doesn't match a
// valid, unexpired token -- that's what stops "read the terms out of one
// response, replay boards_completed 1,2,3..." and repeated GET polling from
// being exploitable.
//
// The subject/recency/difficulty selection logic (FIX 7 / FIX 8 /
// least-recently-served ranking) lives in lib/games/match-board-select.ts,
// not here -- it's pure and DB-free
// so tests/match-board.test.ts can drive it with fixtures instead of a live
// Neon connection (node's native TS test runner doesn't resolve the "@/*"
// alias this route file uses, so testable logic has to live somewhere a
// plain relative import can reach).
//
// Already-served handling has gone through two designs, both wrong, before
// this one:
//   review-2 FIX 3 (client-scoped exclusion, wrong): the already-served
//   exclusion set used to be scoped by the CLIENT-supplied `session_id` +
//   `round` query params -- `GET ?round=999`, or omitting `round` altogether,
//   produced an empty set and re-served items whose answers had already been
//   revealed. Free points. Fixed by keying exclusion on the AUTHENTICATED
//   student (from the session cookie, via getCurrentStudent()) instead of
//   anything in the query string.
//   Live-tested 1 Aug 2026 (whole-history exclusion, also wrong): scoping
//   that same exclusion to the student's WHOLE history with match -- any
//   session, any round -- is a hard exclusion, and this pool is small (32
//   International Management + 18 Digital Transformation term_definition
//   rows, single-subject boards of 6). A fresh student can play exactly 8
//   boards (5 + 3) before every subject drops below BOARD_SIZE eligible
//   items and every future GET, forever, 409s. That manufactures the exact
//   engagement ceiling the "keep going -> next round" persistence loop
//   (CLAUDE.md) exists to let a student choose for themselves, and the
//   round_offer event exists to measure -- a hard-stopped game can't produce
//   a voluntary-decline data point.
// Fixed now: exclusion is replaced with LEAST-RECENTLY-SERVED RANKING. The
// student is always served the BOARD_SIZE items they've seen least recently
// (never-served ranks ahead of anything served), so repeats are pushed as
// far into the future as the pool allows but never made impossible. Still
// keyed on the AUTHENTICATED student only, never the query string -- that
// half of the FIX 3 lesson still holds. See the lastSeen query below and
// lib/games/match-board-select.ts's selectBoard for the ranking itself.
//
// review-2 FIX 2 (one live token per student+session): every GET used to mint
// an independently redeemable token with no cap on how many were outstanding
// -- harvest ~100 boards without ever submitting (so the already-served
// exclusion never engages), intersect the shuffled term bags across
// responses to recover the clue->term map, then redeem all ~100 held tokens
// as perfect boards. Fix: each issued token is recorded as a
// `BOARD_TOKEN_ISSUED_EVENT_TYPE` marker row (session_id, student_id,
// question_id = nonce) written directly to `events` below -- a server-only
// write, not through /api/events (which only accepts the client-emittable
// types in lib/log/logEvent.ts). app/api/match/submit/route.ts rejects a
// token whose nonce is not the MOST RECENT marker for that (student,
// session): issuing board N+1 supersedes board N's redeemability, whether or
// not board N was ever submitted. A student who abandons a board and starts
// another simply loses the old one -- that is correct behaviour, not a bug;
// do not "fix" it to keep multiple boards alive.

type MatchEligibleRow = EligibleRow & { variants: string[] }
interface CachedMatchItems {
  courseId: string
  releaseId: string
  timestamp: number
  rows: MatchEligibleRow[]
}
let matchCandidatesCache: CachedMatchItems | null = null
const MATCH_CACHE_TTL_MS = 60 * 1000

export async function GET(req: Request) {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const difficultyParam = searchParams.get('difficulty')
  // Only an integer 1-5 counts as a preference; anything else (missing, out of
  // range, non-numeric) means "no preference" rather than a guessed default.
  const targetDifficulty =
    difficultyParam !== null && /^[1-5]$/.test(difficultyParam) ? Number(difficultyParam) : null

  // review-2 FIX 2: session_id is now required, not merely used-if-present --
  // it is the scoping key for the one-live-token marker below, not just
  // informational the way it used to be for the (now removed) round-scoped
  // exclusion query.
  const sessionId = searchParams.get('session_id')
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })
  const roundParam = searchParams.get('round')
  const ordinalParam = searchParams.get('board_ordinal')
  if (!isBoardOrdinal(roundParam) || !isBoardOrdinal(ordinalParam)) {
    return Response.json({ ok: false, error: 'missing or invalid board identity' }, { status: 400 })
  }
  const round = Number(roundParam)
  const boardOrdinal = Number(ordinalParam)
  const modeParam = searchParams.get('mode')
  const mode = modeParam === 'rapid' || modeParam === 'normal' ? modeParam : null

  const sql = getSql()
  if (!sql) {
    // No DB means zero eligible term_definition rows, not a different failure
    // mode -- there is no seed bank for this primitive the way the quiz has one.
    console.warn('match/board: database not configured, cannot serve a board')
    return serviceUnavailable()
  }

  // Course scoping (20 Aug 2026, re-pointed to course_id): resolved
  // server-side from the student's own enrollment, never a client-supplied
  // hint -- an unscoped serve is a research-data-corrupting bug the moment a
  // second course exists, and this fails closed rather than falling back to
  // the whole pool for a student whose course can't be resolved. This
  // constrains the CANDIDATE POOL the query below returns; FIX 8's
  // subject-grouping in selectBoard (lib/games/match-board-select.ts) is
  // untouched -- a course-scoped pool can still contain rows from more than
  // one `subject` string, and a board must still never span two of them.
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    console.warn('match/board: could not resolve a course for this student, refusing to serve any board', {
      student_id: student.id,
    })
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }
  const courseId = course.courseId
  // An existing live attempt wins before any pool query. Its immutable
  // snapshot remains replayable even if approval or retirement changed after
  // serve; a rotated client session/round cannot create another open board.
  let currentAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'match' })
  if (currentAttempt && isAttemptTerminalExpired(currentAttempt)) {
    try {
      await expireBoardAttempt(sql, currentAttempt)
    } catch (error) {
      console.error('match/board: request-time expiry failed', { attemptId: currentAttempt.id, error })
      return serviceUnavailable()
    }
    currentAttempt = await loadCurrentBoardAttempt(sql, { studentId: student.id, courseId, gameType: 'match' })
    if (currentAttempt && isAttemptTerminalExpired(currentAttempt)) return serviceUnavailable()
  }
  if (currentAttempt) {
    if (currentAttempt.scoringSnapshot.gameType !== 'match') {
      return Response.json({ ok: false, error: 'board attempt is awaiting expiry' }, { status: 409 })
    }
    const snapshot = currentAttempt.scoringSnapshot
    const saved = await loadLatestBoardAttemptProgress(sql, currentAttempt)
    if (currentAttempt.currentProgressVersion > 0 && (!saved || saved.gameType !== 'match')) return serviceUnavailable()
    const placements = saved?.gameType === 'match' ? saved.placements : Object.fromEntries(snapshot.pairs.map((pair) => [pair.itemId, null]))
    const clock = await sql`select case when deadline_at is null then null else greatest(0, ceil(extract(epoch from (deadline_at - now())))::int) end as remaining_seconds from board_attempts where id=${currentAttempt.id}` as Array<{ remaining_seconds: number | null }>
    const priorMastered = (await sql`
      select distinct content_item_id
      from events
      where student_id = ${student.id}
        and course_id = ${courseId}
        and game_type = 'match'
        and event_type = 'question_answered'
        and is_correct = true
        and board_attempt_id <> ${currentAttempt.id}
        and content_item_id = any(${snapshot.pairs.map((p) => p.itemId)})
    `) as Array<{ content_item_id: string }>
    const isPracticeMode = priorMastered.length === snapshot.pairs.length
    const boardToken = issueBoardToken(currentAttempt.servedItemIds, student.id, currentAttempt.difficultyLevel !== null, undefined, 'match', Math.floor(currentAttempt.openedAt.getTime() / 1000), undefined, currentAttempt.id, currentAttempt.currentTokenNonce)
    return Response.json({
      ok: true,
      clues: snapshot.pairs.map((pair) => ({ itemId: pair.itemId, clue: pair.clue })),
      terms: snapshot.termOrder,
      boardToken,
      progressVersion: currentAttempt.currentProgressVersion,
      placements,
      remainingTimeSeconds: clock[0]?.remaining_seconds ?? null,
      lever: currentAttempt.lever,
      mode: currentAttempt.mode ?? mode ?? 'normal',
      difficultyHonored: currentAttempt.difficultyLevel !== null,
      attemptSessionId: currentAttempt.sessionId,
      clientRound: currentAttempt.clientRound,
      boardOrdinal: currentAttempt.boardOrdinal,
      createdByRequest: false,
      isPracticeMode,
    })
  }

  const availability = await getCourseGameAvailability(sql, courseId)
  if (!availability) return serviceUnavailable()
  if (!availability.games.match.available) return gameUnavailable()
  const activeReleaseId = availability.activeReleaseId
  // A ready game status is release-owned, so an available Match start must
  // have the matching published active release. Keep this explicit both for
  // the cache key and to fail closed on a malformed status read.
  if (!activeReleaseId) return gameUnavailable()

  const armResult = await getCurrentStudentArmResult()
  if (!armResult.ok) return serviceUnavailable()
  const effectiveLever = resolveArmLever(armResult.arm)
  // A Match board has one server-owned attempt. Its timer is fixed at serve
  // time from the enrollment arm, never reconstructed from client-controlled
  // session/round telemetry. A new session id must not buy a fresh clock.
  const timeLimit = effectiveLever === 'time'
    ? resolveRoundTimeLimit(effectiveLever, resolveArmTimeDose(armResult.arm), [], 'board')
    : null

  // `retired_at is null` (db/009_add_item_retirement.sql) excludes soft-
  // withdrawn items -- e.g. chart-caption rows that are not real
  // term/definition pairs. The row is never deleted (events may already
  // reference it), it just stops being eligible for a new board.
  //
  // `reviewed_at is not null` -- approval gating (DECISIONS.md "Serving is
  // gated on approval, 17 Aug 2026"): a row the instructor hasn't approved
  // yet must not reach a student, row-level here because this pool has no
  // board-cardinality invariant to protect.
  //
  // `recipe is distinct from 'connections-tile-v1'` excludes Connections
  // tiles (scripts/mint-connections-tiles.mjs, package A5) from this pool.
  // Some of those rows were minted under a deliberately loosened
  // "--clue-bar=provenance" standard (see that script's header) -- their clue
  // proves the deck teaches the term but does NOT distinguish it from its
  // group-mates, because a Connections tile's clue is never rendered during
  // play. This route DOES render the clue, as the left-hand column -- an
  // under-specified clue here is the exact "worse than chance" failure the
  // strict bar exists to prevent (CLAUDE.md, the `Extreme Programming` /
  // Scrum example). `recipe` is tagged at mint time by
  // author-connections-boards.mjs's --mint-file insert path.
  let allRows: MatchEligibleRow[]
  let lastSeen = new Map<string, number>()
  try {
    const [rows, served] = await Promise.all([
      (async () => {
        const now = Date.now()
        if (
          matchCandidatesCache &&
          matchCandidatesCache.courseId === courseId &&
          matchCandidatesCache.releaseId === activeReleaseId &&
          now - matchCandidatesCache.timestamp < MATCH_CACHE_TTL_MS
        ) {
          return matchCandidatesCache.rows
        }
        const freshRows = (await sql`
          select ci.id, ci.term, ci.clue, ci.subject, ci.difficulty, ci.variants
          from content_items ci
          join sources s on s.id = ci.source_id
          join courses c on c.id = s.course_id
          where ci.kind = 'term_definition'
            and s.course_id = ${courseId}
            and ci.content_release_id = c.active_content_release_id
            and ci.term is not null and trim(ci.term) <> ''
            and ci.clue is not null and trim(ci.clue) <> ''
            and ci.retired_at is null
            and ci.reviewed_at is not null
            and ci.recipe is distinct from 'connections-tile-v1'
        `) as MatchEligibleRow[]
        matchCandidatesCache = { courseId, releaseId: activeReleaseId, timestamp: now, rows: freshRows }
        return freshRows
      })(),
      (async () => {
        try {
          return (await sql`
            select content_item_id, max(created_at) as last_seen
            from events
            where event_type = 'question_answered'
              and game_type = 'match'
              and student_id = ${student.id}
              and content_item_id is not null
            group by content_item_id
          `) as Array<{ content_item_id: string; last_seen: string | Date }>
        } catch (err) {
          console.error('match/board: last-served lookup failed', err)
          return []
        }
      })(),
    ])
    allRows = rows
    lastSeen = new Map(served.map((r) => [r.content_item_id, new Date(r.last_seen).getTime()]))
  } catch (err) {
    console.error('match/board: content_items query failed', err)
    return serviceUnavailable()
  }

  const selection = selectBoard(allRows, lastSeen, targetDifficulty, BOARD_SIZE)
  if (!selection) {
    // Do NOT silently serve a short or mixed-subject board -- scoreBoard's
    // permutation math (lib/games/match.ts) assumes exactly BOARD_SIZE pairs
    // from one subject. This is now ONLY possible when a subject genuinely
    // has fewer than BOARD_SIZE term_definition rows in total -- selectBoard
    // never returns null on account of a student's history, however
    // saturated (see lib/games/match-board-select.ts).
    console.warn('match/board: no subject has enough eligible term_definition items', {
      knownHistory: lastSeen.size,
      needed: BOARD_SIZE,
    })
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  const points = getGame('match').points
  if (points.kind !== 'board') return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 500 })
  const scoringSnapshot: MatchAttemptScoringSnapshot = {
    schemaVersion: 1,
    gameType: 'match',
    pairs: selection.rows.map((row) => ({
      itemId: row.id, clue: row.clue, term: row.term,
      variants: Array.isArray((row as MatchEligibleRow).variants) ? (row as MatchEligibleRow).variants : [],
    })),
    termOrder: shuffle(selection.rows.map((row) => row.term)),
    points: points as BoardPoints,
  }
  const attempt = await createBoardAttempt(sql, {
    studentId: student.id, courseId, sessionId, gameType: 'match', round, boardOrdinal,
    boardId: null, itemIds: selection.rows.map((r) => r.id),
    scoringSnapshot,
    mode,
    lever: effectiveLever,
    difficultyLevel: selection.difficultyHonored ? targetDifficulty : null,
    timeLimit,
    deadlineInSeconds: timeLimit,
  })
  if (!attempt) return Response.json({ ok: false, error: 'board attempt is no longer available' }, { status: 409 })
  if (attempt.scoringSnapshot.gameType !== 'match' || attempt.scoringSnapshot.pairs.length !== BOARD_SIZE || attempt.scoringSnapshot.termOrder.length !== BOARD_SIZE) {
    console.error('match/board: persisted attempt has an invalid match snapshot', { attempt_id: attempt.id })
    return Response.json({ ok: false, error: 'board changed since it was served' }, { status: 409 })
  }
  const clues = attempt.scoringSnapshot.pairs.map((pair) => ({ itemId: pair.itemId, clue: pair.clue }))
  // Shuffled independently of `clues` order -- a bare string array with no id,
  // so there is no positional or keyed way to recover the clue -> term mapping.
  const terms = attempt.scoringSnapshot.termOrder

  const boardToken = issueBoardToken(
    attempt.servedItemIds,
    student.id,
    selection.difficultyHonored,
    undefined,
    'match',
    Math.floor(attempt.openedAt.getTime() / 1000),
    undefined,
    attempt.id,
    attempt.currentTokenNonce,
  )

  // `difficultyHonored` mirrors word/question's field (app/api/word/question/route.ts):
  // it was already computed above and threaded into the board token, but never
  // sent back to the client -- so the page had no way to gate its "Level N"
  // badge on it and rendered it unconditionally. Send it explicitly, same
  // reasoning as word: the page must default a missing field to false, and
  // that default must be indistinguishable from "the route forgot to send it"
  // only until the route actually starts sending it.
  const priorMastered = (await sql`
    select distinct content_item_id
    from events
    where student_id = ${student.id}
      and course_id = ${courseId}
      and game_type = 'match'
      and event_type = 'question_answered'
      and is_correct = true
      and board_attempt_id <> ${attempt.id}
      and content_item_id = any(${selection.rows.map((r) => r.id)})
  `) as Array<{ content_item_id: string }>
  const isPracticeMode = priorMastered.length === selection.rows.length

  return Response.json({ ok: true, clues, terms, boardToken, progressVersion: attempt.currentProgressVersion, placements: Object.fromEntries(attempt.scoringSnapshot.gameType === 'match' ? attempt.scoringSnapshot.pairs.map((pair) => [pair.itemId, null]) : []), remainingTimeSeconds: attempt.timeLimit, lever: attempt.lever, mode: attempt.mode ?? mode ?? 'normal', difficultyHonored: attempt.difficultyLevel !== null, attemptSessionId: attempt.sessionId, clientRound: attempt.clientRound, boardOrdinal: attempt.boardOrdinal, createdByRequest: attempt.createdByRequest, isPracticeMode })
}
