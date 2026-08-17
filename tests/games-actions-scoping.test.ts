// Static guard on rebuildGames' ownership check and 409 handling in
// app/instructor/courses/[id]/games-actions.ts.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// games-actions.ts is a 'use server' action file that imports lib/db/client
// and lib/auth/current-instructor, which pull in Next internals -- `npm test`
// is plain `node --test` with no bundler or resolver, so importing it fails
// outright. Adding a loader would mean adding test tooling, which AGENTS.md
// forbids. Same precedent as tests/instructor-review-scoping.test.ts and
// tests/signup-route-invite-gate.test.ts: assert on source text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove the ownership query actually
// rejects another instructor's source or course at runtime against live
// Neon, and would not catch a rewrite that keeps these exact strings but
// wires the SQL together wrong (e.g. joining sources to the wrong course
// column). It catches exactly the things listed below: the ownership check
// being deleted or weakened, or the 409 case being folded into the generic
// failure branch. The real end-to-end check is triggering a rebuild as two
// different instructors against a live DB, which belongs in the pre-deploy
// rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ACTIONS = 'app/instructor/courses/[id]/games-actions.ts'
const src = readFileSync(ACTIONS, 'utf8')

test('rebuildGames exists and returns the {success, error} convention', () => {
  assert.match(src, /export async function rebuildGames\s*\(/,
    `${ACTIONS} must export rebuildGames`)
  assert.match(src, /return \{ success: false, error: 'Unauthorized' \}/,
    `${ACTIONS}: rebuildGames must reject an unauthenticated caller`)
})

test('the ownership check runs before any write, and checks both the course and the source', () => {
  const fnStart = src.indexOf('export async function rebuildGames')
  assert.ok(fnStart >= 0)
  const fnSrc = src.slice(fnStart)

  const ownershipIdx = fnSrc.search(/join courses c on c\.id = s\.course_id/)
  const firstUpdateIdx = fnSrc.indexOf('update sources')
  assert.ok(ownershipIdx >= 0, `${ACTIONS}: rebuildGames must join sources to courses to check ownership`)
  assert.ok(firstUpdateIdx >= 0, `${ACTIONS}: rebuildGames must write games_status`)
  assert.ok(ownershipIdx < firstUpdateIdx,
    `${ACTIONS}: the ownership check must run before the first write to sources -- ` +
    `an instructor must not be able to trigger builds for a course or source they do not own`)

  // Both halves required: course ownership (c.instructor_id) is not sufficient on its own --
  // it does not prove THIS source belongs to THIS course -- and source ownership
  // (s.uploaded_by) alone does not prove the caller owns the course_id argument either.
  assert.match(fnSrc, /c\.instructor_id = \$\{instructor\.id\}/,
    `${ACTIONS}: rebuildGames must check course ownership via courses.instructor_id`)
  assert.match(fnSrc, /s\.uploaded_by = \$\{instructor\.id\}/,
    `${ACTIONS}: rebuildGames must check source ownership via sources.uploaded_by`)
  assert.match(fnSrc, /c\.id = \$\{courseId\}/,
    `${ACTIONS}: rebuildGames must scope the join to the passed-in courseId`)
  assert.match(fnSrc, /if \(!source\) return \{ success: false, error: 'Forbidden' \}/,
    `${ACTIONS}: rebuildGames must reject when the ownership lookup returns no row`)
})

test('the claim write never stomps a build already in progress', () => {
  assert.match(src, /games_status is distinct from 'building'/,
    `${ACTIONS}: the pending-write guard must not overwrite a source whose games_status is 'building'`)
})

test('a 409 from POST /boards is handled as success, not surfaced as a failure', () => {
  const fnStart = src.indexOf('export async function rebuildGames')
  const fnSrc = src.slice(fnStart)
  const conflictIdx = fnSrc.indexOf("res.status === 409")
  assert.ok(conflictIdx >= 0, `${ACTIONS}: rebuildGames must check for a 409 response from /boards`)
  const conflictBlock = fnSrc.slice(conflictIdx, conflictIdx + 200)
  assert.match(conflictBlock, /return \{ success: true/,
    `${ACTIONS}: a 409 (build already running) must return success: true, not an error -- ` +
    `it means another build is already in flight, which is not a failure to show as one`)
})

test('/boards is derived from CONTENTPROCESSOR_URL, never hardcoded to a host', () => {
  assert.match(src, /process\.env\.CONTENTPROCESSOR_URL/,
    `${ACTIONS}: must read CONTENTPROCESSOR_URL, same as upload-actions.ts`)
  assert.match(src, /replace\(\/\\\/process\$\/, '\/boards'\)/,
    `${ACTIONS}: must derive the /boards sibling route from the /process URL by replacement, ` +
    `not by constructing a new host`)
})

test('rebuildGames revalidates the course page', () => {
  const fnStart = src.indexOf('export async function rebuildGames')
  const fnSrc = src.slice(fnStart)
  assert.match(fnSrc, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}`\)/,
    `${ACTIONS}: rebuildGames must revalidatePath the course page after a status write`)
})
