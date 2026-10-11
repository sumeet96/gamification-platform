// Execute the real Connections finalizer and guess mutation against a private
// schema on the isolated verification branch.  This script never writes a
// public table.  It is deliberately a database control, not a replacement for
// the Connections browser/API acceptance checks.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import pg from 'pg'

assert.equal(process.env.NEON_BRANCH, 'two-arm-release-verify')
assert.equal(
  new URL(process.env.DATABASE_URL ?? 'postgresql://invalid.invalid').hostname,
  'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech'
)

const schema = `verify_connections_${randomUUID().replaceAll('-', '')}`
assert.match(schema, /^verify_connections_[a-f0-9]{32}$/)
const report = { schema, cases: [], publicTablesWritten: false }
const clients = []
const owner = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 })
let created = false

const routeSource = await readFile('app/api/connections/submit/route.ts', 'utf8')
const finalizerStart = routeSource.indexOf('export async function finalizeConnectionsAttempt(')
const finalizerEnd = routeSource.indexOf('export async function POST(', finalizerStart)
assert.ok(finalizerStart >= 0 && finalizerEnd > finalizerStart, 'could not isolate the exported finalizer')
const finalizerCode = stripTypeScriptTypes(
  "import { randomUUID } from 'node:crypto';\n" + routeSource.slice(finalizerStart, finalizerEnd)
)
const { finalizeConnectionsAttempt } = await import(
  'data:text/javascript;base64,' + Buffer.from(finalizerCode).toString('base64')
)

const guessStart = routeSource.indexOf('const insertGuessEvent =')
const guessTemplateStart = routeSource.indexOf('`', routeSource.indexOf('sql.query(', guessStart))
const guessTemplateEnd = routeSource.indexOf('`, [', guessTemplateStart)
assert.ok(guessStart >= 0 && guessTemplateStart > guessStart && guessTemplateEnd > guessTemplateStart,
  'could not isolate the actual Connections guess mutation')
const insertGuessEventSql = routeSource.slice(guessTemplateStart + 1, guessTemplateEnd)
assert.match(insertGuessEventSql, /from locked c/)
assert.match(insertGuessEventSql, /mode,lever,time_limit/)

function finalizerSql(client) {
  return { query: async (text, values) => (await client.query(text, values)).rows }
}

async function newClient() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10_000 })
  clients.push(client)
  await client.connect()
  client.backendPid = (await client.query('select pg_backend_pid() as pid')).rows[0].pid
  await client.query(`set search_path to "${schema}"`)
  await client.query("set statement_timeout='30s'")
  return client
}

async function waitForBlock(client) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const { rows } = await owner.query(
      'select cardinality(pg_blocking_pids($1)) > 0 as blocked', [client.backendPid]
    )
    if (rows[0]?.blocked === true) return
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  throw new Error('expected a real PostgreSQL lock barrier')
}

