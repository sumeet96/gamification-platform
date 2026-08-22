import { getSql } from '@/lib/db/client'
import { getGame } from '@/lib/games/registry'
import { matchesTerm } from '@/lib/games/match'
import { isOfferedOption } from '@/lib/games/word'
import { attributeStudent, insertAnswerAtomic, findCommittedAnswer } from '@/lib/game/answer-commit'
import { getCurrentStudent, getCurrentStudentArm, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { resolveArmLever, resolveArmTimeDose } from '@/lib/game/experimental-arm'
import { resolveRoundLeverTimeLimit } from '@/lib/game/round-lever'
import { issueRoundToken, verifyRoundToken } from '@/lib/auth/round-token'

// POST /api/word/answer -- scores one choose-the-right-word item (package A3).
// Mirrors app/api/answer/route.ts closely (both now share
// lib/game/answer-commit.ts for student attribution, the client/cookie
// mismatch guard, the atomic insert-is-the-lock dedupe, and the
// FK-violation retry -- see that file's header): server-side scoring off the
// DB answer key, cookie-only student attribution, one committed row per
// (student, session, round, item), a repeat rejected outright without
// revealing the key.
//
// Never trusts `selected_text` as the answer on its own two counts: (1) it is
// re-checked against the item's own `term`/`distractors` columns
// (isOfferedOption, lib/games/word.ts) so a client cannot submit an arbitrary
// string that was never actually offered, and (2) correctness itself is
// decided by matchesTerm (lib/games/match.ts) against the item's real `term`
// and declared `variants`, re-read from content_items by item_id -- never off
// anything the client claims is correct.
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const itemId = typeof body.item_id === 'string' ? body.item_id : null
  if (!itemId) return Response.json({ ok: false, error: 'missing item_id' }, { status: 400 })

  // null = no answer selected (time-pressure lever timeout, mirrors
  // app/api/answer/route.ts's `selected`). Always scored as wrong, never a
  // validation error -- anything else must be a non-empty string, membership-
  // checked against the item's real options below.
  let selectedText: string | null
  if (body.selected_text === null) {
    selectedText = null
  } else if (typeof body.selected_text === 'string') {
    selectedText = body.selected_text
  } else {
    return Response.json({ ok: false, error: 'invalid selected_text' }, { status: 400 })
  }

  const game = getGame('choose-word')
  if (game.points.kind !== 'flat') {
    // Registry guard, mirrors app/api/answer/route.ts's flat-shape check --
    // choose-word is FlatPoints today; a future re-shape here is a caller
    // bug, not a scoreable event.
    return Response.json({ ok: false, error: 'unsupported scoring shape for this game' }, { status: 400 })
  }

  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // ROUND TOKEN (dedupe-hole closure, 22 Aug 2026): session_id and round are
  // no longer read from the body at all -- both now come exclusively from
  // the signed round token GET /api/word/question minted (lib/auth/round-
  // token.ts), mirroring app/api/answer/route.ts's identical fix -- see that
  // file's comment for the full exploit this closes. body.session_id/
  // body.round are still accepted on the wire but never read below.
  //
  // Requires a signed-in student whose cookie matches the token -- this route
  // already required `sql` unconditionally (no seed-fallback path exists for
  // choose-word), but did not previously call getCurrentStudent() itself
  // (only attributeStudent, which tolerates a null student). A round token
  // can only ever be minted by GET /api/word/question for an authenticated
  // student in the first place, so an anonymous caller here could never have
  // a genuine one anyway -- flagged for the adversarial review this class of
  // change gets, same as the quiz route.
  const cookieStudent = await getCurrentStudent()
  if (!cookieStudent) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
  const verified = verifyRoundToken(typeof body.round_token === 'string' ? body.round_token : null)
  if (!verified) return Response.json({ ok: false, error: 'missing or invalid round token' }, { status: 400 })
  if (verified.payload.studentId !== cookieStudent.id || verified.payload.gameType !== 'choose-word') {
    console.error('word/answer: round token does not belong to this student or game, refusing to score', {
      cookie_student_id: cookieStudent.id,
      token_student_id: verified.payload.studentId,
      token_game_type: verified.payload.gameType,
    })
    return Response.json({ ok: false, error: 'round token does not belong to this student' }, { status: 400 })
  }
  if (verified.expired) {
    // Same expected-lifecycle-event handling as app/api/answer/route.ts's
    // identical branch: never a dead end, the client ends the round
    // gracefully instead of retrying a token that can never become valid
    // again. Nothing was scored, so there is no row to preserve.
    return Response.json({ ok: false, error: 'round expired', expired: true }, { status: 409 })
  }
  const sessionId = verified.payload.sittingId
  const round = verified.payload.round
  // Refreshed on every response that reaches this far (same sitting, same
  // round, fresh iat/expiry) -- see app/api/answer/route.ts's identical
  // comment for why.
  const refreshedRoundToken = issueRoundToken(sessionId, round, cookieStudent.id, 'choose-word')

  const clientStudentId = typeof body.client_student_id === 'string' ? body.client_student_id : null
  const attribution = await attributeStudent(clientStudentId, 'word/answer', {
    session_id: sessionId,
    item_id: itemId,
  })
  let studentIdForInsert = attribution.studentIdForInsert

  // events.course_id: same resolution + preserve-anonymously posture as
  // app/api/answer/route.ts -- see that file's identical comment for the full
  // reasoning. 'error'/'no-enrollment' downgrade this commit to
  // student_id = null, course_id = null rather than rejecting the request;
  // 'no-session' is unchanged (genuine auth, not an attribution failure).
  let courseId: string | null = null
  if (studentIdForInsert) {
    const courseResult = await resolveCurrentStudentCourseId()
    if (!courseResult.ok) {
      if (courseResult.reason === 'no-session') {
        console.error('word/answer: could not resolve a course for this student, refusing to score an unattributable event', {
          student_id: studentIdForInsert,
          reason: courseResult.reason,
          session_id: sessionId,
          item_id: itemId,
        })
        return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
      }
      console.warn('word/answer: could not resolve a course for this student, preserving the event anonymously', {
        student_id: studentIdForInsert,
        reason: courseResult.reason,
        session_id: sessionId,
        item_id: itemId,
      })
      studentIdForInsert = null
    } else {
      courseId = courseResult.courseId
    }
  }

  // The answer key, looked up server-side only -- never trusted from the
  // client. `difficulty` is re-read here (not just term/variants) so
  // difficultyHonored below can be decided from the item's REAL calibration
  // state rather than anything the client claims about what was served.
  let item: { term: string; variants: string[]; distractors: string[]; difficulty: number | null } | null = null
  try {
    const rows = (await sql`
      select term, variants, distractors, difficulty
      from content_items
      where id = ${itemId} and kind = 'term_definition'
    `) as Array<{ term: string; variants: unknown; distractors: unknown; difficulty: number | null }>
    if (rows.length > 0) {
      const r = rows[0]
      item = {
        term: r.term,
        variants: Array.isArray(r.variants) ? (r.variants as string[]) : [],
        distractors: Array.isArray(r.distractors) ? (r.distractors as string[]) : [],
        difficulty: r.difficulty,
      }
    }
  } catch (err) {
    console.error('word/answer: content_items lookup failed', err)
  }
  if (!item) return Response.json({ ok: false, error: 'unknown item id' }, { status: 404 })

  // The client must not be able to submit a string that was never one of the
  // options this item could have produced -- checked against the SAME
  // deterministic term+up-to-3-distractors set the question route serves
  // (lib/games/word.ts), so no token is needed to carry "which 3" across the
  // two requests.
  if (selectedText !== null && !isOfferedOption(selectedText, item.term, item.distractors)) {
    return Response.json({ ok: false, error: 'selected_text was never offered for this item' }, { status: 400 })
  }

  const correct = selectedText !== null && matchesTerm(selectedText, { itemId, clue: '', term: item.term, variants: item.variants })
  const pointsDelta = correct ? game.points.correct : game.points.wrong

  // `round_net_before` is client-supplied context, not a scoring input -- see
  // app/api/answer/route.ts's identical comment. `is_correct` and
  // `points_delta` are always computed above, from the server-side answer key
  // and the registry.
  const netBefore = typeof body.round_net_before === 'number' ? body.round_net_before : 0
  const netAfter = netBefore + pointsDelta

  // Never assert a difficulty_level the item didn't actually carry -- same
  // precedent as match's `difficultyHonored` flag (lib/games/match-board-select.ts),
  // decided here per-item off the REAL content_items.difficulty column rather
  // than anything the client claims, since choose-the-right-word has no
  // signed token to carry a per-request decision from GET to POST. All term
  // rows are NULL difficulty today, so this is always null for now -- that is
  // the correct behaviour, not a gap.
  const difficultyHonored = item.difficulty !== null
  const requestedDifficultyLevel = typeof body.difficulty_level === 'number' ? body.difficulty_level : null
  const difficultyLevel = difficultyHonored ? requestedDifficultyLevel : null

  const mode = typeof body.mode === 'string' ? body.mode : null
  const timeTakenMs = typeof body.time_taken_ms === 'number' ? body.time_taken_ms : null

  // Server-authoritative lever/time_limit, matching app/api/answer/route.ts.
  // body.lever and body.time_limit are NEVER read: GameConfig is rehydrated
  // from sessionStorage (lib/game/game-context.tsx) and configBelongsTo only
  // checks ownerGameId, so a devtools-edited config could set lever='time'
  // with an inflated timeDose and have both logged as the student's arm.
  // Membership is exactly the class of field this project never takes from a
  // client. See lib/game/round-lever.ts for how the round's streak is
  // reconstructed server-side.
  const arm = await getCurrentStudentArm()
  const lever = resolveArmLever(arm)
  const serverTimeDose = resolveArmTimeDose(arm)
  const timeLimit = await resolveRoundLeverTimeLimit(
    lever,
    serverTimeDose,
    'item',
    studentIdForInsert
      ? { sql, studentId: studentIdForInsert, sessionId, round, gameType: 'choose-word', eventType: 'question_answered' }
      : null,
    'word/answer'
  )

  // `submitted_text` (db/007) carries the student's actual answer -- the
  // misconception signal ("which wrong option did they choose"). `selected_option`
  // stays null: it is an int column for MCQ indices, not a term string.
  // FIX (was SELECT-then-INSERT, non-atomic on the Neon HTTP driver -- a live
  // race test fired 12 concurrent POSTs for one question and all 12 scored):
  // the INSERT is now the lock, via `on conflict ... do nothing returning
  // id` against db/008's events_answer_commit_uidx. See
  // lib/game/answer-commit.ts's insertAnswerAtomic for the three-way outcome
  // classification this shares with app/api/answer/route.ts.
  //
  // FIX 2 (adversarial review, 21 Aug 2026): `on conflict` alone stopped
  // catching a real double-score once a preserve-anonymously row could exist
  // for this same (session_id, round, item) under student_id = null --
  // events_answer_commit_uidx keys on student_id too, so a null-student row
  // and this attempt's real-student row are different keys to that index and
  // both insert. The `where not exists (...)` below is an ADDITIONAL,
  // application-level guard scoped to session_id + round + content_item_id
  // ALONE (any student_id, any game_type other than this one excluded
  // explicitly) -- it runs inside this single INSERT statement, so it closes
  // the sequential case this defect actually depends on (an earlier commit
  // must already be visible, i.e. committed, before this route can even be
  // asked to re-serve the item -- see app/api/word/question/route.ts's FIX 6)
  // without reopening the SELECT-then-INSERT race the atomic redesign above
  // exists to prevent: a genuinely CONCURRENT pair of requests that both pass
  // this NOT EXISTS check before either commits is still resolved by the
  // pre-existing `on conflict` arbiter for same-student_id pairs, and remains
  // a narrow gap only for concurrent+differing-student_id-outcome pairs --
  // closed properly by widening events_answer_commit_uidx itself to drop
  // student_id from its key (db/034, DRAFT, NOT YET APPLIED). Defence in
  // depth, not a replacement for that migration.
  const insertAnswerEvent = (studentId: string | null) =>
    sql`
      insert into events
        (session_id, student_id, course_id, event_type, game_type, mode, lever, round,
         content_item_id, selected_option, submitted_text, adapt_granularity,
         difficulty_level, time_limit, time_taken_ms,
         is_correct, points_delta, negative_applied, net_after)
      select ${sessionId}, ${studentId}, ${studentId === null ? null : courseId}, 'question_answered', 'choose-word', ${mode}, ${lever}, ${round},
         ${itemId}, ${null}, ${selectedText}, 'item',
         ${difficultyLevel}, ${timeLimit}, ${timeTakenMs},
         ${correct}, ${pointsDelta}, ${!correct}, ${netAfter}
      where not exists (
        select 1 from events e2
        where e2.event_type = 'question_answered'
          and e2.game_type = 'choose-word'
          and e2.session_id = ${sessionId}
          and e2.round is not distinct from ${round}
          and e2.content_item_id = ${itemId}
      )
      on conflict (session_id, round, content_item_id, student_id, boards_completed)
        where event_type = 'question_answered' and content_item_id is not null
        do nothing
      returning id
    ` as unknown as Promise<Array<{ id: unknown }>>
  const commit = await insertAnswerAtomic(insertAnswerEvent, studentIdForInsert, 'word/answer')

  if (commit.outcome === 'conflict') {
    // Idempotent duplicate response -- same reasoning as app/api/answer/route.ts's
    // identical branch (see that file's comment): look up what the winning
    // commit actually recorded and return the same correct/pointsDelta/netAfter,
    // `duplicate: true`, still `ok: false` / 409 so the existing client
    // (app/games/word/page.tsx, which already special-cases `data.duplicate`
    // on the failure path into a terminal 'duplicateAnswer' phase) keeps its
    // current behaviour unchanged -- the extra fields are additive for a
    // future client update, not a contract break today.
    const recorded = await findCommittedAnswer(sql, sessionId, round, itemId, 'choose-word', commit.studentIdUsed, 'word/answer')
    if (recorded) {
      return Response.json(
        {
          ok: false,
          error: 'already answered',
          duplicate: true,
          correct: recorded.isCorrect,
          correctText: item.term,
          pointsDelta: recorded.pointsDelta,
          netAfter: recorded.netAfter,
          roundToken: refreshedRoundToken,
        },
        { status: 409 }
      )
    }
    return Response.json({ ok: false, error: 'already answered', duplicate: true, roundToken: refreshedRoundToken }, { status: 409 })
  }
  // REVERSED, mirrors app/api/answer/route.ts's identical fix: 'error' used
  // to fall through to a success response (a lost log row traded for not
  // failing an already-decided answer). That trade-off stops being safe once
  // a pre-migration deploy makes every insert fail the same non-retryable
  // way -- 'error' is now a hard failure, never folded into the 'conflict'
  // (duplicate) path or a success response.
  if (commit.outcome === 'error') {
    return Response.json({ ok: false, error: 'failed to record answer' }, { status: 500 })
  }

  return Response.json({ ok: true, correct, correctText: item.term, pointsDelta, netAfter, roundToken: refreshedRoundToken })
}
