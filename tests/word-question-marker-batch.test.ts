// Fix 2, 22 Aug 2026 review rework (docs/architecture/answer-scoring-anchor-
// design.md's Rule 1b, "constrain the SUPPLY of markers with an index"). The
// original per-candidate loop in app/api/word/question/route.ts's GET called
// resolveWordTokenAnchor (1 read) for every ranked candidate, and on a fresh
// item additionally insertServeMarker (1 write) then, only on a concurrent
// conflict, a second resolveWordTokenAnchor (1 more read) -- up to 3
// sequential Neon round trips per skipped candidate. Once every item in the
// pool already has a redeemed marker in the current bucket (the ordinary end
// state of an active bucket), a single GET walked the ENTIRE pool that way
// before 409-ing -- a client-triggerable query-amplification / plausible
// function-timeout hole on Neon Hobby.
//
// The fix fetches this bucket's marker state for the WHOLE candidate pool in
// ONE query and filters in memory; the resolve-or-insert race handling for a
// genuinely new item is unchanged. Same testing constraint as the sibling
// files in this package (route files transitively import next/headers and
// cannot be imported under node's native test runner): this proves the fix on
// the route's SOURCE TEXT, the same technique tests/answer-round-dedupe.test.ts
// and tests/word-token-anchor.test.ts already use for this package.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

test('word/question: fetches the whole pool\'s marker state in ONE query before the per-candidate loop', () => {
  const src = read('app/api/word/question/route.ts')

  const loopStart = src.indexOf('for (;;) {')
  assert.ok(loopStart !== -1, 'the per-candidate selection loop must still exist')

  const batchStart = src.indexOf('let markerState')
  assert.ok(batchStart !== -1, 'a batched marker-state map must be built ahead of the loop')
  assert.ok(batchStart < loopStart, 'the batch read must happen BEFORE the per-candidate loop, not inside it')

  const batchQueryStart = src.indexOf('from events s', batchStart)
  assert.ok(batchQueryStart !== -1)
  const batchQueryEnd = src.indexOf('`) as Array<', batchQueryStart)
  assert.ok(batchQueryEnd !== -1)
  const batchBlock = src.slice(batchStart, batchQueryEnd)

  assert.ok(batchBlock.includes("event_type = 'board_token_issued'"), 'must scope to board_token_issued markers')
  assert.ok(batchBlock.includes('game_type = ${WORD_GAME_TYPE}'), 'must scope to this game type')
  assert.ok(batchBlock.includes('student_id = ${student.id}'), 'must scope to this student')
  assert.ok(batchBlock.includes('serve_bucket = ${serveBucket}'), 'must scope to the CURRENT bucket, matching the supply index')
  assert.ok(
    batchBlock.includes('content_item_id = any(${poolForRound.map((r) => r.id)})'),
    'must cover the whole candidate pool in one shot via = any(...), not one row per candidate'
  )
  assert.ok(batchBlock.includes('redeemed'), 'must surface redeemed status per item so the lockout case needs no per-item DB call')
})

test('word/question: a candidate WITH a known live marker is resolved from the batch, not a fresh DB read', () => {
  const src = read('app/api/word/question/route.ts')
  const loopStart = src.indexOf('for (;;) {')
  const loopBody = src.slice(loopStart)

  const existingMarkerIdx = loopBody.indexOf('const existingMarker = markerState.get(candidate.id)')
  assert.ok(existingMarkerIdx !== -1, 'the loop must look the candidate up in the batched map, not call resolveWordTokenAnchor per-candidate')

  // The re-issue branch for a live, non-near-dead marker must not await
  // anything between finding it in markerState and issuing the token --
  // i.e. no resolveWordTokenAnchor call inside the `if (existingMarker)` arm.
  const conflictBranchIdx = loopBody.indexOf("outcome === 'conflict'")
  assert.ok(conflictBranchIdx !== -1, 'the resolve-or-insert conflict branch must still exist, unchanged')
  const knownMarkerArm = loopBody.slice(existingMarkerIdx, conflictBranchIdx)
  assert.equal(
    knownMarkerArm.includes('await resolveWordTokenAnchor'),
    false,
    'a candidate already known from the batch read must never trigger a second per-candidate anchor read'
  )
})

test('word/question: the resolve-or-insert race handling for a genuinely new candidate is unchanged (insertServeMarker + conflict re-read)', () => {
  const src = read('app/api/word/question/route.ts')
  const loopStart = src.indexOf('for (;;) {')
  const loopBody = src.slice(loopStart)

  assert.ok(loopBody.includes('await insertServeMarker(sql'), 'the resolve-or-insert insert must still be attempted for a candidate with no known marker')
  assert.ok(loopBody.includes("outcome === 'inserted'"), 'the winning-insert path must still exist')
  assert.ok(loopBody.includes("outcome === 'conflict'"), 'the conflict path must still exist')
  assert.ok(
    loopBody.includes('const winningAnchor = await resolveWordTokenAnchor(sql'),
    'a conflict must still re-read the anchor to find the winning nonce -- this is the security-relevant half and must stay exactly as it was'
  )
})
