// Package A3: extracted from app/api/answer/route.ts (package Q1) so the
// choose-the-right-word answer route (app/api/word/answer/route.ts) gets
// IDENTICAL commit-safety behaviour instead of a second hand-copied
// implementation. This is the most safety-critical file in the repo -- see
// the header comments on both call sites for the specific past defects each
// piece here fixes (cookie-only student attribution, the client/cookie
// mismatch guard, the atomic insert-is-the-lock dedupe, the FK-violation
// retry).
//
// Reworked (post-A3) to close a live-proven race: the original dedupe here
// was a SELECT-then-INSERT, non-atomic on the Neon HTTP driver (no
// transaction). 12 concurrent POSTs against the same question all passed the
// SELECT before any INSERT landed, and all 12 scored. This mirrors EXACTLY
// the fix package A1 applied to match's board_complete dedupe
// (insertBoardCompleteAtomic in app/api/match/submit/route.ts) -- the INSERT
// is now the lock, via a partial unique index. `insertAnswerAtomic` below is
// deliberately agnostic to WHICH index arbitrates -- it classifies outcomes
// by Postgres error code, not by column list -- because its two callers no
// longer target the same one:
//   * app/api/answer/route.ts (quiz) still targets db/008's
//     events_answer_commit_uidx on (session_id, round, content_item_id,
//     student_id, boards_completed) -- UNCHANGED by package 1 of the
//     rotating-session_id/round fix (docs/CURRENT_STATE.md); quiz is
//     package 2, dispatched separately.
//   * app/api/word/answer/route.ts (choose-the-right-word) now targets
//     db/035's events_answer_nonce_uidx on (answer_nonce) alone -- a
//     server-minted, single-use nonce the client cannot rotate or withhold,
//     replacing session_id/round/student_id/boards_completed as this game's
//     dedupe key entirely. See that route and db/035's header for why.
// `boards_completed` was in quiz's key because match legitimately writes the
// same content_item_id twice in one (session, round) across different
// boards; quiz always writes it null. It plays no role in word's key any
// more.
//
// Deliberately NOT used by app/api/match/submit/route.ts, which keeps its
// own local copies of similarly-shaped helpers (insertWithFkRetry,
// insertBoardCompleteAtomic): match's dedupe is keyed on a signed board
// token's nonce via a unique index too (db/007's events_board_nonce_uidx on
// question_id) -- structurally the same idea as db/035, but match writes
// MULTIPLE events per commit (one question_answered per pair, plus one
// board_complete) where this module's callers write exactly one, so bending
// this module to fit match would complicate it for a single caller with no
// benefit -- out of scope regardless (app/api/match/** belongs to another
// package).

import { NeonDbError, type NeonQueryFunction } from '@neondatabase/serverless'

type Sql = NeonQueryFunction<false, false>

export interface StudentAttribution {
  student: { id: string } | null
  studentIdForInsert: string | null
}

/**
 * Resolve the authenticated student (cookie-only, via getCurrentStudent())
 * and decide which student_id to actually write. `clientStudentId` is the
 * tab's own belief about who it's playing as (set from the last successful
 * /api/auth/me fetch, never trusted as-is) -- if it disagrees with the
 * cookie identity, the row is downgraded to a null student_id rather than
 * attributed to whoever the cookie now belongs to (a second student logging
 * in on another tab overwrites the shared session cookie). `context` is
 * merged into the mismatch log line for caller-specific fields (e.g.
 * session_id, item_id).
 *
 * `getCurrentStudent` is imported dynamically, not statically, so that this
 * file stays importable under `node --test`: it transitively pulls in
 * `next/headers` (lib/auth/current-student.ts), which is unresolvable
 * outside the Next.js runtime -- a static top-level import of it would make
 * the WHOLE module (including the pure insertAnswerAtomic/findCommittedAnswer
 * below, which this file's tests exercise directly) fail to load under the
 * plain node test runner, exactly the trap the route files already avoid by
 * keeping testable logic behind relative imports. Deferred to call time, so
 * it is only ever reached from the real route handlers, which do run inside
 * the Next.js request context.
 */
