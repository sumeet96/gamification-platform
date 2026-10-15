import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (relPath: string) => readFileSync(path.join(root, relPath), 'utf8').replace(/\r\n/g, '\n')

const migration = read('db/059_performance_and_release_lifecycle.sql')
const repairMigration = read('db/060_release_archive_safety.sql')
const schema = read('db/schema.sql')
const releasesTs = read('lib/content/releases.ts')
const actionsTs = read('app/instructor/courses/[id]/release-actions.ts')
const managerTs = read('app/instructor/courses/[id]/release-manager.tsx')

function functionSql(source: string, name: string) {
  const block = source.match(new RegExp(`create or replace function ${name}\\([\\s\\S]*?\\n\\$\\$;`, 'i'))?.[0]
  assert.ok(block, `${name} must be defined`)
  return block
}

test('migration 059 is additive and retains releases instead of defining a purge path', () => {
  assert.match(migration, /alter table content_releases add column if not exists deleted_at timestamptz/i)
  assert.match(migration, /create table if not exists instructor_diagnostic_reports/i)
  assert.doesNotMatch(migration, /create or replace function purge_candidate_release/i)
  assert.doesNotMatch(migration, /delete from content_releases/i)
  assert.doesNotMatch(migration, /\b(drop table|drop column|truncate)\b/i)
})

test('reactivate_content_release locks course before release and switches the pointer atomically', () => {
  const reactivate = functionSql(migration, 'reactivate_content_release')
  const courseLock = reactivate.indexOf('from courses')
  const releaseLock = reactivate.indexOf('from content_releases')
  assert.ok(courseLock >= 0 && releaseLock > courseLock)
  assert.match(reactivate.slice(courseLock, releaseLock), /for update/i)
  assert.match(reactivate.slice(releaseLock), /for update/i)
  assert.match(reactivate, /if v_published_at is null then/i)
  assert.match(reactivate, /v_game_count <> 6 or v_terminal_count <> 6/i)
  assert.match(reactivate, /v_timer_ready_count < 1/i)
  assert.match(reactivate, /update content_releases[\s\S]*?status = 'ready'[\s\S]*?deleted_at = null/i)
  assert.match(reactivate, /update courses[\s\S]*?set active_content_release_id = p_release_id/i)
})

test('archive function serializes the active check and refuses non-terminal or in-flight work', () => {
  const archive = functionSql(repairMigration, 'soft_delete_content_release')
  const courseLock = archive.indexOf('from courses')
  const releaseLock = archive.indexOf('from content_releases')
  assert.ok(courseLock >= 0 && releaseLock > courseLock)
  assert.match(archive.slice(courseLock, releaseLock), /for update/i)
  assert.match(archive.slice(releaseLock), /for update/i)
  assert.match(archive, /cannot archive the currently active release/i)
  assert.match(archive, /v_release_status not in \('review', 'ready', 'failed', 'retired'\)/i)
  assert.match(archive, /r\.status in \('queued', 'running'\)/i)
  assert.match(archive, /l\.released_at is null[\s\S]*?l\.expires_at >= now\(\)/i)
  assert.match(archive, /set deleted_at = coalesce\(deleted_at, clock_timestamp\(\)\)/i)
  assert.doesNotMatch(archive, /\bdelete from\b/i)
})

test('clean-install, forward-repair, and canonical archive functions stay semantically aligned', () => {
  const normalize = (sql: string) => sql.replace(/^\s*--.*$/gm, '').replace(/\s+/g, ' ').trim()
  const cleanInstall = normalize(functionSql(migration, 'soft_delete_content_release'))
  const forwardRepair = normalize(functionSql(repairMigration, 'soft_delete_content_release'))
  const canonical = normalize(functionSql(schema, 'soft_delete_content_release'))
  assert.equal(cleanInstall, forwardRepair)
  assert.equal(canonical, forwardRepair)
  assert.doesNotMatch(repairMigration, /\b(drop\s+(?:table|function)|delete\s+from|truncate\s+)\b/i)
})

test('canonical schema contains the accepted report and archive additions without purge', () => {
  assert.match(schema, /-- Migration 059: instructor-reviewed report snapshots and reversible release/i)
  assert.match(schema, /alter table content_releases add column if not exists deleted_at timestamptz/i)
  assert.match(schema, /create table if not exists instructor_diagnostic_reports/i)
  assert.match(schema, /create or replace function reactivate_content_release/i)
  assert.match(schema, /create or replace function soft_delete_content_release/i)
  assert.doesNotMatch(schema, /create or replace function purge_candidate_release/i)
  assert.match(schema, /create trigger content_releases_no_delete/i)
})

test('release application layer exposes archive/restore and no permanent deletion call', () => {
  assert.match(releasesTs, /export async function reactivateContentRelease\(courseId: number, releaseId: string\)/)
  assert.match(releasesTs, /select reactivate_content_release\(\$\{courseId\}, \$\{releaseId\}\)/)
  assert.match(releasesTs, /export async function setContentReleaseArchived\(courseId: number, releaseId: string, archived: boolean\)/)
  assert.match(releasesTs, /select soft_delete_content_release\(\$\{courseId\}, \$\{releaseId\}, \$\{!archived\}\)/)
  assert.doesNotMatch(releasesTs, /purgeCandidateRelease|purge_candidate_release/)
})

test('overview keeps queued/running/generating releases visible and offers archive only for terminal releases', () => {
  assert.match(releasesTs, /gr\.status in \('queued', 'running'\)/)
  assert.match(releasesTs, /l\.released_at is null and l\.expires_at >= now\(\)/)
  assert.match(releasesTs, /ARCHIVABLE_RELEASE_STATUSES = new Set\(\['review', 'ready', 'failed', 'retired'\]\)/)
  assert.match(releasesTs, /const canArchive = canArchiveRelease\(/)
  assert.match(releasesTs, /hasPendingGeneration: Boolean\(row\.hasPendingRun\) \|\| Boolean\(row\.hasActiveLease\)/)
})

test('release actions wrap owner-checked archive and reactivation calls', () => {
  assert.match(actionsTs, /export async function reactivateSelectedRelease\(/)
  assert.match(actionsTs, /await reactivateContentRelease\(courseId, releaseId\)/)
  assert.match(actionsTs, /export async function setReleaseArchivedAction\(/)
  assert.match(actionsTs, /await setContentReleaseArchived\(courseId, releaseId, archived\)/)
  assert.match(actionsTs, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}`\)/)
  assert.doesNotMatch(actionsTs, /purge|permanent(?:ly)? delete/i)
})

test('ReleaseManager presents a reversible archive in professor-facing language', () => {
  assert.match(managerTs, /releases\.filter\(\(r\) => !r\.isArchived\)/)
  assert.match(managerTs, /releases\.filter\(\(r\) => r\.isArchived\)/)
  assert.match(managerTs, />Archived releases</)
  assert.match(managerTs, /Their content and history are retained, and you can restore them here\./)
  assert.match(managerTs, /This release will stay in the main list until that work finishes\./)
  assert.match(managerTs, /Archived on/)
  assert.match(managerTs, />\s*Restore/)
  assert.doesNotMatch(managerTs, /Purge Draft|Delete \/ Archive|Archived &amp; Deleted|permanently deleted/i)
})