async function check(name, run) {
  try {
    await run()
    report.cases.push({ name, passed: true })
    console.log(`PASS ${name}`)
  } catch (error) {
    report.cases.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) })
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`)
    await owner.query('rollback').catch(() => {})
    for (const client of clients) await client.query('rollback').catch(() => {})
  }
}

const snapshot = JSON.stringify({
  groups: [{ groupId: 'g1', itemIds: ['a', 'b', 'c', 'd'] }],
  points: { maxMistakes: 4, perfectBonus: 10, mistakePenalty: -2, floorAtOrBelow: 0, floorPenalty: -8 },
})

async function clear() {
  await owner.query('truncate events, board_attempts restart identity')
}

async function createAttempt(id, options = {}) {
  const {
    boardId = `board-${id}`,
    sessionId = `session-${id}`,
    nonce = `nonce-${id}`,
    progressVersion = 0,
    mode = 'standard',
    lever = 'time',
    timeLimit = 45,
    expired = false,
    openedAt = 'now()',
  } = options
  const expiry = expired ? "now() - interval '1 minute'" : "now() + interval '5 minutes'"
  const deadline = expired ? "now() - interval '1 minute'" : "now() + interval '45 seconds'"
  await owner.query(`insert into board_attempts
    (id, student_id, course_id, session_id, game_type, board_id, client_round,
     current_token_nonce, state, current_progress_version, scoring_snapshot,
     mode, lever, time_limit, opened_at, expires_at, deadline_at, last_activity_at)
    values ($1, 'student', 9, $2, 'connections', $3, 1, $4, 'open', $5, $6::jsonb,
      $7, $8, $9, ${openedAt}, ${expiry}, ${deadline}, now())`,
  [id, sessionId, boardId, nonce, progressVersion, snapshot, mode, lever, timeLimit])
  return { id, boardId, sessionId, nonce, progressVersion, mode, lever, timeLimit }
}

async function insertSolvedGroup(attempt, pointsDelta = 5) {
  await owner.query(`insert into events
    (session_id, student_id, course_id, event_type, game_type, mode, lever, time_limit,
     round, question_id, board_id, board_attempt_id, group_ordinal, points_delta, is_correct, occurred_at)
    values ($1, 'student', 9, 'group_solved', 'connections', $2, $3, $4,
      1, $5, $6, $7, 0, $8, true, now())`,
  [attempt.sessionId, attempt.mode, attempt.lever, attempt.timeLimit, attempt.nonce, attempt.boardId, attempt.id, pointsDelta])
}

async function runFinalizer(client, attempt, overrides = {}) {
  return finalizeConnectionsAttempt(finalizerSql(client), {
    attemptId: attempt.id,
    studentId: 'student',
    courseId: '9',
    nonce: attempt.nonce,
    progressVersion: attempt.progressVersion,
    ...overrides,
  })
}

async function actualGuess(client, attempt, { hash, pointsDelta = 5 } = {}) {
  const guessHash = hash ?? `hash-${randomUUID()}`
  return (await client.query(insertGuessEventSql, [
    attempt.id, 'student', 9, attempt.nonce, guessHash, 'a,b,c,d', true,
    false, false, false, 1_000, 0, pointsDelta, attempt.progressVersion,
  ])).rows
}

try {
  await owner.connect()
  await owner.query('begin read only')
  report.publicBefore = (await owner.query(`select
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.board_attempts) as attempts`)).rows[0]
  await owner.query('rollback')

  await owner.query(`create schema "${schema}"`)
  created = true
  await owner.query(`set search_path to "${schema}"`)
  await owner.query(`create table board_attempts (
    id text primary key, student_id text not null, course_id bigint not null, session_id text not null,
    game_type text not null, board_id text not null, client_round int not null, current_token_nonce text not null,
    state text not null, current_progress_version int not null default 0, scoring_snapshot jsonb not null,
    mode text not null, lever text not null, time_limit int, opened_at timestamptz not null default now(),
    expires_at timestamptz not null, deadline_at timestamptz, last_activity_at timestamptz,
    finalization_id uuid, terminal_reason text, terminal_source text, terminal_at timestamptz,
    completion_event_id bigint, round_stop_event_id bigint
  );
  create table events (
    id bigserial primary key, session_id text, student_id text, course_id bigint,
    event_type text, game_type text, mode text, lever text, time_limit int, round int,
    question_id text, board_id text, board_attempt_id text, groups_solved int, mistakes_made int,
    terminal_reason text, points_delta int, occurred_at timestamptz not null default now(),
    adapt_granularity text, boards_completed int, deselect_count int, shuffle_count int,
    time_taken_ms int, is_correct boolean, negative_applied boolean, net_after int,
    guess_hash text, submitted_text text, is_forced boolean, one_away boolean, group_ordinal int
  );
  create unique index events_guess_hash on events(question_id, guess_hash) where event_type='guess_submitted';
  create unique index events_group_ordinal on events(question_id, group_ordinal) where event_type='group_solved';`)

  const a = await newClient()
  const b = await newClient()
  const locker = await newClient()

  await check('capability: actual exported finalizer closes a solved private attempt', async () => {
    await clear()
    const attempt = await createAttempt('capability')
    await insertSolvedGroup(attempt)
    const completed = await runFinalizer(a, attempt)
    assert.equal(completed.length, 1)
    const result = await owner.query(`select a.state, a.terminal_reason, e.points_delta
      from board_attempts a join events e on e.id=a.completion_event_id where a.id=$1`, [attempt.id])
    assert.deepEqual(result.rows, [{ state: 'closed', terminal_reason: 'solved', points_delta: 10 }])
  })

  await check('F3: actual guess and group events inherit locked attempt treatment and database time', async () => {
    await clear()
    const attempt = await createAttempt('attribution', { mode: 'practice', lever: 'time', timeLimit: 37 })
    assert.equal((await actualGuess(a, attempt)).length, 1)
    const rows = (await owner.query(`select event_type, mode, lever, time_limit, occurred_at
      from events where board_attempt_id=$1 order by id`, [attempt.id])).rows
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.ok(['guess_submitted', 'group_solved'].includes(row.event_type))
      assert.equal(row.mode, 'practice')
      assert.equal(row.lever, 'time')
      assert.equal(row.time_limit, 37)
      assert.ok(row.occurred_at instanceof Date)
    }
  })

  await check('F4: a committed concurrent guess makes the stale finalizer return no row, then current version closes once', async () => {
    await clear()
    const attempt = await createAttempt('stale-finalizer')
    await b.query('begin')
    await b.query('select id from board_attempts where id=$1 for update', [attempt.id])
    assert.equal((await actualGuess(b, attempt)).length, 1)
    const stale = runFinalizer(a, attempt)
    await waitForBlock(a)
    await b.query('commit')
    assert.equal((await stale).length, 0)
    const current = { ...attempt, progressVersion: 1 }
    assert.equal((await runFinalizer(a, current)).length, 1)
    const rows = (await owner.query(`select state, current_progress_version,
      (select count(*)::int from events where board_attempt_id=$1 and event_type='board_complete') as complete_count
      from board_attempts where id=$1`, [attempt.id])).rows
    assert.deepEqual(rows, [{ state: 'closed', current_progress_version: 1, complete_count: 1 }])
  })

  await check('F4: two finalizers queued behind one lock produce one close and one retryable zero-row loser', async () => {
    await clear()
    const attempt = await createAttempt('simultaneous-finalizers')
    await locker.query('begin')
    await locker.query('select id from board_attempts where id=$1 for update', [attempt.id])
    const first = runFinalizer(a, attempt)
    const second = runFinalizer(b, attempt)
    await waitForBlock(a)
    await waitForBlock(b)
    await locker.query('commit')
    const lengths = (await Promise.all([first, second])).map(rows => rows.length).sort()
    assert.deepEqual(lengths, [0, 1])
    const rows = (await owner.query(`select state,
      (select count(*)::int from events where board_attempt_id=$1 and event_type='board_complete') as complete_count
      from board_attempts where id=$1`, [attempt.id])).rows
    assert.deepEqual(rows, [{ state: 'closed', complete_count: 1 }])
  })

  await check('F11: repeat group payout is zero when written and existing research rows remain unchanged', async () => {
    await clear()
    const old = await createAttempt('old-repeat', { boardId: 'repeat-board' })
    await insertSolvedGroup(old, 5)
    await runFinalizer(a, old)
    const before = (await owner.query(`select id, event_type, points_delta from events order by id`)).rows
    const replay = await createAttempt('replay-repeat', { boardId: 'repeat-board' })
    assert.equal((await actualGuess(a, replay, { pointsDelta: 0 })).length, 1)
    const replayGroup = (await owner.query(`select points_delta from events
      where board_attempt_id=$1 and event_type='group_solved'`, [replay.id])).rows
    assert.deepEqual(replayGroup, [{ points_delta: 0 }])
    const oldRowsAfter = (await owner.query(`select id, event_type, points_delta from events where id <= $1 order by id`, [before.at(-1).id])).rows
    assert.deepEqual(oldRowsAfter, before)
  })

  await check('F11: expiry detects an earlier solve without caller boolean and writes zero terminal payout', async () => {
    await clear()
    const first = await createAttempt('earlier-solve', { boardId: 'expiry-repeat' })
    await insertSolvedGroup(first, 5)
    await runFinalizer(a, first)
    await owner.query(`update events set occurred_at=now()-interval '3 minutes' where board_attempt_id=$1`, [first.id])
    await owner.query(`update board_attempts set opened_at=now()-interval '2 minutes' where id=$1`, [first.id])
    const before = (await owner.query(`select id, event_type, points_delta from events order by id`)).rows
    const expiry = await createAttempt('expired-repeat', { boardId: 'expiry-repeat', expired: true, openedAt: "now() - interval '1 minute'" })
    await insertSolvedGroup(expiry, 0)
    assert.equal((await runFinalizer(a, expiry, { terminalSource: 'expiry' })).length, 1)
    const payout = (await owner.query(`select points_delta, terminal_reason from events
      where board_attempt_id=$1 and event_type='board_complete'`, [expiry.id])).rows
    assert.deepEqual(payout, [{ points_delta: 0, terminal_reason: 'solved' }])
    const oldRowsAfter = (await owner.query(`select id, event_type, points_delta from events where id <= $1 order by id`, [before.at(-1).id])).rows
    assert.deepEqual(oldRowsAfter, before)
  })
} finally {
  for (const client of clients) {
    await client.query('rollback').catch(() => {})
    await client.end().catch(() => {})
  }
  await owner.query('rollback').catch(() => {})
  await owner.query('set search_path to public').catch(() => {})
  if (created) {
    assert.match(schema, /^verify_connections_[a-f0-9]{32}$/)
    await owner.query(`drop schema "${schema}" cascade`).catch(() => {})
    report.cleaned = true
  }
  await owner.query('begin read only').catch(() => {})
  report.publicAfter = (await owner.query(`select
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.board_attempts) as attempts`).catch(() => ({ rows: [] }))).rows[0]
  await owner.query('rollback').catch(() => {})
  if (report.publicBefore && report.publicAfter) assert.deepEqual(report.publicAfter, report.publicBefore)
  await owner.end().catch(() => {})
  await writeFile('spike-data/2026-10-11-connections-repair-concurrency.json', JSON.stringify(report, null, 2))
}

if (report.cases.some(result => !result.passed)) process.exitCode = 1
