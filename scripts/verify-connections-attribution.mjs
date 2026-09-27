#!/usr/bin/env node
// Real PostgreSQL regression for the Connections guess mutation. Every fixture
// lives in one generated schema on the isolated verification branch; public
// rows and schema objects remain untouched and are counted before/after.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import pg from 'pg'

assert.equal(process.env.NEON_BRANCH, 'two-arm-release-verify')
assert.equal(new URL(process.env.DATABASE_URL).hostname, 'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech')

const schema = `verify_connections_${randomUUID().replaceAll('-', '')}`
assert.match(schema, /^verify_connections_[a-f0-9]{32}$/)
const report = { schema, checks: [], startedAt: new Date().toISOString() }

function record(check, detail = {}) {
  report.checks.push({ check, ...detail })
  console.log(JSON.stringify({ passed: true, check, ...detail }))
}

async function mutationSql() {
  const route = await readFile(new URL('../app/api/connections/submit/route.ts', import.meta.url), 'utf8')
  const marker = 'const insertGuessEvent = () => sql.query(`'
  const start = route.indexOf(marker)
  const end = route.indexOf('`, [attempt.id, student.id, courseId', start)
  assert.ok(start >= 0 && end > start, 'could not extract the real Connections guess mutation')
  const sql = route.slice(start + marker.length, end)
  assert.match(sql, /select session_id,student_id,course_id,'guess_submitted','connections',null,'none',client_round,/)
  assert.match(sql, /from guessed e where \$7::boolean/)
  return sql
}

const baselineQuery = `
  select
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.board_attempts) as board_attempts
`

const client = new pg.Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
})

let before = null
let connected = false
try {
  await client.connect()
  connected = true
  before = (await client.query(baselineQuery)).rows[0]
  await client.query(`create schema "${schema}"`)
  await client.query(`set search_path to "${schema}", pg_catalog`)
  await client.query(`
    create table board_attempts (
      id text primary key,
      student_id text not null,
      course_id bigint not null,
      session_id text not null,
      game_type text not null,
      client_round int not null,
      board_id text not null,
      current_token_nonce text not null,
      state text not null,
      expires_at timestamptz not null,
      current_progress_version int not null,
      last_activity_at timestamptz not null default now(),
      scoring_snapshot jsonb not null
    );
    create table events (
      id bigserial primary key,
      session_id text,
      student_id text,
      course_id bigint,
      event_type text not null,
      game_type text not null,
      mode text,
      lever text,
      round int,
      question_id text,
      board_id text,
      guess_hash text,
      submitted_text text,
      is_correct boolean,
      points_delta int,
      is_forced boolean,
      one_away boolean,
      negative_applied boolean,
      adapt_granularity text,
      time_taken_ms int,
      board_attempt_id text,
      group_ordinal int
    );
    create unique index events_guess_submitted_uidx
      on events(question_id, guess_hash) where event_type = 'guess_submitted';
    create unique index events_group_solved_uidx
      on events(question_id, group_ordinal) where event_type = 'group_solved';
  `)

  const locked = {
    id: 'attempt-locked', studentId: 'student-locked', courseId: 998002,
    sessionId: 'session-locked', round: 7, nonce: 'nonce-locked', boardId: 'board-locked',
  }
  const forged = {
    studentId: 'student-forged', courseId: 998003,
    sessionId: 'session-forged', round: 2147483647,
  }
  await client.query(`
    insert into board_attempts
      (id, student_id, course_id, session_id, game_type, client_round, board_id,
       current_token_nonce, state, expires_at, current_progress_version, scoring_snapshot)
    values ($1,$2,$3,$4,'connections',$5,$6,$7,'open',now() + interval '5 minutes',0,$8::jsonb)
  `, [
    locked.id, locked.studentId, locked.courseId, locked.sessionId, locked.round,
    locked.boardId, locked.nonce, JSON.stringify({ points: { maxMistakes: 4 } }),
  ])

  const sql = await mutationSql()
  const result = await client.query(sql, [
    locked.id,
    locked.studentId,
    String(locked.courseId),
    locked.nonce,
    'hash-locked',
    '["item-a","item-b","item-c","item-d"]',
    true,
    false,
    false,
    false,
    321,
    1,
    25,
    0,
  ])
  assert.equal(result.rowCount, 1, 'the locked claim must insert exactly one guess')

  const rows = (await client.query(`
    select event_type, session_id, student_id, course_id::text, round, board_attempt_id
      from events order by event_type
  `)).rows
  assert.deepEqual(rows, [
    {
      event_type: 'group_solved', session_id: locked.sessionId, student_id: locked.studentId,
      course_id: String(locked.courseId), round: locked.round, board_attempt_id: locked.id,
    },
    {
      event_type: 'guess_submitted', session_id: locked.sessionId, student_id: locked.studentId,
      course_id: String(locked.courseId), round: locked.round, board_attempt_id: locked.id,
    },
  ])
  for (const row of rows) {
    assert.notEqual(row.student_id, forged.studentId)
    assert.notEqual(row.course_id, String(forged.courseId))
    assert.notEqual(row.session_id, forged.sessionId)
    assert.notEqual(row.round, forged.round)
  }
  const progress = await client.query('select current_progress_version from board_attempts where id=$1', [locked.id])
  assert.equal(progress.rows[0]?.current_progress_version, 1)
  record('Forged request identity/course/session/round cannot corrupt guess or group_solved attribution', {
    lockedAttempt: locked.id,
    forgedRequestFields: Object.keys(forged),
  })
} finally {
  if (connected) {
    await client.query('rollback').catch(() => {})
    await client.query('set search_path to public, pg_catalog').catch(() => {})
    await client.query(`drop schema if exists "${schema}" cascade`).catch(() => {})
    if (before) {
      const after = (await client.query(baselineQuery)).rows[0]
      assert.deepEqual(after, before)
      report.baseline = after
      record('Synthetic schema removed; isolated baseline unchanged', after)
    }
    await client.end()
  }
  report.finishedAt = new Date().toISOString()
  await writeFile('spike-data/connections-attribution-report.json', JSON.stringify(report, null, 2))
}
