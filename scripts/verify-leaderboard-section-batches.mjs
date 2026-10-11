#!/usr/bin/env node
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { captureLeaderboardSnapshot } from '../lib/leaderboard/snapshot.ts'
import { LEADERBOARD_SCORING_VERSION } from '../lib/leaderboard/score.ts'

const EXPECTED_NEON_BRANCH = 'two-arm-release-verify'
const EXPECTED_DATABASE_HOST = 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech'

assert.equal(process.env.NEON_BRANCH, EXPECTED_NEON_BRANCH)
const databaseUrl = new URL(process.env.DATABASE_URL)
assert.equal(databaseUrl.hostname, EXPECTED_DATABASE_HOST)

const publicTables = ['leaderboard_snapshots', 'leaderboard_exposures', 'course_section_settings', 'course_roster']
const boundaryAt = new Date('2026-10-10T08:30:00Z')
const capturedAt = '2026-10-10 08:35:00.123456+00'
const captureSnapshot = '1:200:'
const courseId = '998101'

async function newClient() {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5_000,
  })
  await client.connect()
  return client
}

async function publicCounts(client) {
  const counts = {}
  for (const table of publicTables) {
    const [{ present }] = (await client.query(
      'select to_regclass($1) is not null as present',
      [`public.${table}`],
    )).rows
    counts[table] = present
      ? (await client.query(`select count(*)::int as count from public.${table}`)).rows[0].count
      : null
  }
  return counts
}

async function readOnlyPreflight() {
  const client = await newClient()
  try {
    await client.query('begin isolation level repeatable read read only')
    const [identity] = (await client.query(`
      select current_database() as database,
        current_setting('neon.branch_id', true) as branch_id,
        current_setting('transaction_read_only') as read_only
    `)).rows
    const [catalog] = (await client.query(`
      select
        exists(
          select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'leaderboard_snapshots'
            and column_name = 'section'
        ) as section_present,
        exists(
          select 1 from information_schema.columns
          where table_schema = 'public'
            and table_name = 'leaderboard_snapshots'
            and column_name = 'expected_sections'
        ) as expected_sections_present,
        exists(
          select 1 from pg_constraint
          where conrelid = 'public.leaderboard_snapshots'::regclass
            and conname = 'leaderboard_snapshots_natural_key'
        ) as natural_key_present,
        to_regclass('public.course_section_settings') is not null as settings_table_present,
        (
          select count(*)::int from pg_namespace
          where nspname like 'verify_lbs_sections_%'
        ) as synthetic_schema_count
    `)).rows
    const counts = await publicCounts(client)
    await client.query('commit')
    const result = {
      check: 'read-only preflight',
      host: databaseUrl.hostname,
      neonBranch: process.env.NEON_BRANCH,
      identity,
      catalog,
      counts,
    }
    console.log(JSON.stringify(result, null, 2))
    return result
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw error
  } finally {
    await client.end()
  }
}

const preflight = await readOnlyPreflight()
if (process.argv.includes('--preflight-only')) process.exit(0)

const schema = `verify_lbs_sections_${randomUUID().replaceAll('-', '')}`
assert.match(schema, /^verify_lbs_sections_[a-f0-9]{32}$/)
const report = { schema, startedAt: new Date().toISOString(), preflight, checks: [] }
const clients = []
let admin

function record(check, detail = {}) {
  report.checks.push({ check, ...detail })
  console.log(JSON.stringify({ passed: true, check, ...detail }))
}

async function connectSynthetic() {
  const client = await newClient()
  clients.push(client)
  await client.query(`set search_path to "${schema}", pg_catalog`)
  return client
}

