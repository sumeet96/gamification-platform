// Source-text guards for retired legacy board actions and release-scoped authoring.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ACTIONS = 'app/instructor/courses/[id]/games-actions.ts'
const src = readFileSync(ACTIONS, 'utf8')

test('legacy source-wide board actions cannot build across selected releases', () => {
  const retired = src.slice(src.indexOf('export async function rebuildGames'),
    src.indexOf('// --- Connections board formation'))
  assert.match(retired, /export async function rebuildGames\s*\(/)
  assert.match(retired, /export async function recomposeBoards\s*\(/)
  assert.equal((retired.match(/Use a selected content release to build boards/g) ?? []).length, 2)
  assert.doesNotMatch(retired, /update sources|fetch\(|sql`/)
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
  assert.match(fnSrc, /s\.course_id = \$\{courseId\} and ci\.content_release_id = \$\{releaseId\}/,
    `${ACTIONS}: editDraftGroup must scope members to this course and release`)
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
  const collisionIdx = fnSrc.search(/select id from connection_groups where id = \$\{newId\} and content_release_id = \$\{releaseId\} and retired_at is null/)
  assert.ok(collisionIdx >= 0,
    `${ACTIONS}: editDraftGroup must check whether the recomputed id already exists as a live group`)
  const mergeBlock = fnSrc.slice(collisionIdx, collisionIdx + 600)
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