export async function attributeStudent(
  clientStudentId: string | null,
  logLabel: string,
  context: Record<string, unknown>
): Promise<StudentAttribution> {
  const { getCurrentStudent } = await import('../auth/current-student')
  const student = await getCurrentStudent()
  let studentIdForInsert = student?.id ?? null
  if (clientStudentId && student && clientStudentId !== student.id) {
    console.error(`${logLabel}: client/cookie student_id mismatch, writing null student_id`, {
      cookie_student_id: student.id,
      client_student_id: clientStudentId,
      ...context,
    })
    studentIdForInsert = null
  }
  return { student, studentIdForInsert }
}

/** The three-way outcome of an atomic commit attempt, identical in shape and
 *  meaning to app/api/match/submit/route.ts's BoardCompleteOutcome:
 *   - 'inserted': this call's INSERT is the row that won the unique index --
 *     the student is genuinely being scored for the first time.
 *   - 'conflict': `on conflict ... do nothing` fired -- some other commit
 *     (a concurrent request, or an earlier one) already holds this
 *     (session, round, item, student, boards_completed) key. NOT an error --
 *     see insertAnswerAtomic below for why the two must stay distinct.
 *   - 'error': the insert itself failed for a reason that is neither the
 *     expected unique-index conflict nor the FK-retry case. Must never be
 *     treated as a duplicate by a caller -- doing so would silently discard
 *     a legitimately-scoreable answer.
 */
export type AnswerCommitOutcome = 'inserted' | 'conflict' | 'error'

export interface AnswerCommitResult {
  outcome: AnswerCommitOutcome
  // Which student_id the winning (or losing) attempt actually used -- equal
  // to the `studentId` argument unless the FK retry fired, in which case
  // it's null. Callers need this to look up the conflicting row on
  // 'conflict': the row that already exists was written under WHICHEVER
  // student_id this attempt's own insert used, not necessarily the
  // caller's original studentIdForInsert.
  studentIdUsed: string | null
}

/**
 * One scored commit per (student, session, round, item, boards_completed) --
 * made atomic by making the INSERT itself the lock, exactly the pattern
 * app/api/match/submit/route.ts's insertBoardCompleteAtomic uses against
 * db/007's board-nonce index. `insert` is the caller's own tagged-template
 * `insert ... on conflict (...) where event_type = 'question_answered' and
 * content_item_id is not null do nothing returning id` against db/008's
 * events_answer_commit_uidx, parameterised by which student_id to write.
 * `rows.length > 0` means this call's insert is the one that landed;
 * `rows.length === 0` means `on conflict do nothing` suppressed it -- some
 * other commit already holds this key.
 *
 * Mirrors app/api/answer/route.ts's original FIX 4 for the FK-violation
 * retry (a stale session cookie pointing at a students row that's gone --
 * branch reset, re-seed): retried once with a null student_id. The retry
 * inserts a DIFFERENT row for the unique index's purposes (a different
 * student_id value), so it is independently conflict-checked against
 * whatever null-student_id row may already exist for this same key -- it can
 * land as 'inserted' even after the first attempt's FK violation, or itself
 * come back 'conflict' if a null-student_id row for this key already exists.
 *
 * Any other error (on either attempt) is 'error', never silently folded into
 * 'conflict' -- app/api/answer/route.ts's deliberate "still score the
 * student even if the log write failed" behaviour depends on 'error' being
 * distinguishable from a genuine duplicate at the call site.
 */
