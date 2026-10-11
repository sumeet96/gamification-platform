// Actual assignment SQL, enrollment CTEs and instructor synchronization, on a
// synthetic schema in the existing isolated branch. Never writes public tables.
// Run check-isolation first; explicit endpoint/branch guards below are stronger
// than its unclassified repair-branch fallback. --baseline uses HEAD's old code.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { neon } from '@neondatabase/serverless'
import { synchronizeSectionTimer } from '../lib/instructor/section-timer.ts'

assert.equal(process.env.NEON_BRANCH, 'two-arm-release-verify')
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech')
const baseline = process.argv.includes('--baseline')
const schema = `repair_section_${randomUUID().replaceAll('-', '')}`
assert.match(schema, /^repair_section_[a-f0-9]{32}$/)
const report = { baseline, schema, cases: [], publicTablesWritten: false }
const clients = []
const owner = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 })
await owner.connect()
let created = false

function sqlFor(client, onQuery = () => {}) {
  const sql = (parts, ...values) => {
    const text = parts.reduce((s, part, i) => s + part + (i < values.length ? `$${i + 1}` : ''), '')
    return { then(resolve, reject) { return Promise.resolve(onQuery(text)).then(() => client.query(text, values)).then(r => r.rows).then(resolve, reject) } }
  }
  sql.transaction = async (queries, options) => {
    assert.equal(options.isolationLevel, 'ReadCommitted')
    await client.query('begin isolation level read committed')
    try { for (const q of queries) await q; await client.query('commit') }
    catch (e) { await client.query('rollback'); throw e }
  }
  return sql
}

const oldSource = execFileSync('git', ['show', '079c3fd:app/instructor/courses/[id]/roster/roster-actions.ts'], { encoding: 'utf8' })
const oldBody = stripTypeScriptTypes(oldSource.slice(oldSource.indexOf('export async function updateSectionTimerSetting')).replace('export ', ''))
const oldAction = new Function('getSql', 'getCurrentInstructor', 'revalidatePath', oldBody + '\nreturn updateSectionTimerSetting')
async function toggle(client, arm, onQuery) {
  if (!baseline) return synchronizeSectionTimer(sqlFor(client, onQuery), 1, 'Section A', arm)
  const action = oldAction(() => sqlFor(client, onQuery), async () => ({ id: 'instructor' }), () => {})
  const data = new FormData()
  data.set('courseId', '1'); data.set('section', 'Section A'); data.set('timerArm', arm)
  const result = await action(null, data)
  if (!result.success) throw new Error(result.error)
}

// Extract the real write statements, preserving their claim dependency chains.
const enroll = {}
for (const [kind, file] of [['signup', 'app/api/auth/signup/route.ts'], ['join', 'app/api/courses/join/route.ts']]) {
  const source = await readFile(file, 'utf8')
  const start = source.indexOf('rows = await sql`')
  const template = source.slice(start + 'rows = await '.length, source.indexOf('`', start + 'rows = await sql`'.length) + 1)
  assert.ok(template.includes('assign_timer_arm_for_roster'))
  enroll[kind] = new Function('sql', 'id', 'student', 'courseId', 'rollNumber', 'tieBit', 'email', 'passwordHash', 'name', 'phone', 'gender', 'education', 'learningGoals', 'dob', `return ${template}`)
}
const enrollStudent = async (client, kind) => enroll[kind](sqlFor(client), 'new', { id: 'new' }, 1, 'NEW', 0,
  'synthetic@example.invalid', 'synthetic', 'Synthetic Student', null, 'other', null, null, '2000-01-01')

