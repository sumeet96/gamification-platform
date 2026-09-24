// Static guard on the instructor review queue's scoping in
// app/instructor/courses/[id]/page.tsx and app/instructor/courses/[id]/actions.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// page.tsx is a server component and actions.ts's writes are 'use server'
// actions -- both import next/navigation, next/cache, and
// lib/auth/current-instructor, which pull in Next internals, and `npm test`
// is plain `node --test` with no bundler or resolver, so importing either
// module fails outright. Adding a loader would mean adding test tooling,
// which AGENTS.md forbids. So this asserts on source text instead, same
// precedent as tests/content-item-edit.test.ts.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the scoping join actually
// excludes another instructor's or another course's items at runtime against
// live Neon, and would not catch a rewrite that keeps these exact strings but
// wires the SQL together wrong (e.g. joining on the wrong id). It catches
// exactly the things listed below: the scoping conditions being deleted, or
// unapproveItems' guards being weakened. The real end-to-end check is
// exercising the queue as two different instructors against a live DB, which
// belongs in the pre-deploy rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const PAGE = 'app/instructor/courses/[id]/page.tsx'
const ACTIONS = 'app/instructor/courses/[id]/actions.ts'
const pageSrc = readFileSync(PAGE, 'utf8')
const actionsSrc = readFileSync(ACTIONS, 'utf8')

test('the pending queue is scoped by both sources.uploaded_by and sources.course_id', () => {
  // Before this join, page.tsx:31-37 filtered only on
  // `retired_at is null and reviewed_at is null` -- no instructor and no
  // course filter, so every instructor saw and could approve/reject every
  // other instructor's items. Both conditions must be present, on both the
  // filtered-by-?source= and unfiltered branches, or the hole reopens on
  // whichever branch loses it.
  const occurrences = pageSrc.match(/s\.uploaded_by = \$\{instructor\.id\} and s\.course_id = \$\{courseId\}/g) ?? []
  assert.ok(occurrences.length >= 2,
    `${PAGE}: expected the "s.uploaded_by = \${instructor.id} and s.course_id = \${courseId}" scope ` +
    `on both the ?source=-filtered and unfiltered pending-queue branches, found ${occurrences.length}`)
  assert.match(pageSrc, /join sources s on s\.id = ci\.source_id/,
    `${PAGE}: the pending queue must join content_items to sources on source_id`)
})

test('the ?source= filter composes with the instructor+course scope, not instead of it', () => {
  // A tampered/stale `?source=` link must never widen the queue back out --
  // ci.source_id = ${filterSource.id} must sit alongside the uploaded_by/
  // course_id scope in the same WHERE, not replace it.
  assert.match(pageSrc,
    /s\.uploaded_by = \$\{instructor\.id\} and s\.course_id = \$\{courseId\}\s*\n\s*and ci\.source_id = \$\{filterSource\.id\}/,
    `${PAGE}: the ?source=-filtered branch must AND ci.source_id onto the instructor+course scope`)
})

test('the stats query is scoped by both sources.uploaded_by and sources.course_id', () => {
  const statsIdx = pageSrc.indexOf('const [stats] = await sql')
  assert.ok(statsIdx >= 0, `${PAGE}: must export a stats query`)
  const statsSrc = pageSrc.slice(statsIdx, statsIdx + 400)
  assert.match(statsSrc, /join sources s on s\.id = ci\.source_id/,
    `${PAGE}: the stats query must join content_items to sources on source_id`)
  assert.match(statsSrc, /s\.uploaded_by = \$\{instructor\.id\} and s\.course_id = \$\{courseId\}/,
    `${PAGE}: the stats query must be scoped by the same instructor+course join as the queue -- ` +
    `otherwise the "Approved" count leaks other instructors' and other courses' items`)
})

test('unapproveItems is scoped by both sources.uploaded_by and sources.course_id', () => {
  const fnStart = actionsSrc.indexOf('export async function unapproveItems')
  assert.ok(fnStart >= 0, `${ACTIONS} must export unapproveItems`)
  const fnSrc = actionsSrc.slice(fnStart)
  assert.match(fnSrc, /from sources s/,
    `${ACTIONS}: unapproveItems must join content_items to sources`)
  assert.match(fnSrc, /s\.uploaded_by = \$\{instructor\.id\}/,
    `${ACTIONS}: unapproveItems must filter on sources.uploaded_by = instructor.id -- without it, ` +
    `any instructor could send any other instructor's item back to pending by id alone`)
  assert.match(fnSrc, /s\.course_id = \$\{courseId\}/,
    `${ACTIONS}: unapproveItems must filter on sources.course_id = courseId`)
})

test('unapproveItems never resurrects a retired item', () => {
  const fnStart = actionsSrc.indexOf('export async function unapproveItems')
  const fnSrc = actionsSrc.slice(fnStart)
  assert.match(fnSrc, /ci\.retired_at is null/,
    `${ACTIONS}: unapproveItems must require retired_at is null -- a retired item must stay retired ` +
    `regardless of its reviewed_at, and this must not be the path that undoes a retirement`)
})