export async function insertAnswerAtomic(
  insert: (studentId: string | null) => Promise<Array<{ id: unknown }>>,
  studentId: string | null,
  logLabel: string
): Promise<AnswerCommitResult> {
  try {
    const rows = await insert(studentId)
    return { outcome: rows.length > 0 ? 'inserted' : 'conflict', studentIdUsed: studentId }
  } catch (err) {
    // events now carries a SECOND foreign key (course_id -> courses(id),
    // db/031-in-flight) alongside the pre-existing student_id -> students(id)
    // one, so a bare `err.code === '23503'` is no longer unambiguously a
    // student_id violation -- disambiguate by the violated constraint's own
    // name (Postgres's default single-column inline-FK naming convention:
    // `<table>_<column>_fkey`) so a courses FK violation can never trigger
    // this retry and misfile a real student's scored answer as anonymous.
    if (err instanceof NeonDbError && err.code === '23503' && err.constraint === 'events_student_id_fkey') {
      console.error(`${logLabel}: student_id fk violation, retrying with null student_id`, {
        student_id: studentId,
        message: err.message,
      })
      try {
        const rows = await insert(null)
        return { outcome: rows.length > 0 ? 'inserted' : 'conflict', studentIdUsed: null }
      } catch (retryErr) {
        // Same 23505 reasoning as the primary attempt below -- the retry's
        // own insert can independently collide with an existing null-student
        // row for this key, and once db/034 is applied that collision can
        // surface as a raised 23505 (a different index than the retry's own
        // ON CONFLICT arbiter fired) rather than a suppressed "do nothing".
        // Still a conflict, not a lost answer.
        if (retryErr instanceof NeonDbError && retryErr.code === '23505') {
          return { outcome: 'conflict', studentIdUsed: null }
        }
        console.error(`${logLabel}: retry insert with null student_id also failed`, retryErr)
        return { outcome: 'error', studentIdUsed: null }
      }
    }
    // 23505 (unique_violation): this INSERT is used by exactly two callers
    // (app/api/answer/route.ts, app/api/word/answer/route.ts) and both write
    // ONLY `question_answered` rows through it, each against its OWN unique
    // index today (see the file header: quiz still targets db/008's
    // events_answer_commit_uidx; word now targets db/035's
    // events_answer_nonce_uidx on `answer_nonce` alone) -- but this function
    // never needs to know which, since a 23505 here always means "some
    // unique index this exact caller's own ON CONFLICT clause could not
    // suppress against fired anyway," and unlike the 23503 branch above, no
    // constraint-name disambiguation is needed: there is no OTHER, unrelated
    // meaning a 23505 on either caller's insert could have, because each
    // insert's column list and WHERE clause are fixed and never touch any
    // other unique-constrained table. For word, this is now the ordinary
    // case -- two requests racing to redeem the SAME single-use nonce, which
    // by construction can only ever happen once, so the loser's 23505 IS the
    // conflict, not a symptom of a second, narrower index it didn't name.
    // For quiz, db/034 (still a DRAFT, not applied, orthogonal to word's own
    // fix) documents the ONE remaining scenario where quiz's own ON CONFLICT
    // clause can raise a 23505 against a DIFFERENT index than it named:
    // request A commits with student_id =
    // null, request B resolves the real student_id and passes the `where not
    // exists` guard (a different session/round/item pairing check) and this
    // same on-conflict-do-nothing insert, but B's row collides with A's under
    // the NEW narrower index while B's own ON CONFLICT clause still names the
    // OLD (wider) index as its arbiter -- Postgres does not suppress an error
    // against an index the statement did not name, so it raises 23505 instead
    // of silently doing nothing. Treating that as 'error' would turn the
    // exact race this migration targets into a hard 500 plus a lost event
    // the moment db/034 is applied (see that file's corrected APPLY ORDER
    // section) -- classifying it as 'conflict' instead makes the idempotent
    // 409 replay path fire whichever index actually arbitrated, matching the
    // behaviour callers already get from a suppressed "do nothing". This can
    // never mask a genuine defect because a 23505 is Postgres's own assertion
    // that a matching row already exists -- there is nothing behind it for
    // the caller to have handled differently.
    if (err instanceof NeonDbError && err.code === '23505') {
      return { outcome: 'conflict', studentIdUsed: studentId }
    }
    console.error(`${logLabel}: event insert failed`, err)
    return { outcome: 'error', studentIdUsed: studentId }
  }
}