async function resetFixture({ sections, students, settings = sections } = {}) {
  await admin.query(`
    truncate leaderboard_exposures, leaderboard_snapshots, events, course_section_settings, course_roster,
      course_enrollments, courses
  `)
  await admin.query(
    'insert into courses values($1,now(),$2)',
    [courseId, 'synthetic section-batch verification'],
  )
  for (const section of sections) {
    await admin.query(
      'insert into course_roster(course_id,claimed_by,full_name,section) values($1,null,$2,$3)',
      [courseId, `${section} Unclaimed`, section],
    )
  }
  for (const [section, arm] of settings.map(section => [section, section === 'Section B' ? 'time-off' : 'time-tight'])) {
    await admin.query('insert into course_section_settings values($1,$2,$3)', [courseId, section, arm])
  }
  let eventId = 1
  for (const student of students) {
    await admin.query('insert into course_enrollments values($1,$2,$3)', [student.id, courseId, student.arm])
    await admin.query(
      'insert into course_roster(course_id,claimed_by,full_name,section) values($1,$2,$3,$4)',
      [courseId, student.id, student.name, student.section],
    )
    if (student.points !== undefined) {
      await admin.query(`
        insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at)
        values($1,$2,$3,'match','question_answered',$4,'2026-01-01')
      `, [eventId++, student.id, courseId, student.points])
    }
  }
}

async function stored() {
  return (await admin.query(`
    select id,section,experimental_arm,standings,entry_count,captured_at::text,
      capture_snapshot,expected_sections
    from leaderboard_snapshots order by section nulls first,experimental_arm
  `)).rows
}

async function insertSavedSection(section, arm, manifest) {
  await admin.query(`
    insert into leaderboard_snapshots
      (id,course_id,section,experimental_arm,boundary_at,cutoff_at,scoring_version,
       standings,entry_count,captured_at,capture_snapshot,expected_sections)
    values($1,$2,$3,$4,$5,$5,$6,'[]',0,$7,$8,$9::jsonb)
  `, [`saved-${section}`, courseId, section, arm, boundaryAt, LEADERBOARD_SCORING_VERSION,
    capturedAt, captureSnapshot, manifest === null ? null : JSON.stringify(manifest)])
}

