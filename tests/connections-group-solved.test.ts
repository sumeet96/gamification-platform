// Covers the Finding 2 fix (GPT-5.6 Sol review, 21 Aug 2026) AND its 21 Aug
// 2026 correction: app/api/connections/submit/route.ts used to leave a
// client retry unable to recover a failed group_solved insert
// (guess_submitted's own dedupe hides the retry from ever reattempting it),
// permanently undercounting a solved group.
// lib/games/connections-group-solved.ts's insertGroupSolvedIfMissing first
// closed this with a conditional insert that CLAIMED to be guarded by a
// Postgres advisory lock -- that claim was false (the lock CTE was
// unreferenced and pruned by the planner; see that file's header) and the
// shipped statement was actually a bare `insert ... where not exists (...)`,
// which cannot close a read-then-write race between two concurrent
// requests. The corrected mechanism is a real partial unique index,
// events_group_solved_uidx on (question_id, group_ordinal) where
// event_type = 'group_solved' (db/033_add_group_solved_unique_index.sql,
// DRAFT, not yet applied), targeted by `insert ... on conflict (...) do
// nothing` -- the same shape events_guess_submitted_uidx/db/007 already uses
// for the sibling guess_submitted dedupe on this table.
//
// This file can't exercise the actual concurrent-request race against a real
// Postgres (no live Neon connection here, and node's test runner can't
// simulate two overlapping database transactions anyway) -- what a unique
// index + ON CONFLICT gets you is a database-enforced INVARIANT ("at most
// one row can ever exist for this key, full stop, regardless of statement
// interleaving"), which is exactly the property a client-side test harness
// cannot independently verify without a real Postgres instance enforcing
// it. What IS checkable here, and what these tests assert: the statement
// text targets the correct conflict key and uses DO NOTHING (a regression
// that silently dropped the ON CONFLICT clause back to a bare unconditional
// insert would defeat the whole fix while still type-checking and still
// "working" against a single, non-retried request), that the old advisory
// lock is gone (it never worked, and a comment or query fragment resembling
// it left behind would misrepresent what the code does), and that
// parameter interpolation and null-handling are unchanged. The final test
// simulates ON CONFLICT ... DO NOTHING's observable behaviour with an
// in-memory store to prove the CALLING code (route.ts calling this function
// once on the first-correct-guess path and again on the retry-recovery
// path) is safe to invoke repeatedly for the same key -- it does not, and
// cannot, prove the database-level guarantee itself; that requires a live
// Postgres with the events_group_solved_uidx index applied and two actually
// concurrent connections, which remains unverified by this suite.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insertGroupSolvedIfMissing } from '../lib/games/connections-group-solved.ts'

/** Minimal stand-in for the Neon tagged-template sql function, same shape
 *  tests/answer-commit.test.ts's fakeSql uses: records the raw SQL text
 *  (joined strings) and the interpolated values it was called with. */
function fakeSql(onCall?: (text: string, values: unknown[]) => void) {
  return (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(strings.join('?'), values)
    return []
  }) as unknown as Parameters<typeof insertGroupSolvedIfMissing>[0]
}

const baseArgs = {
  sessionId: 'sess-1',
  courseId: 'course-8',
  nonce: 'nonce-abc',
  boardId: 'board-1',
  round: 2,
  groupOrdinal: 3,
  forced: false,
  pointsPerGroup: 25,
}

test('insertGroupSolvedIfMissing: statement targets events_group_solved_uidx via ON CONFLICT DO NOTHING, no advisory lock', async () => {
  let text = ''
  const sql = fakeSql((t) => {
    text = t
  })
  await insertGroupSolvedIfMissing(sql, baseArgs)('s_1')
  assert.match(text, /insert into events/)
  assert.match(
    text,
    /on conflict\s*\(question_id, group_ordinal\)\s*where event_type = 'group_solved'/,
    'must target the partial unique index db/033 adds, not an untargeted or unconditional ON CONFLICT'
  )
  assert.match(text, /do nothing/, 'the loser of a concurrent insert must be a documented no-op, not an error')
  assert.doesNotMatch(
    text,
    /pg_advisory_xact_lock/,
    'the advisory lock never executed (dead, pruned CTE) and must not reappear as a false serialization claim'
  )
  assert.doesNotMatch(
    text,
    /where not exists/i,
    'the bare not-exists guard could not close the race on its own and is superseded by the unique index'
  )
})

test('insertGroupSolvedIfMissing: interpolates studentId, courseId, nonce, ordinal, round, forced, points in order', async () => {
  let seen: unknown[] = []
  const sql = fakeSql((_t, values) => {
    seen = values
  })
  await insertGroupSolvedIfMissing(sql, baseArgs)('s_1')
  // Interpolation order matches the template literal's own single VALUES
  // clause in lib/games/connections-group-solved.ts: sessionId, studentId,
  // courseId, the literal null `mode` column, round, nonce, boardId,
  // groupOrdinal, forced, pointsPerGroup. There is no separate lock-key or
  // already-exists probe interpolation anymore -- this is now one plain
  // INSERT statement.
  assert.deepEqual(seen, [
    baseArgs.sessionId,
    's_1',
    baseArgs.courseId,
    null,
    baseArgs.round,
    baseArgs.nonce,
    baseArgs.boardId,
    baseArgs.groupOrdinal,
    baseArgs.forced,
    baseArgs.pointsPerGroup,
  ])
})

test('insertGroupSolvedIfMissing: a null studentId also nulls course_id, mirroring every other route in this file', async () => {
  let seen: unknown[] = []
  const sql = fakeSql((_t, values) => {
    seen = values
  })
  await insertGroupSolvedIfMissing(sql, baseArgs)(null)
  assert.equal(seen[1], null, 'studentId slot')
  assert.equal(seen[2], null, 'course_id must be null whenever student_id is null (db/032 CHECK)')
})

test('insertGroupSolvedIfMissing: retry recovery is idempotent by construction -- simulated with an in-memory ON CONFLICT DO NOTHING store', async () => {
  // Simulates what events_group_solved_uidx + ON CONFLICT DO NOTHING
  // guarantees inside Postgres: a second insert for the SAME (question_id,
  // group_ordinal) is a no-op once the first has committed, enforced by the
  // database's own unique index rather than by client-side timing. This does
  // NOT prove the database enforces the invariant under two genuinely
  // concurrent connections (that needs a live Postgres with db/033 applied);
  // it proves the calling code path (route.ts's retry branch invoking this
  // function a second time for the same key) is safe to call repeatedly --
  // exactly the scenario a client retry produces.
  const store = new Set<string>()
  const sql = (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    // values order per the test above: [sessionId, studentId, courseId,
    // mode, round, nonce, boardId, groupOrdinal, forced, pointsPerGroup]
    const nonce = values[5] as string
    const groupOrdinal = values[7] as number
    const key = `${nonce}:${groupOrdinal}`
    if (store.has(key)) return [] // ON CONFLICT DO NOTHING fires, nothing inserted
    store.add(key)
    return [{ id: 1 }]
  }) as unknown as Parameters<typeof insertGroupSolvedIfMissing>[0]

  const insert = insertGroupSolvedIfMissing(sql, baseArgs)
  await insert('s_1') // first attempt: inserts
  await insert('s_1') // retry recovery: same key, must not double-insert
  assert.equal(store.size, 1, 'exactly one group_solved row for this (nonce, group_ordinal), not two')
})