/** The subset of a committed `question_answered` row a caller needs to
 *  reconstruct the response an earlier, successful commit already returned. */
export interface CommittedAnswer {
  isCorrect: boolean | null
  pointsDelta: number | null
  netAfter: number | null
}

/**
 * Looks up the row that won a 'conflict' outcome above, so the caller can
 * make its duplicate response idempotent (same correct/pointsDelta/netAfter
 * the original commit returned) instead of a bare rejection.
 *
 * REKEYED 22 Aug 2026 (package 1 of the rotating-session_id/round fix,
 * db/035) -- used ONLY by app/api/word/answer/route.ts today. Quiz
 * (app/api/answer/route.ts) is package 2, still untouched, and keeps its own
 * local session/round-scoped lookup rather than calling this function -- see
 * that route's own comment for why it no longer shares this helper. This
 * used to be scoped on (session_id, round, content_item_id, game_type,
 * boards_completed is null) -- see git history for that version's own FIX
 * commentary -- but session_id and round are exactly the two client-supplied
 * values the rotating-session_id/round hole exploited, so a lookup keyed on
 * them is no longer meaningful once the WRITE side (insertAnswerAtomic's
 * caller, word/answer/route.ts) stopped keying on them too. The lookup key
 * now matches the write key: `answer_nonce` (db/035's
 * events_answer_nonce_uidx, the single-use arbiter) plus `actor_key` (the
 * authenticated student id, carried on the row independently of whatever
 * student_id it ended up with -- see that column's rationale in db/035's
 * header) as a belt-and-suspenders identity check, not an additional
 * uniqueness requirement: a nonce is minted for exactly one student and
 * verified against the cookie identity on submit, so it can never legitimately
 * be looked up under the wrong actor_key in the first place.
 *
 * `nonce === null` short-circuits to null WITHOUT querying: an actor_key-less
 * or nonce-less caller can never have written a row this migration's index
 * would find (both are required by that index's own WHERE clause), so
 * running the query would be a meaningless full scan, not a cheap no-op.
 *
 * `order by id desc limit 1` (not `created_at asc`, unlike the pre-rekey
 * version): a repeat legitimate attempt at the same item across two DIFFERENT
 * tokens (two separate GET /api/word/question calls, two separate nonces)
 * can leave multiple rows for this (actor_key, content_item_id) pair over
 * time -- unlike the old session/round-scoped key, which only ever matched
 * the ONE original commit for a given key. But this lookup is keyed on
 * `answer_nonce` itself, not just actor_key/item, so in practice at most one
 * row can ever match a single call -- `limit 1` is defensive, not load-
 * bearing, and `desc` is the conservative choice if that assumption is ever
 * wrong.
 *
 * Returns null on a lookup error OR a genuine miss (e.g. the conflicting row
 * was deleted between the insert and this read) -- callers must fall back to
 * a bare rejection rather than fabricate a result.
 */
export async function findCommittedAnswer(
  sql: Sql,
  nonce: string | null,
  actorKey: string | null,
  logLabel: string
): Promise<CommittedAnswer | null> {
  if (nonce === null || actorKey === null) return null
  try {
    const rows = (await sql`
      select is_correct, points_delta, net_after
      from events
      where event_type = 'question_answered'
        and answer_nonce = ${nonce}
        and actor_key = ${actorKey}
      order by id desc
      limit 1
    `) as Array<{ is_correct: boolean | null; points_delta: number | null; net_after: number | null }>
    if (rows.length === 0) return null
    return { isCorrect: rows[0].is_correct, pointsDelta: rows[0].points_delta, netAfter: rows[0].net_after }
  } catch (err) {
    console.error(`${logLabel}: committed-answer lookup failed`, err)
    return null
  }
}
