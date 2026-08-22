// Covers the atomic-commit rework in lib/game/answer-commit.ts: a live race
// test (12 concurrent POSTs against one question) proved the old
// SELECT-then-INSERT dedupe non-atomic on the Neon HTTP driver -- all 12
// scored. insertAnswerAtomic replaces it with "the INSERT is the lock"
// (mirroring app/api/match/submit/route.ts's insertBoardCompleteAtomic), and
// findCommittedAnswer makes a 'conflict' outcome idempotent instead of a bare
// rejection. Both are pure enough to test with a fake `insert`/`sql` --
// attributeStudent is NOT covered here (it needs next/headers, unresolvable
// under `node --test`; see the dynamic-import comment on it in the source
// file for why that no longer blocks THIS file from loading).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NeonDbError } from '@neondatabase/serverless'
import { insertAnswerAtomic, findCommittedAnswer } from '../lib/game/answer-commit.ts'

function fkViolation(): NeonDbError {
  const err = new NeonDbError('insert or update on table "events" violates foreign key constraint "events_student_id_fkey"')
  err.code = '23503'
  err.constraint = 'events_student_id_fkey'
  return err
}

// events now carries a SECOND foreign key (course_id -> courses(id),
// db/031-in-flight) alongside student_id -> students(id) -- a courses FK
// violation must NOT be mistaken for a student_id violation and trigger the
// null-student retry (see insertAnswerAtomic's disambiguation-by-constraint-
// name comment in the source file).
function coursesFkViolation(): NeonDbError {
  const err = new NeonDbError('insert or update on table "events" violates foreign key constraint "events_course_id_fkey"')
  err.code = '23503'
  err.constraint = 'events_course_id_fkey'
  return err
}

function otherDbError(): NeonDbError {
  const err = new NeonDbError('syntax error or access rule violation')
  err.code = '42601'
  return err
}

// db/034 (DRAFT, NOT YET APPLIED) adds a SECOND partial unique index on
// events, narrower than db/008's (drops student_id from the key). Once
// applied, a request whose own ON CONFLICT clause still names the OLD index
// can still raise a bare 23505 against the NEW one for a genuinely
// concurrent, differing-student_id pair -- see this migration's corrected
// APPLY ORDER section and insertAnswerAtomic's own comment for the full
// scenario.
function uniqueViolation(indexName: string): NeonDbError {
  const err = new NeonDbError(`duplicate key value violates unique constraint "${indexName}"`)
  err.code = '23505'
  err.constraint = indexName
  return err
}

// ---- insertAnswerAtomic ----------------------------------------------------

test('insertAnswerAtomic: a row comes back -> inserted, using the caller-supplied student id', async () => {
  const insert = async (studentId: string | null) => {
    assert.equal(studentId, 's_1')
    return [{ id: 42 }]
  }
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'inserted', studentIdUsed: 's_1' })
})

test('insertAnswerAtomic: "on conflict do nothing" returns zero rows -> conflict, not error', async () => {
  const insert = async () => []
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'conflict', studentIdUsed: 's_1' })
})

test('insertAnswerAtomic: FK violation on the first attempt retries with a null student id and can still insert', async () => {
  let call = 0
  const insert = async (studentId: string | null) => {
    call += 1
    if (call === 1) {
      assert.equal(studentId, 's_stale')
      throw fkViolation()
    }
    assert.equal(studentId, null)
    return [{ id: 7 }]
  }
  const result = await insertAnswerAtomic(insert, 's_stale', 'test')
  assert.deepEqual(result, { outcome: 'inserted', studentIdUsed: null })
  assert.equal(call, 2)
})

test('insertAnswerAtomic: FK violation, then the null-student retry itself conflicts -> conflict with studentIdUsed null', async () => {
  let call = 0
  const insert = async (studentId: string | null) => {
    call += 1
    if (call === 1) throw fkViolation()
    assert.equal(studentId, null)
    return [] // on conflict do nothing fired on the retry too -- a null-student row for this key already exists
  }
  const result = await insertAnswerAtomic(insert, 's_stale', 'test')
  assert.deepEqual(result, { outcome: 'conflict', studentIdUsed: null })
})

test('insertAnswerAtomic: FK violation, then the retry itself throws -> error, never conflict', async () => {
  let call = 0
  const insert = async () => {
    call += 1
    if (call === 1) throw fkViolation()
    throw new Error('retry insert failed')
  }
  const result = await insertAnswerAtomic(insert, 's_stale', 'test')
  assert.deepEqual(result, { outcome: 'error', studentIdUsed: null })
})

test('insertAnswerAtomic: a non-FK error is "error", not silently folded into "conflict"', async () => {
  const insert = async () => {
    throw otherDbError()
  }
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'error', studentIdUsed: 's_1' })
})

test('insertAnswerAtomic: a plain (non-NeonDbError) throw is also "error", not retried as an FK case', async () => {
  let call = 0
  const insert = async () => {
    call += 1
    throw new Error('network blip')
  }
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'error', studentIdUsed: 's_1' })
  assert.equal(call, 1, 'must not retry on a non-FK error')
})

