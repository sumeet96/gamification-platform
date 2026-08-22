import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentCourseId } from '@/lib/auth/current-student'
import { issueRoundToken, verifyRoundToken, decideQuizRoundToken } from '@/lib/auth/round-token'
import { quizGameId, type Mode } from '@/lib/game/engine'
import { QUESTIONS, type Question } from '@/lib/game/questions'

// Returns the MCQ pool for the quiz. Reads `content_items` (the normalized content
// layer, db/003_add_content_items.sql) filtered to kind = 'mcq' and reviewed_at is
// not null (approval gating, DECISIONS.md "Serving is gated on approval, 17 Aug
// 2026") -- falls back to the built-in seed bank only when the DB itself isn't
// configured (local dev, no course to be wrong about at all).
//
// NEVER selects or returns `answer` -- the answer key must never reach the browser,
// not in the row and not in a debug field. Scoring happens server-side in
// app/api/answer/route.ts (package Q1); that route is the only place that reads
// content_items.answer.
//
// Course scoping (20 Aug 2026, re-pointed to course_id): this used to accept
// an optional `?subject=` query param and served UNSCOPED whenever it was absent
// -- fine while exactly one subject existed in content_items ("no filter" and
// "filter to that one subject" returned the same rows, per this file's old
// comment), a cross-course data leak the moment a second course exists. The
// course is now ALWAYS resolved server-side from the student's own enrollment
// (lib/auth/current-student.ts's getCurrentStudentCourseId) -- a client-
// supplied subject is not trusted even as a hint, so the query param is gone
// entirely, not just deprioritised. Scoping joins content_items.source_id ->
// sources.course_id rather than trusting content_items.subject directly:
// scripts/import-terms.mjs takes --source-id and --subject independently, so
// an item's own subject column can diverge from its source's course.
//
// `retired_at is null` (db/009_add_item_retirement.sql) excludes soft-withdrawn
// items -- chart-caption rows etc. that are not learnable concepts. The row is
// never deleted (events already reference some of them), it just stops being
// servable.
//
// ROUND TOKEN (dedupe-hole closure, 22 Aug 2026, REWORKED same day after
// adversarial review found the first pass still open): this route is quiz's
// only per-round server touchpoint -- the client fetches the WHOLE pool here
// once per round (app/quiz/page.tsx's pool-fetch effect fires on every
// mount, and a mount happens once per round: game-setup's "Start Round" and
// results' "Keep Going" both land back on a fresh /quiz mount) and then
// picks individual questions client-side via pickQuestion for the rest of
// that round.
//
// HIGH 1 (the actual hole): the original version of this comment claimed
// "every GET here is, by construction, a round boundary" and advanced the
// round on every call that presented a valid token -- with NO check that the
// round being left had ever had an answer submitted. `for(;;){ GET here with
// the last token -> POST /api/answer with the new one }`, no keystrokes in
// between, minted a fresh (sittingId, round, item) dedupe key every
// iteration: 1000 iterations, +20,000 points on one item. The fix moved the
// cost from "edit a JSON field" to "make one extra GET" -- not a fix. This
// route now gates the SAME way app/api/word/question/route.ts already did:
// it counts this sitting's own already-committed `question_answered` rows
// for the round the presented token names, and advances only when that
// count has genuinely reached the round length the STUDENT ACTUALLY PLAYED
// AT (decideQuizRoundToken, lib/auth/round-token.ts -- see its header for
// why that can differ from this call's own pace choice). A round with zero
// or partial answers is CONTINUED, not advanced, on a bare re-GET; an early
// exit (Exit button, mid-round) is instead force-advanced explicitly by
// game-context.tsx's abandonRound via POST /api/round/advance (MED 5 fix),
// so the NEXT genuine round start finds the door already closed rather than
// merging into the abandoned one.
//
// HIGH 2 (a second, independent hole in the same code): the no-valid-token
// path used to mint `{ sittingId: <the client's own session_id>, round: 1 }`
// -- so a missing/expired/wrong-game token (the 30-min TTL elapsing, the
// `expired` 409 path, or switching to/from choose-word, which used to share
// one token slot) reused a sitting that could already HAVE a round 1, and
// the legitimate next answer 409'd as a duplicate with no way to proceed.
// Fixed the same way lib/auth/round-token.ts's header now documents: the
// fallback sitting id is always a fresh, server-generated
// `crypto.randomUUID()`, never anything the client claims -- a lost or
// foreign token can now only ever start a brand-new, never-before-seen
// sitting, which also resolves MED 6 (a reused sitting id inheriting a
// stale time-lever streak from the round it collided with).
//
// app/api/answer/route.ts is the only place that ever reads this token's
// sittingId/round back out -- app/quiz/page.tsx's own request body fields for
// those two are ignored there entirely now. The `round` this route returns
// alongside `roundToken` is new (MED 4 fix): app/quiz/page.tsx uses it to
// label round_start (and everything downstream: round_stop, round_offer)
// with the SAME round number app/api/answer/route.ts writes to
// `question_answered` rows, instead of a client-derived, cross-game counter
// that could disagree with it.
export async function GET(req: Request) {
  const sql = getSql()
  if (sql) {
    const student = await getCurrentStudent()
    if (!student) {
      // Matches the existing fail-closed posture below: an anonymous request
      // against a real, DB-backed course can never get a scoreable item
      // anyway (getCurrentStudentCourseId also requires a session), and a
      // round token cannot be minted with no student to bind it to.
      console.warn('questions: not signed in, refusing to serve any items')
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    }

    const courseId = await getCurrentStudentCourseId()
    if (!courseId) {
      // Fail closed, never open -- serving the unscoped pool here is exactly
      // the cross-course leak this change exists to close. No enrollment or a
      // query error both land here; getCurrentStudentCourseId has already
      // logged which one.
      console.warn('questions: could not resolve a course for this student, refusing to serve any items')
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    }

    const { searchParams } = new URL(req.url)
    // Still required on the wire (unchanged contract) but, per HIGH 2 above,
    // no longer trusted as a sitting id -- see the fresh crypto.randomUUID()
    // fallback below instead.
    const clientSessionId = searchParams.get('session_id')
    if (!clientSessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })

    const verified = verifyRoundToken(searchParams.get('round_token'))
    const presented =
      verified && !verified.expired && verified.payload.studentId === student.id && verified.payload.gameType === 'quiz'
        ? verified.payload
        : null

    // HIGH 1: this round only advances once it's genuinely full -- never on
    // a bare re-GET. `answeredInRound`/`answeredRoundMode` describe the round
    // `presented` names (the one potentially being LEFT), read off this
    // sitting's own already-committed rows; see decideQuizRoundToken's header
    // for why the round length check must key off THAT round's own recorded
    // pace, not this request's. Fails open toward "not yet full" on a query
    // error -- same posture as app/api/word/question/route.ts's identical
    // answered-in-round lookup: losing this count for one request only ever
    // risks continuing a round that hasn't finished, never a spurious advance
    // past one that has.
    let answeredInRound = 0
    let answeredRoundMode: Mode | null = null
    if (presented) {
      try {
        const rows = (await sql`
          select count(*)::int as n, max(mode) as mode
          from events
          where event_type = 'question_answered'
            and game_type = any(${[quizGameId('rapid'), quizGameId('normal')]})
            and session_id = ${presented.sittingId}
            and round = ${presented.round}
        `) as Array<{ n: number; mode: string | null }>
        answeredInRound = rows[0]?.n ?? 0
        answeredRoundMode = rows[0]?.mode === 'rapid' ? 'rapid' : rows[0]?.mode === 'normal' ? 'normal' : null
      } catch (err) {
        console.error('questions: answered-in-round count failed, treating round as not yet full', err)
      }
    }
    // HIGH 2: a fresh, server-generated id every time -- never the client's
    // own session_id -- so a missing/expired/wrong-game token can only ever
    // start a brand-new sitting, never collide with one that already exists.
    const freshSittingId = crypto.randomUUID()
    const roundDecision = decideQuizRoundToken(presented, answeredInRound, answeredRoundMode, freshSittingId)
    const roundToken = issueRoundToken(roundDecision.sittingId, roundDecision.round, student.id, 'quiz')

    try {
      const rows = (await sql`
        select ci.id, ci.stem, ci.options, ci.difficulty, ci.topic
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.kind = 'mcq' and s.course_id = ${courseId} and ci.retired_at is null and ci.reviewed_at is not null
        order by random()
        limit 200
      `) as Array<{
        id: string
        stem: string
        options: string[]
        difficulty: number | null
        topic: string | null
      }>
      if (rows.length > 0) {
        const questions: Question[] = rows.map((r) => ({
          id: r.id,
          // Whatever content_items has: 1-5 (calibrated) or null (uncalibrated).
          // Never invented, never clamped here -- see pickQuestion in
          // lib/game/questions.ts for how the adaptive lever handles a null.
          difficulty: r.difficulty as Question['difficulty'],
          stem: r.stem,
          options: r.options,
          topic: r.topic,
        }))
        return Response.json({ source: 'db', questions, roundToken, round: roundDecision.round })
      }
      // Zero rows for this student's course: with approval gating this now
      // means "every mcq for this course is unapproved or retired," not "the
      // table is empty." Falling through to the seed bank here would serve
      // generic questions unrelated to the student's course and log events
      // against seed ids that don't exist in content_items -- data corruption,
      // not a UX wart (increment 8, "Approval gating"). Refuse instead, same
      // 409 shape match/board and word/question use for a thin pool.
      console.warn('questions: no approved mcq items for course, refusing to serve the seed bank', { courseId })
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    } catch (err) {
      // A failure here silently changes what content students receive (DB rows
      // vs. the 20-item seed bank), so it must be loud, not a bare `catch {}` --
      // that previously masked db/006 not being applied, transient Neon errors,
      // and a genuinely empty table all the same way (package Q1 rework).
      console.error('questions: content_items query failed', err)
      // Same reasoning as the zero-rows branch above: a course-scoped request
      // must never fall back to the seed bank, query failure or not.
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    }
  }
  return Response.json({ source: 'seed', questions: QUESTIONS })
}
