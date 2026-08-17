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

// --- editDraftGroup ("Edit Connections draft groups") --------------------------------------------
// Same source-text convention as above, for the same reason: this is a 'use server' file that
// imports lib/db/client and lib/auth/current-instructor, which pull in Next internals that plain
// `node --test` cannot resolve. These tests cannot prove the guards actually reject a live
// cross-course id or an attached group at runtime against Neon -- only that the exact guard
// clauses are present, in the right order, in the source. The real end-to-end check is the
// browser walkthrough against course 8, which belongs to the acceptance test, not here.

function editDraftGroupSrc() {
  const fnStart = src.indexOf('export async function editDraftGroup')
  assert.ok(fnStart >= 0, `${ACTIONS} must export editDraftGroup`)
  return src.slice(fnStart)
}

test('editDraftGroup exists and rejects an unauthenticated caller', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /return \{ success: false, error: 'Unauthorized' \}/,
    `${ACTIONS}: editDraftGroup must reject an unauthenticated caller`)
})

test('editDraftGroup checks course ownership before resolving the group', () => {
  const fnSrc = editDraftGroupSrc()
  const ownershipIdx = fnSrc.search(/where id = \$\{courseId\} and instructor_id = \$\{instructor\.id\}/)
  const groupLookupIdx = fnSrc.indexOf('from connection_groups cg')
  assert.ok(ownershipIdx >= 0, `${ACTIONS}: editDraftGroup must check course ownership`)
  assert.ok(groupLookupIdx >= 0, `${ACTIONS}: editDraftGroup must resolve the target group`)
  assert.ok(ownershipIdx < groupLookupIdx,
    `${ACTIONS}: editDraftGroup must check course ownership before touching connection_groups`)
})

test('editDraftGroup refuses to edit a group already linked to a board (the destructive case)', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc,
    /not exists \(select 1 from connection_board_groups bg where bg\.group_id = cg\.id\)/,
    `${ACTIONS}: editDraftGroup must copy retireDraftGroup's unlinked-only guard -- editing a ` +
    `group already attached to a board would change the tiles of a board students may have ` +
    `already played`)
  // The guard must gate the SELECT that resolves the group, not merely appear somewhere in the
  // function -- otherwise a group could be read as editable before this check runs.
  const groupSelectIdx = fnSrc.indexOf('from connection_groups cg')
  const guardIdx = fnSrc.indexOf('not exists (select 1 from connection_board_groups bg')
  const nextStatementIdx = fnSrc.indexOf('if (!group)')
  assert.ok(groupSelectIdx >= 0 && guardIdx >= 0 && nextStatementIdx >= 0)
  assert.ok(groupSelectIdx < guardIdx && guardIdx < nextStatementIdx,
    `${ACTIONS}: the unlinked-only guard must be part of the group-resolving query itself`)
})

test('editDraftGroup requires exactly 4 distinct member ids when members are being changed', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /memberIds\.length !== 4/,
    `${ACTIONS}: editDraftGroup must reject a member-id set that isn't exactly 4 distinct ids`)
})

test('editDraftGroup re-resolves every member against the DB, scoped to this course/subject', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /kind = 'term_definition'/,
    `${ACTIONS}: editDraftGroup must only accept live term_definition rows as members`)
  assert.match(fnSrc, /s\.course_id = \$\{courseId\} or \(s\.course_id is null and ci\.subject = \$\{subject\}\)/,
    `${ACTIONS}: editDraftGroup must scope member resolution to this course (or subject-matched ` +
    `course-id-less rows), same as the candidate query in connections/page.tsx`)
  assert.match(fnSrc, /memberRows\.length !== 4/,
    `${ACTIONS}: editDraftGroup must reject when a claimed member id doesn't resolve in this scope`)
})

test('editDraftGroup rejects members that share the same tile text', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /termKeys\.size !== 4/,
    `${ACTIONS}: editDraftGroup must reject 4 member ids whose terms are not 4 distinct strings`)
})

test('editDraftGroup reuses computeDraftGroupId rather than reimplementing the hash', () => {
  assert.match(src, /import \{ computeDraftGroupId \} from '@\/scripts\/lib\/connections-propose\.mjs'/,
    `${ACTIONS}: must import the existing hash helper, not reimplement it`)
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /computeDraftGroupId\(subject, sortedIds\)/,
    `${ACTIONS}: editDraftGroup must derive the new id from computeDraftGroupId`)
})

test('editDraftGroup merges into an existing live group with the same recomputed id, instead of duplicating it', () => {
  const fnSrc = editDraftGroupSrc()
  const collisionIdx = fnSrc.search(/select id from connection_groups where id = \$\{newId\} and retired_at is null/)
  assert.ok(collisionIdx >= 0,
    `${ACTIONS}: editDraftGroup must check whether the recomputed id already exists as a live group`)
  const mergeBlock = fnSrc.slice(collisionIdx, collisionIdx + 400)
  assert.match(mergeBlock, /retired_reason = 'superseded'/,
    `${ACTIONS}: on collision, editDraftGroup must retire the edited group as 'superseded'`)
  assert.match(mergeBlock, /return \{ success: true, mergedInto: existingLive\.id \}/,
    `${ACTIONS}: on collision, editDraftGroup must report mergedInto rather than silently ` +
    `inserting a second row for the same member set (there is no UNIQUE constraint on member sets)`)
})

test('editDraftGroup retires the old group and inserts the new one in a single transaction', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /sql\.transaction\(\[/,
    `${ACTIONS}: editDraftGroup's retire-and-replace must be one transaction, matching ` +
    `formConnectionsBoard's own sql.transaction usage above it`)
  const txIdx = fnSrc.indexOf('sql.transaction([')
  const txBlock = fnSrc.slice(txIdx, txIdx + 900)
  assert.match(txBlock, /retired_reason = 'superseded'/,
    `${ACTIONS}: the transaction must retire the old group as 'superseded'`)
  assert.match(txBlock, /insert into connection_groups/,
    `${ACTIONS}: the transaction must insert the new group row`)
  assert.match(txBlock, /insert into connection_group_members/,
    `${ACTIONS}: the transaction must insert the new group's 4 members`)
})

test('editDraftGroup revalidates the connections page', () => {
  const fnSrc = editDraftGroupSrc()
  assert.match(fnSrc, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}\/connections`\)/,
    `${ACTIONS}: editDraftGroup must revalidatePath the connections page after a write`)
})
