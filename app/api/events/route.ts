import { getSql } from '@/lib/db/client'
import { isEventsStudentFkViolation } from '@/lib/db/fk-violation'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { CLIENT_EMITTABLE_EVENT_TYPES } from '@/lib/log/logEvent'
import { EVENT_LEVERS } from '@/lib/game/engine'

type Sql = NonNullable<ReturnType<typeof getSql>>

// Allowlist, not a denylist. `question_answered` (Q1) and `board_complete` (A1) are both
// scored events -- server-written only, from app/api/answer/route.ts and
// app/api/match/submit/route.ts respectively -- and neither appears in
// CLIENT_EMITTABLE_EVENT_TYPES. A denylist that only named `question_answered` failed open
// the moment a second scored event type (`board_complete`) was added: it would have sailed
// through this route and let a forged fetch write an arbitrary points_delta straight into
// the research dataset, and could also have pre-poisoned the duplicate-commit check
// app/api/match/submit/route.ts keys off `board_complete` rows. This is the SAME array the
// client-emittable `EventType` union in lib/log/logEvent.ts is derived from -- not a
// separate list kept in sync by comment -- so the type-level guard and this runtime
// backstop cannot diverge the way two independently-maintained lists could.
const ALLOWED_EVENT_TYPES = new Set<string>(CLIENT_EMITTABLE_EVENT_TYPES)

// Same idiom, for events.lever: the SAME runtime array EventLever (lib/game/engine.ts)
// is derived from, not a separately maintained copy -- see the validation block
// below for why this column needed one at all.
const ALLOWED_EVENT_LEVERS = new Set<string>(EVENT_LEVERS)

// courseId is passed in separately, never read off `e` -- see the header
// comment on POST below for why: a client-supplied course would be exactly
// the kind of forgeable attribution AGENTS.md forbids for student_id, and
// the same rule applies here. `courseId` MUST be null whenever `studentId` is
// null (events.course_id, db/031-in-flight): a null-student row keeps a null
// course regardless of what course this request's cookie resolved to before
// the FK retry below nulled the student out.
function insertEvent(sql: Sql, e: Record<string, unknown>, studentId: string | null, courseId: string | null) {
  return sql`
    insert into events
      (session_id, student_id, course_id, event_type, game_type, mode, lever, round, question_id,
       board_id, difficulty_level, time_limit, time_taken_ms, is_correct, points_delta,
       negative_applied, net_after)
    values
      (${e.session_id}, ${studentId}, ${studentId === null ? null : courseId}, ${e.event_type}, ${e.game_type ?? null}, ${e.mode ?? null},
       ${e.lever ?? null}, ${e.round ?? null}, ${e.question_id ?? null}, ${e.board_id ?? null},
       ${e.difficulty_level ?? null}, ${e.time_limit ?? null}, ${e.time_taken_ms ?? null},
       ${e.is_correct ?? null}, ${e.points_delta ?? null}, ${e.negative_applied ?? null},
       ${e.net_after ?? null})
  `
}

