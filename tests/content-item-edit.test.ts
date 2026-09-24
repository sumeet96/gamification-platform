// Static guard on updateContentItem in app/instructor/courses/[id]/actions.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// updateContentItem is a 'use server' action that imports next/cache and
// lib/auth/current-instructor, which pulls in Next internals -- and `npm test`
// is plain `node --test` with no bundler or resolver, so the import fails
// outright. Adding a loader would mean adding test tooling, which AGENTS.md
// forbids. So this asserts on the action's source text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the ownership check actually
// rejects a non-owner at runtime, cannot prove the retire-and-replace insert
// executes correctly against live Neon, and would not catch a rewrite that
// still calls all the right functions but wires their results together wrong.
// It catches exactly the things listed below: the guards being deleted or
// their logic inverted. The real end-to-end check is exercising the review
// queue against a live DB with an item that already has events, which belongs
// in the pre-deploy rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ACTIONS = 'app/instructor/courses/[id]/actions.ts'
const src = readFileSync(ACTIONS, 'utf8')

// Isolate updateContentItem's own body so assertions can't accidentally pass
// by matching retireItem/submitReviews text above it in the same file.
const fnStart = src.indexOf('export async function updateContentItem')
assert.ok(fnStart >= 0, `${ACTIONS} must export updateContentItem`)
const fnSrc = src.slice(fnStart)

test('updateContentItem verifies the instructor owns the course before writing', () => {
  assert.match(fnSrc, /from courses\s+where id = \$\{courseId\}\s+and instructor_id = \$\{instructor\.id\}/,
    `${ACTIONS}: updateContentItem must check courses.instructor_id against the ` +
    `current instructor, the same pattern upload-actions.ts uses, before any write`)
})

test('updateContentItem verifies the instructor owns the item itself, not just the course', () => {
  // courseId and itemId are independently client-supplied -- owning *a*
  // course must not be enough to mutate an item that belongs to a source
  // uploaded by a different instructor. This must be a real join condition on
  // the item lookup, not merely a comment: deleting `uploaded_by` here is the
  // exact regression this test exists to catch.
  assert.match(fnSrc, /join sources s on s\.id = ci\.source_id/,
    `${ACTIONS}: updateContentItem must join content_items to sources on source_id`)
  assert.match(fnSrc, /where ci\.id = \$\{itemId\}[\s\S]{0,240}?s\.uploaded_by = \$\{instructor\.id\}/,
    `${ACTIONS}: the item lookup must filter on s.uploaded_by = instructor.id, the same ` +
    `ownership shape as the ?source= filter in page.tsx -- without it, an instructor can ` +
    `pair their own courseId with another instructor's itemId and rewrite that question`)
  // The ownership-filtered item lookup must run before the events lookup that
  // decides mutate-vs-retire-and-replace, and before either write path.
  const itemLookupIdx = fnSrc.indexOf('join sources s on s.id = ci.source_id')
  const eventsIdx = fnSrc.indexOf('from events')
  const firstWriteIdx = fnSrc.indexOf('update content_items')
  assert.ok(itemLookupIdx >= 0 && itemLookupIdx < eventsIdx && itemLookupIdx < firstWriteIdx,
    `${ACTIONS}: the item ownership check must run before the events lookup and before any write`)
})

test('updateContentItem consults events before deciding whether to mutate', () => {
  assert.match(fnSrc, /from events\s+where content_item_id = \$\{itemId\}/,
    `${ACTIONS}: updateContentItem must query events by content_item_id to decide ` +
    `the mutate-vs-retire-and-replace path -- deciding any other way risks silently ` +
    `rewriting what an already-answered event means`)
})

test('an item with events can never be rewritten in place -- the guard is inside the write', () => {
  // The race this closes: an events lookup followed by a separate UPDATE is
  // two round-trips, and a student's answer committing in between means the
  // item gets rewritten anyway, silently changing what that event means.
  // Putting `not exists` in the UPDATE's own WHERE makes the timing
  // irrelevant. Ability to fail: delete the guard from either branch and the
  // corresponding assertion below stops matching.
  assert.match(fnSrc,
    /update content_items(?: ci)?\s+set stem[\s\S]{0,900}?not exists \(select 1 from events where content_item_id = \$\{itemId\}\)/,
    `${ACTIONS}: the MCQ in-place UPDATE must carry the not-exists events guard in its own WHERE`)
  assert.match(fnSrc,
    /update content_items(?: ci)?\s+set term[\s\S]{0,900}?not exists \(select 1 from events where content_item_id = \$\{itemId\}\)/,
    `${ACTIONS}: the term in-place UPDATE must carry the not-exists events guard in its own WHERE`)
})