test('unapproveItems sets reviewed_at back to null', () => {
  const fnStart = actionsSrc.indexOf('export async function unapproveItems')
  const fnSrc = actionsSrc.slice(fnStart)
  assert.match(fnSrc, /set reviewed_at = null/,
    `${ACTIONS}: unapproveItems must set reviewed_at = null -- that's what moves an item back into ` +
    `the "reviewed_at is null" pending queue`)
})

test('unapproveItems follows the {success, error} convention, not a thrown error', () => {
  const fnStart = actionsSrc.indexOf('export async function unapproveItems')
  const fnEnd = actionsSrc.indexOf('\nexport ', fnStart + 1)
  const fnSrc = actionsSrc.slice(fnStart, fnEnd === -1 ? undefined : fnEnd)
  assert.match(fnSrc, /return \{ success: false, error:/,
    `${ACTIONS}: unapproveItems must return {success: false, error} on failure, matching the other ` +
    `actions in this file (upload-actions.ts throws instead -- that convention doesn't apply here)`)
  assert.match(fnSrc, /return \{ success: true \}/,
    `${ACTIONS}: unapproveItems must return {success: true} on success`)
})

test('unapproveItems revalidates the course page after a successful write', () => {
  const fnStart = actionsSrc.indexOf('export async function unapproveItems')
  const fnSrc = actionsSrc.slice(fnStart)
  assert.match(fnSrc, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}`\)/,
    `${ACTIONS}: unapproveItems must revalidatePath the course page, same as submitReviews, so the ` +
    `pending and approved lists reflect the change without a manual reload`)
})

test('retireItem and submitReviews are also scoped by sources.uploaded_by and sources.course_id', () => {
  const retireStart = actionsSrc.indexOf('export async function retireItem')
  const submitStart = actionsSrc.indexOf('export async function submitReviews')
  assert.ok(retireStart >= 0 && submitStart >= 0, `${ACTIONS} must export retireItem and submitReviews`)
  const retireSrc = actionsSrc.slice(retireStart, submitStart)
  const submitSrc = actionsSrc.slice(submitStart, actionsSrc.indexOf('export type ContentItemEditFields'))

  assert.match(retireSrc, /s\.uploaded_by = \$\{instructor\.id\}\s*\n\s*and s\.course_id = \$\{courseId\}/,
    `${ACTIONS}: retireItem must be scoped by sources.uploaded_by and sources.course_id`)

  const submitScopeOccurrences = submitSrc.match(/s\.uploaded_by = \$\{instructor\.id\}\s*\n\s*and s\.course_id = \$\{courseId\}/g) ?? []
  assert.ok(submitScopeOccurrences.length >= 2,
    `${ACTIONS}: submitReviews must scope both the approval and rejection branches by ` +
    `sources.uploaded_by and sources.course_id, found ${submitScopeOccurrences.length}`)
})

test('review mutations require a candidate release and reject the active release in their write statements', () => {
  for (const name of ['retireItem', 'submitReviews', 'unapproveItems']) {
    const fnStart = actionsSrc.indexOf(`export async function ${name}`)
    const nextFn = actionsSrc.indexOf('\nexport ', fnStart + 1)
    const fnSrc = actionsSrc.slice(fnStart, nextFn === -1 ? undefined : nextFn)

    assert.ok(fnStart >= 0, `${ACTIONS}: must export ${name}`)
    assert.match(fnSrc, /releaseId: string/,
      `${ACTIONS}: ${name} must require an explicit candidate release id`)
    assert.match(fnSrc, /ci\.content_release_id = \$\{releaseId\}/,
      `${ACTIONS}: ${name} must bind each mutated item to that release`)
    assert.match(fnSrc, /r\.status in \('candidate', 'generating', 'review', 'ready'\)/,
      `${ACTIONS}: ${name} must only mutate a candidate-stage release`)
    assert.match(fnSrc, /c\.active_content_release_id is distinct from r\.id/,
      `${ACTIONS}: ${name} must exclude the active release in the mutation statement`)
    assert.match(fnSrc, /c\.id = r\.course_id[\s\S]{0,180}?c\.instructor_id = \$\{instructor\.id\}/,
      `${ACTIONS}: ${name} must prove the release course belongs to the current instructor`)
  }
})

test('the page refuses explicit active or retired release selection and only mounts review actions for a candidate', () => {
  assert.match(pageSrc, /const isReviewableCandidateRelease[\s\S]{0,220}?release\.id !== releaseOverview\.activeReleaseId/,
    `${PAGE}: explicit review selection must exclude the current active release`)
  assert.match(pageSrc, /\['review', 'ready', 'generating', 'candidate'\]\.includes\(release\.status\)/,
    `${PAGE}: explicit review selection must allow only mutable candidate-stage releases`)
  assert.match(pageSrc, /release\.id === releaseRequested && isReviewableCandidateRelease\(release\)/,
    `${PAGE}: ?release must be validated with the active-release exclusion before it selects a queue`)
  assert.match(pageSrc, /\{selectedReviewReleaseId \? \([\s\S]{0,380}?releaseId=\{selectedReviewReleaseId\}/,
    `${PAGE}: review actions must only mount when a validated candidate release id exists`)
})