// POST an interaction event. Writes to Neon when DATABASE_URL is set; otherwise
// accepts and no-ops (the client still logs to the console in dev).
//
// student_id is never trusted from the request body — a client-supplied id would be
// trivially forgeable and would corrupt the research dataset. It is always read from
// the signed session cookie server-side. Unauthenticated visitors still get their
// event written (with a null student_id) rather than dropped.
//
// The body may also carry `client_student_id`: the student id the sending *tab*
// believes it is playing as. This is a browser-wide cookie / per-tab sessionStorage
// mismatch guard — e.g. student A has /quiz open in tab 1, student B logs in on tab 2,
// which overwrites the shared session cookie. Tab A's next event would otherwise be
// written with A's session_id but B's student_id (from the now-B cookie). If
// client_student_id disagrees with the cookie identity, we downgrade the row to a
// null student_id instead. It can only ever null out attribution — it is never used
// as the value written; the actual student_id always comes from the cookie.
export async function POST(req: Request) {
  let e: Record<string, unknown>
  try {
    e = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  // Scored events (`question_answered`, `board_complete`) carry is_correct and
  // points_delta -- scoring facts, not interaction metadata. If this route wrote them
  // as-sent, the event log would just be a mirror of whatever the browser claims
  // happened. Both are server-written only, from app/api/answer/route.ts (Q1) and
  // app/api/match/submit/route.ts (A1) respectively -- this route never writes either.
  if (typeof e.event_type !== 'string' || !ALLOWED_EVENT_TYPES.has(e.event_type)) {
    return Response.json(
      { ok: false, error: `${String(e.event_type)} is server-scored only or unknown; use the scoring route for this game` },
      { status: 403 }
    )
  }

  // Defense in depth: none of the allowlisted types above are scored, so none of them
  // should carry scoring columns either. Nothing in the current UI sets these on a
  // round_*/session_start event, but insertEvent below writes these columns straight from
  // the body for whatever event_type reaches it -- a forged fetch could otherwise smuggle
  // a fake scoring value onto an allowlisted row. None of these move `net`/`gross` in
  // app/api/stats/route.ts today (that query sums points_delta only where event_type is
  // 'question_answered' or 'board_complete', and doesn't read negative_applied at all),
  // but stripping here means a future, less-careful aggregate query can't be fooled by
  // them either. THE FULL LIST OF SCORING COLUMNS ON `events` (keep in sync with
  // insertEvent's column list below): is_correct, points_delta, negative_applied,
  // net_after. Add any new scoring column to BOTH this list and the one above it.
  delete e.is_correct
  delete e.points_delta
  delete e.negative_applied
  delete e.net_after

  // FIX 6 (A5 adversarial review): board_id (added for board_reported_ambiguous
  // to be joinable back to a board at all -- see db/011's header) is an
  // opaque identifier, never a foreign key (db/011), and MUST stay that way
  // here: validated as a non-empty string or dropped entirely, never trusted
  // to widen into a path for a client to smuggle a scoring value the way the
  // delete block above guards against for the columns that actually score.
  if (typeof e.board_id !== 'string' || e.board_id.length === 0) {
    delete e.board_id
  }

  // `lever` was the one field this route wrote straight from the request body
  // with NO validation at all -- board_id (FIX 6 above) and event_type
  // (ALLOWED_EVENT_TYPES) both got a validator, this didn't, and insertEvent
  // below writes `${e.lever ?? null}` verbatim. A forged or buggy client
  // could put any string into events.lever, a column in the research
  // dataset. Blast radius, stated accurately: scored events
  // (question_answered, board_complete) are rejected by this route above
  // with a 403 and have their lever derived server-side from
  // course_enrollments.experimental_arm at the four write sites named on
  // EventLever's own comment in lib/game/engine.ts -- this route only ever
  // reaches NON-scored, client-emitted rows, so this cannot touch the
  // authoritative arm or the main-effect analysis. It can still mislabel an
  // engagement-tile row (round_start/round_stop/etc.) in the dataset, which
  // is reason enough to close it.
  //
  // Same idiom as board_id: validated against EVENT_LEVERS and DROPPED to
  // NULL when illegal -- never rejected. Rejecting is wrong here for the
  // reason already stated in this route's own header comment: logEvent is
  // fire-and-forget, the client never reads the response, so a 4xx would
  // silently lose the WHOLE row instead of just the bad field
  // (AGENTS.md's over-rejecting-validator rule; this file already reversed
  // exactly that mistake once -- see the 21 Aug 2026 course_id note above).
  // A row surviving with lever: NULL is also now safe at the DB layer:
  // events_lever_check (db/041_add_lever_check.sql) permits NULL.
  //
  // The dropped value is logged TRUNCATED: this route is reachable
  // unauthenticated, and lever is wholly client-controlled, so logging it
  // verbatim would let a script post multi-megabyte strings and have every
  // one written to the server log. 200 chars is ample to identify the
  // realistic case, an arm value like 'time-tight' leaking into the field.
  if (typeof e.lever !== 'string' || !ALLOWED_EVENT_LEVERS.has(e.lever)) {
    if (e.lever !== undefined && e.lever !== null) {
      console.warn('events: dropping illegal lever value, writing null instead', {
        lever: String(e.lever).slice(0, 200),
        session_id: e.session_id,
        event_type: e.event_type,
      })
    }
    delete e.lever
  }

  const sql = getSql()
  if (!sql) return Response.json({ ok: true, stored: false })

  const student = await getCurrentStudent()

  // studentId is what actually gets written — sourced from the cookie only, never
  // from `e`. clientStudentId is read purely for comparison, below.
  let studentId = student?.id ?? null
  const clientStudentId = typeof e.client_student_id === 'string' ? e.client_student_id : null
  if (clientStudentId && student && clientStudentId !== student.id) {
    console.error('events: client/cookie student_id mismatch, writing null student_id', {
      cookie_student_id: student.id,
      client_student_id: clientStudentId,
      session_id: e.session_id,
      event_type: e.event_type,
    })
    studentId = null
  }

  // events.course_id: resolved server-side, never from the request body --
  // same rule as student_id. Only attempted when this row is actually going
  // to carry a non-null student_id (a session resolved to a student, and the
  // mismatch guard above didn't null it back out) -- a student_id-null row
  // keeps course_id null by design (rule 4, db/032's CHECK), so resolving a
  // course for it would be wasted work at best and a constraint-violating
  // shape at worst if resolution somehow disagreed.
  //
  // REVERSED (adversarial review of the course_id wiring, 21 Aug 2026): this
  // used to fail closed with a 403/503, which destroys the very row the
  // FK-retry a few lines down exists to save -- logEvent (lib/log/logEvent.ts)
  // is fire-and-forget, so the client never even sees that rejection, it just
  // silently loses the event. 'error' (a transient Neon fetch) and
  // 'no-enrollment' now downgrade this write to student_id = null,
  // course_id = null instead of refusing it -- exactly the shape db/032's
  // CHECK (`student_id is null or course_id is not null`) exists to allow. A
  // countable anonymous row beats a gap in the research dataset. 'no-session'
  // is unchanged: genuine auth, not an attribution failure, and stays a hard
  // 401 (not expected to be reachable here anyway -- studentId being non-null
  // already implies getCurrentStudent() succeeded, and
  // resolveCurrentStudentCourseId shares that same cached call).
  let courseId: string | null = null
  if (studentId) {
    const courseResult = await resolveCurrentStudentCourseId()
    if (!courseResult.ok) {
      if (courseResult.reason === 'no-session') {
        console.error('events: could not resolve a course for this student, refusing to log an unattributable event', {
          student_id: studentId,
          reason: courseResult.reason,
          event_type: e.event_type,
        })
        return Response.json({ ok: false, error: 'cannot attribute event to a course', reason: courseResult.reason }, { status: 401 })
      }
      console.warn('events: could not resolve a course for this student, preserving the event anonymously', {
        student_id: studentId,
        reason: courseResult.reason,
        event_type: e.event_type,
      })
      studentId = null
    } else {
      courseId = courseResult.courseId
    }
  }

  try {
    await insertEvent(sql, e, studentId, courseId)
    return Response.json({ ok: true, stored: true })
  } catch (err) {
    // The cookie is stateless — if the students row it points at is gone (branch
    // reset, re-seed, manual cleanup) the FK on student_id rejects the insert.
    // Retry once with a null student_id so the event is still captured; losing
    // attribution on a row is recoverable, losing the row is not. courseId is
    // NOT carried into the retry -- insertEvent's own studentId===null guard
    // nulls it regardless, but passed through here for clarity.
    //
    // events now carries a SECOND foreign key (course_id -> courses(id),
    // db/031-in-flight) alongside the pre-existing student_id -> students(id)
    // one, so a bare `err.code === '23503'` is no longer unambiguously a
    // student_id violation -- isEventsStudentFkViolation (lib/db/fk-violation.ts)
    // disambiguates by the violated constraint's own name so a courses FK
    // violation can never trigger this retry and misfile a real student's
    // event as anonymous.
    if (isEventsStudentFkViolation(err)) {
      console.error('events: student_id fk violation, retrying with null student_id', {
        student_id: student?.id,
        message: err.message,
      })
      try {
        await insertEvent(sql, e, null, null)
        return Response.json({ ok: true, stored: true })
      } catch (retryErr) {
        console.error('events: retry insert with null student_id also failed', retryErr)
        return Response.json({ ok: false, error: 'failed to store event' }, { status: 500 })
      }
    }
    console.error('events: insert failed', err)
    return Response.json({ ok: false, error: 'failed to store event' }, { status: 500 })
  }
}