test('retire-and-replace is a single statement, so it cannot half-apply', () => {
  // Two separate sql`` calls would let the retire commit and the insert fail,
  // leaving the question retired with no live replacement -- gone from the
  // queue and from every `retired_at is null` serving query, while the
  // instructor is told the update failed.
  assert.match(fnSrc, /with retired as \(\s*update content_items(?: ci)?\s+set retired_at = now\(\), retired_reason = 'corrected'/,
    `${ACTIONS}: the retire must be a CTE of the same statement as the replacement insert`)
  const cteIdx = fnSrc.indexOf('with retired as (')
  const insertIdx = fnSrc.indexOf('insert into content_items')
  assert.ok(cteIdx >= 0 && insertIdx > cteIdx,
    `${ACTIONS}: the replacement insert must sit inside the retire CTE's statement`)
  assert.match(fnSrc, /from retired/,
    `${ACTIONS}: the replacement insert must select from the retire CTE, so zero retired rows inserts nothing`)
})

test('updateContentItem requires a non-active candidate release in every write path', () => {
  assert.match(fnSrc, /releaseId: string/,
    `${ACTIONS}: updateContentItem must receive an explicit candidate release id`)

  for (const write of ['set stem', 'set term', "retired_reason = 'corrected'"]) {
    const writeIdx = write === "retired_reason = 'corrected'"
      ? fnSrc.indexOf('with retired as (')
      : fnSrc.indexOf(write)
    assert.ok(writeIdx >= 0, `${ACTIONS}: expected ${write} write path`)
    const writeSrc = fnSrc.slice(writeIdx, writeIdx + 1400)
    assert.match(writeSrc, /ci\.content_release_id = \$\{releaseId\}/,
      `${ACTIONS}: ${write} must bind its target item to the requested release in the write statement`)
    assert.match(writeSrc, /r\.status in \('candidate', 'generating', 'review', 'ready'\)/,
      `${ACTIONS}: ${write} must allow only mutable candidate-stage releases`)
    assert.match(writeSrc, /c\.active_content_release_id is distinct from r\.id/,
      `${ACTIONS}: ${write} must reject the course's active release in the same statement`)
    assert.match(writeSrc, /c\.instructor_id = \$\{instructor\.id\}/,
      `${ACTIONS}: ${write} must prove course ownership in the same statement`)
  }
})

test('corrected replacements stay attached to their candidate release', () => {
  const sqlSrc = fnSrc.slice(fnSrc.indexOf('const inserted ='))
  assert.match(sqlSrc, /returning ci\.source_id, ci\.content_release_id/,
    `${ACTIONS}: the retire CTE must retain the old candidate release id`)
  assert.match(sqlSrc, /\(id, source_id, content_release_id, subject/,
    `${ACTIONS}: the replacement insert must restore content_release_id`)
})

test('the replacement carries calibration and provenance forward, but not observed facility', () => {
  const sqlSrc = fnSrc.slice(fnSrc.indexOf('const inserted ='))

  assert.match(sqlSrc, /'mcq'/, `${ACTIONS}: the mcq replacement must write kind = 'mcq'`)
  assert.match(sqlSrc, /'term_definition'/, `${ACTIONS}: the term replacement must write kind = 'term_definition'`)

  // Dropping any of these silently uncalibrates a calibrated item, and
  // scripts/calibrate-difficulty.mjs skips items with no source_excerpt, so a
  // lost source_excerpt makes the replacement permanently uncalibratable.
  for (const col of ['source_id', 'source_excerpt', 'difficulty', 'simulated_p', 'simulated_n',
                     'simulator_model', 'simulator_method', 'generator_model', 'recipe', 'cognitive_level']) {
    assert.ok(sqlSrc.includes(col),
      `${ACTIONS}: the replacement insert must carry ${col} forward from the retired row`)
  }

  // The inverse: observed facility must NOT be copied. Every event stays
  // attached to the old id, so a replacement carrying these would claim
  // p_responses = N while owning zero responses -- and that facility was
  // measured against the wording the correction just changed.
  assert.ok(!sqlSrc.includes('empirical_p'),
    `${ACTIONS}: empirical_p must not be carried to the replacement -- it is observed facility ` +
    `backed by events that still point at the OLD item id`)
  assert.ok(!sqlSrc.includes('p_responses'),
    `${ACTIONS}: p_responses must not be carried to the replacement -- the new row owns no responses`)
})

test('the MCQ answer index is bounds-checked against the submitted options, not trusted from the client', () => {
  assert.match(fnSrc, /fields\.answer\s*<\s*0/,
    `${ACTIONS}: must reject a negative answer index`)
  assert.match(fnSrc, /fields\.answer\s*>=\s*options\.length/,
    `${ACTIONS}: must reject an answer index outside the submitted options array`)
  assert.match(fnSrc, /Number\.isInteger\(fields\.answer\)/,
    `${ACTIONS}: must reject a non-integer answer index`)
})

test('MCQ options are bounds-checked to between 2 and 6 non-empty entries', () => {
  assert.match(fnSrc, /options\.length < 2/, `${ACTIONS}: must reject fewer than 2 options`)
  assert.match(fnSrc, /options\.length > 6/, `${ACTIONS}: must reject more than 6 options`)
})

test('updateContentItem returns the {success, error} shape, not a thrown error', () => {
  assert.match(fnSrc, /return \{ success: false, error:/,
    `${ACTIONS}: updateContentItem must follow actions.ts's {success, error} convention, ` +
    `not upload-actions.ts's throw convention`)
})