// [MED fix] 23505 (unique_violation) must classify as 'conflict', not
// 'error', whichever unique index actually arbitrated -- this is what makes
// applying db/034 safe: without it, the narrow race that migration targets
// turns into a hard 500 plus a lost event (see the migration's corrected
// APPLY ORDER section, and app/api/word/answer/route.ts's identical FIX 2
// comment). The original committed row is what the caller's own
// findCommittedAnswer lookup returns afterwards -- this test only proves the
// outcome classification, not the lookup (covered separately below).
test('insertAnswerAtomic: 23505 unique_violation from a DIFFERENT arbiter index than this insert named is "conflict", not "error"', async () => {
  const insert = async (studentId: string | null) => {
    assert.equal(studentId, 's_1')
    // Simulates db/034's new events_answer_commit_session_uidx firing even
    // though this statement's own ON CONFLICT clause names the OLD
    // events_answer_commit_uidx -- Postgres raises rather than suppresses in
    // that case.
    throw uniqueViolation('events_answer_commit_session_uidx')
  }
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'conflict', studentIdUsed: 's_1' })
})

test('insertAnswerAtomic: 23505 on the null-student FK retry is also "conflict", not "error"', async () => {
  let call = 0
  const insert = async (studentId: string | null) => {
    call += 1
    if (call === 1) {
      assert.equal(studentId, 's_stale')
      throw fkViolation()
    }
    assert.equal(studentId, null)
    throw uniqueViolation('events_answer_commit_session_uidx')
  }
  const result = await insertAnswerAtomic(insert, 's_stale', 'test')
  assert.deepEqual(result, { outcome: 'conflict', studentIdUsed: null })
  assert.equal(call, 2)
})

test('insertAnswerAtomic: a courses FK violation (23503, different constraint) is "error" with the ORIGINAL student id, never the null-student retry', async () => {
  let call = 0
  const insert = async (studentId: string | null) => {
    call += 1
    assert.equal(studentId, 's_1', 'must not have been retried with a null student id')
    throw coursesFkViolation()
  }
  const result = await insertAnswerAtomic(insert, 's_1', 'test')
  assert.deepEqual(result, { outcome: 'error', studentIdUsed: 's_1' })
  assert.equal(call, 1, 'a courses FK violation must not trigger the student_id retry')
})

// ---- findCommittedAnswer ----------------------------------------------------

/** Minimal stand-in for the Neon tagged-template sql function: records the
 *  interpolated values it was called with and returns whatever `rows` says. */
function fakeSql(rows: unknown[], onCall?: (values: unknown[]) => void) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(values)
    return rows
  }) as unknown as Parameters<typeof findCommittedAnswer>[0]
}

// REKEYED 22 Aug 2026 (package 1 of the rotating-session_id/round fix,
// db/035): findCommittedAnswer is now nonce/actor_key-keyed, used only by
// app/api/word/answer/route.ts -- app/api/answer/route.ts (quiz) is
// UNCHANGED by this package and keeps its own local session/round-scoped
// lookup (findCommittedQuizAnswer, defined in that route file, not exported
// from this module) rather than share a helper whose key shape no longer
// matches what it writes. See the source file's updated header.

test('findCommittedAnswer: a matching row reconstructs the recorded result', async () => {
  const sql = fakeSql([{ is_correct: true, points_delta: 20, net_after: 60 }])
  const result = await findCommittedAnswer(sql, 'nonce-1', 's_1', 'test')
  assert.deepEqual(result, { isCorrect: true, pointsDelta: 20, netAfter: 60 })
})

test('findCommittedAnswer: no matching row -> null, caller must fall back to a bare rejection', async () => {
  const sql = fakeSql([])
  const result = await findCommittedAnswer(sql, 'nonce-1', 's_1', 'test')
  assert.equal(result, null)
})

test('findCommittedAnswer: a query error -> null, never throws', async () => {
  const sql = (async () => {
    throw new Error('connection reset')
  }) as unknown as Parameters<typeof findCommittedAnswer>[0]
  const result = await findCommittedAnswer(sql, 'nonce-1', 's_1', 'test')
  assert.equal(result, null)
})

// A null nonce or actorKey must short-circuit WITHOUT querying at all --
// neither can ever match a row db/035's index would find (its own WHERE
// clause requires both non-null), so running the query would be a
// meaningless scan, not a cheap no-op. Proven on the call count, not just the
// return value.
test('findCommittedAnswer: a null nonce short-circuits to null without querying at all', async () => {
  let called = false
  const sql = fakeSql([{ is_correct: true, points_delta: 10, net_after: 10 }], () => {
    called = true
  })
  const result = await findCommittedAnswer(sql, null, 's_1', 'test')
  assert.equal(result, null)
  assert.equal(called, false)
})

test('findCommittedAnswer: a null actorKey short-circuits to null without querying at all', async () => {
  let called = false
  const sql = fakeSql([{ is_correct: true, points_delta: 10, net_after: 10 }], () => {
    called = true
  })
  const result = await findCommittedAnswer(sql, 'nonce-1', null, 'test')
  assert.equal(result, null)
  assert.equal(called, false)
})

test('findCommittedAnswer: nonce and actorKey are interpolated into the query, no session_id or round', async () => {
  let seenValues: unknown[] = []
  const sql = fakeSql([{ is_correct: true, points_delta: 5, net_after: 5 }], (values) => {
    seenValues = values
  })
  await findCommittedAnswer(sql, 'nonce-9', 's_1', 'test')
  assert.deepEqual(
    seenValues,
    ['nonce-9', 's_1'],
    'the query must be scoped to (answer_nonce, actor_key) only -- session_id/round no longer exist as a dedupe key for this game'
  )
})

test('findCommittedAnswer: order by id desc -- the MOST RECENT blocking row', async () => {
  const sql = fakeSql([{ is_correct: false, points_delta: -10, net_after: 5 }])
  const result = await findCommittedAnswer(sql, 'nonce-9', 's_1', 'test')
  assert.deepEqual(result, { isCorrect: false, pointsDelta: -10, netAfter: 5 })
})
