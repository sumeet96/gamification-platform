#!/usr/bin/env node
// Isolated, real-service timing probe. No publication, approval, or student writes.
// Dry run: node --env-file=.env.local --env-file=.env.two-arm-verify scripts/verify-selected-release-generation.mjs
// Generate: append --apply --sources=<comma-separated registered source IDs>.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { Client } from 'pg'

const branch = 'two-arm-release-verify'
const host = 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech'
const functionUrl = 'https://br-falling-leaf-axroefoc-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/releases/generate'
const url = process.env.DATABASE_URL
assert.ok(url && new URL(url).hostname === host && process.env.NEON_BRANCH === branch,
  'Refusing generation outside the isolated two-arm branch')
const apply = process.argv.includes('--apply')
const sourceArg = process.argv.find((arg) => arg.startsWith('--sources='))?.slice('--sources='.length)
const sourceIds = sourceArg?.split(',') ?? ['src_550de07765f4f9a7', 'src_68e293780ea1874e']
assert.ok(sourceIds.length >= 2 && new Set(sourceIds).size === sourceIds.length, 'Choose distinct source IDs')
const client = new Client({ connectionString: url })
const report = { branch, sourceIds, functionUrl, startedAt: new Date().toISOString(), apply }
let reportPath
try {
  await client.connect()
  const sources = (await client.query('select id, course_id, title, status from sources where id = any($1::text[])', [sourceIds])).rows
  assert.equal(sources.length, sourceIds.length, 'All selected source records must exist')
  assert.ok(sources.every((s) => s.status === 'ready'), 'All selected decks must be ready')
  const courseId = String(sources[0].course_id)
  assert.ok(sources.every((s) => String(s.course_id) === courseId), 'All selected decks must belong to the same course')
  const [course] = (await client.query('select active_content_release_id from courses where id=$1', [courseId])).rows
  assert.ok(course)
  const pending = (await client.query("select id, status from content_generation_runs where course_id=$1 and status in ('queued','running')", [courseId])).rows
  assert.equal(pending.length, 0, 'An existing pending run must be investigated before starting another')
  Object.assign(report, { courseId, activeReleaseBefore: course.active_content_release_id, sources })
  console.log(JSON.stringify({ stage: 'preflight', ...report }))
  if (process.env.CONTENTPROCESSOR_TOKEN) {
    const unauthorized = await fetch(functionUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(30000),
    })
    assert.equal(unauthorized.status, 401, 'Unauthenticated generation must be rejected')
    const authorized = await fetch(functionUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.CONTENTPROCESSOR_TOKEN}` },
      body: '{}', signal: AbortSignal.timeout(30000),
    })
    assert.equal(authorized.status, 400, 'Valid service auth with missing IDs must reach payload validation')
    report.serviceControl = { unauthorized: unauthorized.status, authorizedMissingIds: authorized.status }
    console.log(JSON.stringify({ stage: 'service-controls', ...report.serviceControl }))
  }
  if (apply) {
    assert.ok(process.env.CONTENTPROCESSOR_TOKEN, 'CONTENTPROCESSOR_TOKEN must be configured')
    const releaseId = `rel_${randomUUID()}`
    const runId = `run_${randomUUID()}`
    reportPath = `spike-data/selected-release-${runId}.json`
    Object.assign(report, { releaseId, runId })
    await client.query('begin')
    try {
      const created = await client.query(`
        insert into content_releases (id,course_id,status,selected_source_ids)
        select $1,$2,'candidate',$3::text[]
        where (select count(*) from sources where course_id=$2 and id=any($3::text[]) and status='ready')=cardinality($3::text[])
          and not exists (select 1 from content_generation_runs where course_id=$2 and status in ('queued','running'))
        returning id`, [releaseId, courseId, sourceIds])
      assert.equal(created.rowCount, 1)
      await client.query("insert into content_generation_runs(id,release_id,course_id,status) values($1,$2,$3,'queued')", [runId, releaseId, courseId])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    }
    await writeFile(reportPath, JSON.stringify(report, null, 2))
    console.log(JSON.stringify({ stage: 'generation-started', releaseId, runId, reportPath }))
    const started = performance.now()
    try {
      const response = await fetch(functionUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.CONTENTPROCESSOR_TOKEN}` },
        body: JSON.stringify({ courseId, releaseId, runId }), signal: AbortSignal.timeout(16 * 60 * 1000),
      })
      report.httpStatus = response.status
      report.response = await response.text()
    } catch (error) {
      report.requestError = error instanceof Error ? error.message : 'Request failed'
    }
    report.durationMs = Math.round(performance.now() - started)
    report.run = (await client.query('select status, started_at, finished_at, error_message, report from content_generation_runs where id=$1', [runId])).rows[0]
    report.release = (await client.query('select status,generation_report from content_releases where id=$1', [releaseId])).rows[0]
    report.yield = (await client.query('select source_id,kind,count(*)::int as count from content_items where content_release_id=$1 group by source_id,kind order by source_id,kind', [releaseId])).rows
    report.games = (await client.query('select game_type,status,generated_count,report from content_release_game_status where release_id=$1 order by game_type', [releaseId])).rows
    const [after] = (await client.query('select active_content_release_id from courses where id=$1', [courseId])).rows
    report.activeReleaseAfter = after.active_content_release_id
    report.finishedAt = new Date().toISOString()
    await writeFile(reportPath, JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report, null, 2))
    assert.equal(report.activeReleaseAfter, report.activeReleaseBefore, 'Generation must not publish or change the active release')
    assert.equal(report.httpStatus, 200, 'Generation request must succeed')
    assert.equal(report.run?.status, 'succeeded', 'Run must finish, not remain stranded')
    assert.equal(report.release?.status, 'review', 'Candidate must await review')
  }
} finally {
  await client.end().catch(() => {})
}
