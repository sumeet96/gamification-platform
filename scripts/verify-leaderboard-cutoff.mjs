#!/usr/bin/env node
// Real PostgreSQL regression for the production capture helper. All fixture
// tables live in a uniquely named synthetic schema on the isolated branch.
// No real events, enrollment, content, snapshot or immutability trigger changes.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import pg from 'pg'
import { captureLeaderboardSnapshot } from '../lib/leaderboard/snapshot.ts'

assert.equal(process.env.NEON_BRANCH, 'two-arm-release-verify')
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech')
const schema = `verify_lbs_${randomUUID().replaceAll('-','')}`
assert.match(schema, /^verify_lbs_[a-f0-9]{32}$/)
const clients = []
const report = { checks: [], schema, startedAt: new Date().toISOString() }
const boundaryAt = new Date('2026-09-26T03:30:00Z')
const ctx = studentId => ({ courseId: '998001', studentId, boundaryAt })
async function connect() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
  await client.connect()
  clients.push(client)
  await client.query(`set search_path to "${schema}", pg_catalog`)
  return client
}
const record = (check, detail = {}) => {
  report.checks.push({ check, ...detail })
  console.log(JSON.stringify({ passed: true, check, ...detail }))
}
let admin, before
const stored = client => client.query('select id,experimental_arm,standings,captured_at::text,capture_snapshot from leaderboard_snapshots order by experimental_arm').then(r => r.rows)
async function reset() {
  await admin.query('truncate leaderboard_snapshots,events,course_roster,course_enrollments,courses')
  await admin.query(`
    insert into courses values(998001,now(),'synthetic verification only');
    insert into course_enrollments values('tight',998001,'time-tight'),('off',998001,'time-off');
    insert into course_roster values(998001,'tight','Before Tight','V'),(998001,'off','Before Off','V');
    insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at)
      values(1,'tight',998001,'match','question_answered',20,'2026-01-01'),(2,'off',998001,'match','question_answered',40,'2026-01-01');
  `)
}
const wrapper = (client, hook) => ({ async query(text, values) {
  const result = await client.query(text, values)
  await hook(text, result)
  return result
} })
try {
  admin = await connect()
  before = (await admin.query('select (select count(*) from public.events)::int as events,(select count(*) from public.leaderboard_snapshots)::int as snapshots,(select count(*) from public.leaderboard_exposures)::int as exposures')).rows[0]
  await admin.query(`create schema "${schema}"`)
  await admin.query(`
    create table courses(id bigint primary key,leaderboard_approved_at timestamptz,leaderboard_approval_reference text);
    create table course_enrollments(student_id text,course_id bigint,experimental_arm text);
    create table course_roster(course_id bigint,claimed_by text,full_name text,section text);
    create table events(id bigint primary key,student_id text,course_id bigint,content_item_id text,game_type text,event_type text,points_delta int,board_attempt_id text,terminal_reason text,entries_correct int,entries_wrong int,entries_not_attempted int,time_limit int,server_time_taken_ms int,created_at timestamptz);
    create table board_attempts(id text,scoring_snapshot jsonb);
    create table content_items(id text,source_id text,content_release_id text,kind text,reviewed_at timestamptz);
    create table sources(id text,course_id bigint);
    create table content_releases(id text,course_id bigint,published_at timestamptz);
    create table leaderboard_snapshots(id text primary key,course_id bigint,experimental_arm text,boundary_at timestamptz,cutoff_at timestamptz,scoring_version text,standings jsonb,entry_count int,captured_at timestamptz,capture_snapshot text,
      constraint leaderboard_snapshots_natural_key unique(course_id,experimental_arm,boundary_at,scoring_version));
  `)
  const a = await connect(), b = await connect(), writer = await connect()

  await reset()
  const control = await captureLeaderboardSnapshot(a, ctx('tight'))
  assert.equal(control.enabled && control.standings[0].points,20)
  let pair = await stored(admin)
  assert.equal(pair.length,2)
  assert.equal(pair[0].captured_at,pair[1].captured_at)
  assert.equal(pair[0].capture_snapshot,pair[1].capture_snapshot)
  assert.deepEqual(await captureLeaderboardSnapshot(b,ctx('tight')),control)
  record('Capability control: both arms scored, shared precision-preserving metadata, immutable replay')

  await reset()
  let mutated = false
  const raced = await captureLeaderboardSnapshot(wrapper(a, async text => {
    if (text.includes('from events e') && !mutated) {
      await writer.query("insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at) values(3,'tight',998001,'match','question_answered',20,'2026-01-01')")
      await writer.query("update course_roster set full_name='After Tight' where claimed_by='tight'")
      mutated = true
    }
  }),ctx('tight'))
  assert.ok(mutated && raced.enabled)
  assert.deepEqual(raced.standings[0], { studentId:'tight',firstName:'Before',points:20,rank:1 })
  assert.deepEqual(await captureLeaderboardSnapshot(b,ctx('tight')),raced)
  record('Former mixed-read reproduction: event and roster commits after capture excluded together; repeat unchanged')

  await reset()
  await writer.query('begin')
  await writer.query("insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at) values(3,'tight',998001,'match','question_answered',20,'2026-01-01')")
  let committed = false
  const held = await captureLeaderboardSnapshot(wrapper(a,async text => {
    if (text.includes('pg_current_snapshot') && !committed) { await writer.query('commit'); committed = true }
  }),ctx('tight'))
  assert.equal(held.enabled && held.standings[0].points,20)
  assert.deepEqual(await captureLeaderboardSnapshot(b,ctx('tight')),held)
  record('Pre-boundary authored event committed after MVCC capture never enters the saved pair')

  await reset()
  await writer.query("insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at) values(3,'tight',998001,'match','question_answered',20,'2026-01-01'),(4,'tight',998001,'match','question_answered',999,'2026-09-26T03:30:01Z')")
  const authored = await captureLeaderboardSnapshot(a,ctx('tight'))
  assert.equal(authored.enabled && authored.standings[0].points,40)
  record('Committed pre-boundary events included; post-boundary authored events excluded')

  await reset()
  let releaseWinner, markCaptured, markContender
  const winnerGate = new Promise(resolve => { releaseWinner=resolve })
  const captured = new Promise(resolve => { markCaptured=resolve })
  const contenderSent = new Promise(resolve => { markContender=resolve })
  let winnerHeld=false, contenderAttempts=0
  const winner = captureLeaderboardSnapshot(wrapper(a,async text => {
    if (text.includes('pg_current_snapshot') && !winnerHeld) { winnerHeld=true; markCaptured(); await winnerGate }
  }),ctx('tight'))
  await captured
  const contenderClient = { async query(text,values) {
    if (text.includes('pg_current_snapshot')) { contenderAttempts++; markContender() }
    return b.query(text,values)
  } }
  const contender = captureLeaderboardSnapshot(contenderClient,ctx('off'))
  await contenderSent
  // Give the sent lock statement time to establish its older snapshot.
  await new Promise(resolve=>setTimeout(resolve,250))
  releaseWinner()
  const [tightResult,offResult] = await Promise.all([winner,contender])
  pair = await stored(admin)
  assert.equal(pair.length,2)
  assert.equal(pair[0].capture_snapshot,pair[1].capture_snapshot)
  assert.ok(tightResult.enabled && offResult.enabled)
  assert.equal(tightResult.capturedAt,offResult.capturedAt)
  assert.ok(contenderAttempts>=2,'A stale concurrent contender must restart its capture')
  record('Concurrent opposite-arm requests persist one winner pair; stale contender retries', { contenderAttempts })

  await reset()
  await writer.query('begin')
  await writer.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[`leaderboard:998001:${boundaryAt.toISOString()}:v2`])
  let lockAttempts=0
  const timeoutClient = { async query(text,values) {
    if (text.includes('pg_current_snapshot')) lockAttempts++
    try { return await a.query(text,values) } catch(error) {
      if (error.code==='55P03') await writer.query('commit')
      throw error
    }
  } }
  assert.equal((await captureLeaderboardSnapshot(timeoutClient,ctx('tight'))).enabled,true)
  assert.equal(lockAttempts,2)
  record('Real advisory-lock timeout rolls back and retries from a fresh snapshot')

  for (const mutation of ["update courses set leaderboard_approved_at=null", "update course_roster set section=null", "delete from course_enrollments where student_id='tight'"]) {
    await reset(); await admin.query(mutation)
    assert.deepEqual(await captureLeaderboardSnapshot(a,ctx('tight')),{enabled:false})
    assert.equal((await stored(admin)).length,0)
  }
  record('Approval, roster and enrollment gates each write zero snapshots')

  await reset()
  await admin.query("alter table leaderboard_snapshots add constraint injected_off_failure check(experimental_arm<>'time-off')")
  await assert.rejects(captureLeaderboardSnapshot(a,ctx('tight')),error=>error.code==='23514')
  assert.equal((await stored(admin)).length,0)
  await admin.query('alter table leaderboard_snapshots drop constraint injected_off_failure')
  record('Failure on second arm rolls back the entire pair')

  await reset()
  await admin.query("insert into events(id,student_id,course_id,game_type,event_type,points_delta,created_at) values(3,'off',998001,'crossword','board_complete',30,'2026-01-01')")
  await assert.rejects(captureLeaderboardSnapshot(a,ctx('tight')),/immutable scoring snapshot/)
  assert.equal((await stored(admin)).length,0)
  record('Scoring exception in the other arm cannot publish a partial pair')

  for (const variant of ['partial','legacy','microseconds','blank']) {
    await reset()
    await admin.query("insert into leaderboard_snapshots values('old-tight',998001,'time-tight',$1,$1,'v2','[]',0,'2026-09-26T04:00:00.123456Z','1:100:')",[boundaryAt])
    if (variant!=='partial') await admin.query("insert into leaderboard_snapshots values('old-off',998001,'time-off',$1,$1,'v2','[]',0,$2,$3)",
      [boundaryAt,variant==='microseconds'?'2026-09-26T04:00:00.123457Z':'2026-09-26T04:00:00.123456Z',variant==='legacy'?null:variant==='blank'?' ':'1:100:'])
    const prior=await stored(admin)
    await assert.rejects(captureLeaderboardSnapshot(a,ctx('tight')),/shared capture provenance/)
    assert.deepEqual(await stored(admin),prior)
  }
  record('Partial, legacy, blank and mismatched-microsecond pairs remain unchanged and fail closed')

  await reset()
  await assert.rejects(captureLeaderboardSnapshot(a,{...ctx('tight'),boundaryAt:new Date(Date.now()+60000)}),/precedes/)
  assert.equal((await stored(admin)).length,0)
  record('Database clock guard prevents a premature refresh capture')
} finally {
  for (const client of clients) await client.query('rollback').catch(()=>{})
  if (admin) {
    // Identifier is generated and checked above; every object is synthetic and
    // owned by this invocation. No public table/trigger is dropped or altered.
    await admin.query(`drop schema if exists "${schema}" cascade`)
    const after=(await admin.query('select (select count(*) from public.events)::int as events,(select count(*) from public.leaderboard_snapshots)::int as snapshots,(select count(*) from public.leaderboard_exposures)::int as exposures')).rows[0]
    assert.deepEqual(after,before)
    report.baseline=after
    record('Synthetic schema removed; real isolated baseline unchanged',after)
  }
  for (const client of clients) await client.end()
  report.finishedAt=new Date().toISOString()
  await writeFile('spike-data/leaderboard-transaction-report.json',JSON.stringify(report,null,2))
}