try {
  admin = await newClient()
  clients.push(admin)
  await admin.query(`create schema "${schema}"`)
  await admin.query(`set search_path to "${schema}", pg_catalog`)
  await admin.query(`
    create table courses(
      id bigint primary key,
      leaderboard_approved_at timestamptz,
      leaderboard_approval_reference text
    );
    create table course_enrollments(student_id text,course_id bigint,experimental_arm text);
    create table course_roster(course_id bigint,claimed_by text,full_name text,section text);
    create table course_section_settings(
      course_id bigint,section text,timer_arm text,
      primary key(course_id,section)
    );
    create table events(
      id bigint primary key,student_id text,course_id bigint,content_item_id text,
      game_type text,event_type text,points_delta int,board_attempt_id text,board_id text,
      terminal_reason text,entries_correct int,entries_wrong int,entries_not_attempted int,
      time_limit int,server_time_taken_ms int,created_at timestamptz
    );
    create table board_attempts(id text,board_id text,scoring_snapshot jsonb);
    create table content_items(
      id text,source_id text,content_release_id text,kind text,reviewed_at timestamptz
    );
    create table sources(id text,course_id bigint);
    create table content_releases(id text,course_id bigint,published_at timestamptz);
    create table leaderboard_snapshots(
      id text primary key,course_id bigint,section text,experimental_arm text,
      boundary_at timestamptz,cutoff_at timestamptz,scoring_version text,
      standings jsonb,entry_count int,captured_at timestamptz,capture_snapshot text,
      constraint leaderboard_snapshots_natural_key
        unique nulls not distinct(course_id,section,experimental_arm,boundary_at,scoring_version)
    );
    create table leaderboard_exposures(id bigserial primary key, snapshot_id text,
      student_id text, course_id bigint, experimental_arm text, section text,
      unique(snapshot_id,student_id));
  `)

  const migration = await readFile('db/057_leaderboard_snapshot_expected_sections.sql', 'utf8')
  await admin.query('begin')
  await admin.query(migration)
  await admin.query('commit')
  const [migrationState] = (await admin.query(`
    select
      exists(
        select 1 from information_schema.columns
        where table_schema = $1 and table_name = 'leaderboard_snapshots'
          and column_name = 'expected_sections' and data_type = 'jsonb'
      ) as column_present,
      exists(
        select 1 from pg_constraint
        where conrelid = 'leaderboard_snapshots'::regclass
          and conname = 'leaderboard_snapshots_expected_sections_check'
          and convalidated
      ) as validated_constraint
  `, [schema])).rows
  assert.deepEqual(migrationState, { column_present: true, validated_constraint: true })
  record('Migration 057 applies with a validated JSON-array constraint in the synthetic schema')

  const actor = await connectSynthetic()
  const context = studentId => ({ courseId, studentId, boundaryAt })

  await resetFixture({
    sections: ['Section A', 'Section B'],
    students: [{ id: 'a', name: 'Alice A', section: 'Section A', arm: 'time-tight', points: 30 }],
  })
  const startup = await captureLeaderboardSnapshot(actor, context('a'))
  assert.equal(startup.enabled && startup.section, 'Section A')
  let snapshots = await stored()
  assert.equal(snapshots.length, 2)
  assert.deepEqual(snapshots.map(row => row.section), ['Section A', 'Section B'])
  assert.deepEqual(snapshots[1].standings, [])
  assert.deepEqual(snapshots[0].expected_sections, ['Section A', 'Section B'])
  assert.deepEqual(snapshots[1].expected_sections, ['Section A', 'Section B'])
  const replayBefore = structuredClone(snapshots)
  assert.deepEqual(await captureLeaderboardSnapshot(actor, context('a')), startup)
  assert.deepEqual(await stored(), replayBefore)
  record('Startup capture includes the empty section and immutable replay leaves both rows unchanged')

  await resetFixture({
    sections: ['Only Section'],
    students: [{ id: 'only', name: 'Only Student', section: 'Only Section', arm: 'time-tight', points: 25 }],
  })
  const oneSection = await captureLeaderboardSnapshot(actor, context('only'))
  assert.equal(oneSection.enabled && oneSection.section, 'Only Section')
  snapshots = await stored()
  assert.equal(snapshots.length, 1)
  assert.deepEqual(snapshots[0].expected_sections, ['Only Section'])
  record('A valid one-section course captures and serves one immutable snapshot')

  await resetFixture({
    sections: ['Section A', 'Section B'],
    students: [{ id: 'a', name: 'Alice A', section: 'Section A', arm: 'time-tight', points: 30 }],
  })
  await insertSavedSection('Section A', 'time-tight', ['Section A', 'Section B'])
  let prior = await stored()
  await assert.rejects(captureLeaderboardSnapshot(actor, context('a')), /incomplete or obsolete/)
  assert.deepEqual(await stored(), prior)
  record('A partial saved section batch fails closed without filling or rewriting it')

  await resetFixture({
    sections: ['Section A', 'Section B', 'Section C'],
    students: [{ id: 'a', name: 'Alice A', section: 'Section A', arm: 'time-tight', points: 30 }],
  })
  await insertSavedSection('Section A', 'time-tight', ['Section A', 'Section B'])
  await insertSavedSection('Section B', 'time-off', ['Section A', 'Section B'])
  prior = await stored()
  await assert.rejects(captureLeaderboardSnapshot(actor, context('a')), /incomplete or obsolete/)
  assert.deepEqual(await stored(), prior)
  record('A saved batch whose manifest predates a later section fails closed without mutation')

  await resetFixture({
    sections: ['Section A', 'Section B'],
    students: [
      { id: 'a', name: 'Alice A', section: 'Section A', arm: 'time-tight', points: 30 },
      { id: 'b', name: 'Bob B', section: 'Section B', arm: 'time-tight', points: 50 },
    ],
    settings: ['Section A', 'Section B'],
  })
  await admin.query("update course_section_settings set timer_arm='time-tight'")
  const sectionA = await captureLeaderboardSnapshot(actor, context('a'))
  const sectionB = await captureLeaderboardSnapshot(actor, context('b'))
  assert.equal(sectionA.enabled && sectionA.section, 'Section A')
  assert.equal(sectionB.enabled && sectionB.section, 'Section B')
  assert.notDeepEqual(sectionA.enabled && sectionA.standings, sectionB.enabled && sectionB.standings)
  record('Students sharing one arm still receive only their exact section snapshot')

  await resetFixture({
    sections: ['Section A', 'Section B'],
    students: [{ id: 'a', name: 'Alice A', section: 'Section A', arm: 'time-tight', points: 30 }],
  })
  await insertSavedSection('Section A', 'time-tight', null)
  await insertSavedSection('Section B', 'time-off', null)
  prior = await stored()
  await assert.rejects(captureLeaderboardSnapshot(actor, context('a')), /invalid expected-section manifest/)
  assert.deepEqual(await stored(), prior)
  record('Old sectioned v6 rows with NULL manifests intentionally fail closed and remain untouched')

  // Invoke the actual POST handler with cookie/course dependencies fixed to
  // the synthetic actor, and execute its authorization SQL on PostgreSQL.
  await resetFixture({ sections: ['Section A','Section B'], students: [
    { id: 'a', name: 'Alice', section: 'Section A', arm: 'time-tight', points: 30 },
  ] })
  const routeSource = await readFile('app/api/leaderboard/route.ts', 'utf8')
  const postCode = stripTypeScriptTypes(routeSource.slice(routeSource.indexOf('export async function POST')).replace('export ', ''))
  const sql = (parts, ...values) => actor.query(parts.reduce((out, part, i) => out + part
    + (i < values.length ? `$${i+1}` : ''), ''), values).then(result => result.rows)
  const post = new Function('getCurrentStudent','resolveCurrentStudentCourseId','getSql','serviceUnavailable',
    postCode + '\nreturn POST;')(
      async () => ({ id: 'a' }), async () => ({ ok: true, courseId }), () => sql,
      () => Response.json({ ok: false }, { status: 503 }))
  const exact = await captureLeaderboardSnapshot(actor, context('a'))
  const request = id => new Request('http://synthetic/api/leaderboard', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snapshotId: id }) })
  assert.equal((await post(request(exact.id))).status, 200)
  assert.equal((await post(request(exact.id))).status, 200)
  record('Actual exposure POST accepts exact section and acknowledges its duplicate')
  for (const [section, arm] of [[null,'time-off'], [null,'time-tight'], ['Section B','time-tight']]) {
    const id = `lbs_${randomUUID()}`
    await admin.query(`insert into leaderboard_snapshots
      (id,course_id,section,experimental_arm,boundary_at,scoring_version)
      values($1,$2,$3,$4,$5,$6)`, [id, courseId, section, arm, new Date('2025-01-01'), `legacy-${id}`])
    assert.equal((await post(request(id))).status, 403)
    await admin.query(`insert into leaderboard_exposures(snapshot_id,student_id,course_id,experimental_arm,section)
      values($1,'a',$2,$3,$4)`, [id,courseId,arm,section])
    assert.equal((await post(request(id))).status, 403, 'A historical forged exposure cannot authorize duplicate acknowledgement')
  }
  record('Actual exposure POST rejects legacy both-arm and foreign-section IDs on insert and duplicate acknowledgement')
} finally {
  for (const client of clients) await client.query('rollback').catch(() => {})
  if (admin) {
    await admin.query('reset search_path').catch(() => {})
    await admin.query(`drop schema if exists "${schema}" cascade`)
    const after = await publicCounts(admin)
    assert.deepEqual(after, preflight.counts)
    report.postflight = after
    record('Synthetic schema removed; public isolated state unchanged', after)
  }
  for (const client of clients) await client.end().catch(() => {})
  report.finishedAt = new Date().toISOString()
}

console.log(JSON.stringify(report, null, 2))