async function newClient() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 })
  clients.push(client)
  await client.connect()
  client.backendPid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid
  await client.query(`set search_path to "${schema}"`)
  await client.query("set statement_timeout='30s'")
  return client
}
async function reset({ setting = true, kind = 'join' } = {}) {
  await owner.query('truncate course_section_settings, course_enrollments, course_roster, students')
  await owner.query("insert into course_roster values (1,'OLD','Section A','old','Old Student',now()), (1,'NEW','Section A',null,'New Student',null)")
  await owner.query("insert into students(id,roll_number) values ('old','OLD')")
  if (kind === 'join') await owner.query("insert into students(id,roll_number) values ('new','NEW')")
  await owner.query("insert into course_enrollments values ('old',1,'time-tight',null)")
  if (setting) await owner.query("insert into course_section_settings values (1,'Section A','time-tight',now())")
}
async function alignment() {
  return (await owner.query(`select s.timer_arm, ce.experimental_arm from course_enrollments ce
    join course_roster cr on cr.course_id=ce.course_id and cr.claimed_by=ce.student_id
    join course_section_settings s on s.course_id=cr.course_id and s.section=cr.section order by ce.student_id`)).rows
}
async function waitForBlock(client) {
  for (let i = 0; i < 12; i++) {
    const { rows } = await owner.query('select cardinality(pg_blocking_pids($1)) > 0 as blocked', [client.backendPid])
    if (rows[0].blocked) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('Expected a real PostgreSQL lock barrier')
}
async function check(name, run) {
  try { await run(); report.cases.push({ name, passed: true }); console.log(`PASS ${name}`) }
  catch (e) {
    report.cases.push({ name, passed: false, error: e.message }); console.log(`FAIL ${name}: ${e.message}`)
    await owner.query('rollback')
    for (const c of clients) await c.query('rollback')
  }
}

try {
  // Preflight is read-only and aggregate/catalog-only, no student identifiers.
  await owner.query('begin read only')
  report.preflight = (await owner.query(`select current_database() as database,
    to_regclass('public.course_section_settings') is not null as settings_present,
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.course_enrollments) as enrollments`)).rows[0]
  await owner.query('rollback')
  await owner.query(`create schema "${schema}"`); created = true
  await owner.query(`set search_path to "${schema}"`)
  await owner.query(`create table courses(id bigint primary key, instructor_id text);
    insert into courses values(1,'instructor');
    create table course_section_settings(course_id bigint, section text, timer_arm text check(timer_arm in ('time-tight','time-off')), updated_at timestamptz default now(), primary key(course_id,section));
    create table students(id text primary key,email text,password_hash text,name text,phone text,gender text,education text,learning_goals text,dob date,roll_number text,consented_at timestamptz);
    create table course_roster(course_id bigint,roll_number text,section text,claimed_by text,full_name text,claimed_at timestamptz,primary key(course_id,roll_number));
    create table course_enrollments(student_id text,course_id bigint,experimental_arm text,comparison_arm text,primary key(student_id,course_id));`)
  const migration = await readFile(baseline ? 'db/055_section_timer_and_leaderboards.sql' : 'db/056_atomic_section_timer_assignment.sql', 'utf8')
  const definition = migration.match(/create or replace function assign_timer_arm_for_roster\([\s\S]*?\n\$\$;/)?.[0]
  assert.ok(definition); await owner.query(definition)
  const a = await newClient(), b = await newClient()
  await check('capability: enrollment and toggle work', async () => {
    await reset(); await enrollStudent(a, 'join'); await toggle(b, 'time-off')
    assert.deepEqual((await alignment()).map(r => r.experimental_arm), ['time-off','time-off'])
  })
  await check('second-write failure rolls back setting', async () => {
    await reset()
    await owner.query(`create function reject_sync() returns trigger language plpgsql as $$ begin raise exception 'injected second-write failure'; end; $$;
      create trigger reject_sync before update on course_enrollments for each row execute function reject_sync();`)
    try {
      await assert.rejects(toggle(a, 'time-off'))
      assert.equal((await alignment())[0].timer_arm, 'time-tight')
    } finally { await owner.query('drop trigger reject_sync on course_enrollments; drop function reject_sync()') }
  })
  await check('opposite concurrent toggles remain aligned', async () => {
    await reset()
    let releaseFirst, signalFirst
    const release = new Promise(resolve => { releaseFirst = resolve })
    const reached = new Promise(resolve => { signalFirst = resolve })
    const first = toggle(a, 'time-off', text => {
      if (text.includes('update course_enrollments')) { signalFirst(); return release }
    }); first.catch(() => {})
    await reached
    const second = toggle(b, 'time-tight'); second.catch(() => {})
    try {
      if (baseline) await second
      else await waitForBlock(b)
    } finally { releaseFirst() }
    await Promise.all([first, second])
    for (const r of await alignment()) assert.equal(r.experimental_arm, r.timer_arm)
  })
  for (const kind of ['join', 'signup']) {
    await check(`${kind}: enrollment first holds setting until commit`, async () => {
      await reset({ kind }); await a.query('begin'); await enrollStudent(a, kind)
      const pending = toggle(b, 'time-off'); pending.catch(() => {})
      if (!baseline) await waitForBlock(b)
      else await pending
      await a.query('commit'); await pending
      for (const r of await alignment()) assert.equal(r.experimental_arm, r.timer_arm)
    })
    for (const setting of [true, false]) {
      await check(`${kind}: toggle first, ${setting ? 'existing' : 'missing'} setting`, async () => {
        await reset({ kind, setting }); await a.query('begin')
        await a.query(`insert into course_section_settings values(1,'Section A','time-off',now())
          on conflict(course_id,section) do update set timer_arm='time-off'`)
        await a.query("update course_enrollments set experimental_arm='time-off'")
        const pending = enrollStudent(b, kind); pending.catch(() => {})
        if (!baseline || !setting) await waitForBlock(b)
        else await pending
        await a.query('commit'); await pending
        for (const r of await alignment()) assert.equal(r.experimental_arm, r.timer_arm)
      })
    }
  }
  if (!baseline) {
    // Exercise the actual Neon HTTP batch driver too. The extra first command
    // scopes this transaction to our private schema; production calls need no
    // search_path override and send the helper's two statements unchanged.
    const http = neon(process.env.DATABASE_URL)
    const scopedHttp = (...args) => http(...args)
    scopedHttp.transaction = (queries, options) => http.transaction([
      http`select set_config('search_path', ${schema}, true)`, ...queries,
    ], options)
    await check('actual Neon HTTP batch synchronizes atomically', async () => {
      await reset()
      await synchronizeSectionTimer(scopedHttp, 1, 'Section A', 'time-off')
      assert.equal((await alignment())[0].experimental_arm, 'time-off')
      assert.equal((await alignment())[0].timer_arm, 'time-off')
    })
    await check('actual Neon HTTP batch rolls back injected failure', async () => {
      await reset()
      await owner.query(`create function reject_sync() returns trigger language plpgsql as $$ begin raise exception 'injected second-write failure'; end; $$;
        create trigger reject_sync before update on course_enrollments for each row execute function reject_sync();`)
      try {
        await assert.rejects(synchronizeSectionTimer(scopedHttp, 1, 'Section A', 'time-off'))
        assert.equal((await alignment())[0].timer_arm, 'time-tight')
      } finally { await owner.query('drop trigger reject_sync on course_enrollments; drop function reject_sync()') }
    })
  }
} finally {
  for (const c of clients) { await c.query('rollback').catch(() => {}); await c.end().catch(() => {}) }
  await owner.query('rollback').catch(() => {})
  await owner.query('set search_path to public')
  // Only the randomly named synthetic schema above can reach cleanup.
  if (created) { assert.match(schema, /^repair_section_[a-f0-9]{32}$/); await owner.query(`drop schema "${schema}" cascade`); report.cleaned = true }
  await owner.end()
  await writeFile(`spike-data/2026-10-11-section-races-${baseline ? 'red' : 'green'}.json`, JSON.stringify(report, null, 2))
}
if (report.cases.some(c => !c.passed)) process.exitCode = 1
