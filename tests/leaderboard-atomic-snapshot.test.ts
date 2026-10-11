import assert from 'node:assert/strict'
import test from 'node:test'
import { captureLeaderboardSnapshot, type SnapshotClient } from '../lib/leaderboard/snapshot.ts'

const context = { courseId: '8', studentId: 'tight', boundaryAt: new Date('2026-09-27T08:30:00Z') }
const capturedAt = '2026-09-27 08:35:00.123456+00'
const token = '1:100:'
function fixture(options: { incomplete?: boolean; existing?: Record<string, unknown>[]; failInsert?: string; constraint?: string
  capture?: string; section?: string | null; expectedSections?: string[] } = {}) {
  const commands: string[] = []
  const saved: Record<string, unknown>[] = []
  let failures = options.failInsert ? 1 : 0
  const client: SnapshotClient = {
    async query(text, values = []) {
      commands.push(text.trim())
      if (text.includes('pg_current_snapshot')) return { rows: [{ capturedAt: options.capture ?? capturedAt, captureSnapshot: token }] }
      if (text.includes('as approved')) return { rows: [{ experimental_arm: 'time-tight', section: options.section ?? null,
        approved: true, roster_present: true, roster_incomplete: options.incomplete ?? false }] }
      if (text.includes('select section from (')) return { rows: (options.expectedSections ?? []).map(section => ({ section })) }
      if (text.includes('from leaderboard_snapshots')) return { rows: options.existing ?? [] }
      if (text.includes('from events e')) return { rows: ['time-tight','time-off'].map((arm, index) => ({
        arm, eventId: index + 1, studentId: index ? 'off' : 'tight', gameType: 'match', eventType: 'question_answered',
        pointsDelta: index ? 40 : 20, terminalReason: null,
      })) }
      if (text.includes('join course_roster cr')) return { rows: [
        { arm: 'time-tight', studentId: 'tight', firstName: 'Tight' },
        { arm: 'time-off', studentId: 'off', firstName: 'Off' },
      ] }
      if (text.includes('insert into leaderboard_snapshots')) {
        if (failures-- > 0) throw Object.assign(new Error('injected insert failure'), { code: options.failInsert, constraint: options.constraint })
        for (const [id, arm, standings, count] of [[values[0], 'time-tight', values[4], values[5]], [values[8], 'time-off', values[9], values[10]]]) {
          const parsed = JSON.parse(String(standings))
          assert.equal(parsed.length, count)
          saved.push({ id, section: null, experimental_arm: arm, standings: parsed, captured_at: values[6],
            capture_snapshot: values[7], expected_sections: null })
        }
        return { rows: saved }
      }
      return { rows: [] }
    },
  }
  return { client, commands, saved }
}

test('capture scores both arms in one transaction and retains the first SELECT metadata', async () => {
  const f = fixture()
  const result = await captureLeaderboardSnapshot(f.client, context)
  assert.equal(result.enabled, true)
  if (!result.enabled) throw new Error('Expected enabled result')
  assert.deepEqual(result.standings, [{ studentId: 'tight', firstName: 'Tight', points: 20, rank: 1 }])
  assert.equal(f.saved.length, 2)
  assert.equal(f.saved[1].experimental_arm, 'time-off')
  assert.equal((f.saved[1].standings as Array<{ points: number }>)[0].points, 40)
  assert.equal(f.saved[0].captured_at, capturedAt)
  assert.equal(f.saved[1].capture_snapshot, token)
  assert.equal(f.commands[0], 'begin isolation level repeatable read')
  assert.equal(f.commands.at(-1), 'commit')
})

test('incomplete roster returns disabled and writes no snapshots', async () => {
  const f = fixture({ incomplete: true })
  assert.deepEqual(await captureLeaderboardSnapshot(f.client, context), { enabled: false })
  assert.equal(f.saved.length, 0)
})

test('partial, missing-provenance and differing-microsecond legacy pairs fail closed without mutation', async () => {
  const row = { id: 'saved', section: null, experimental_arm: 'time-tight', standings: [], captured_at: capturedAt,
    capture_snapshot: token, expected_sections: null }
  for (const existing of [[row], [row, { ...row, experimental_arm: 'time-off', capture_snapshot: null }],
    [row, { ...row, experimental_arm: 'time-off', captured_at: '2026-09-27 08:35:00.123457+00' }]]) {
    const f = fixture({ existing })
    await assert.rejects(captureLeaderboardSnapshot(f.client, context), /shared capture provenance|incomplete or obsolete/)
    assert.equal(f.saved.length, 0)
    assert.equal(f.commands.at(-1), 'rollback')
  }
})

test('serialization conflicts retry the whole capture; unrelated uniqueness errors do not', async () => {
  const retry = fixture({ failInsert: '40001' })
  assert.equal((await captureLeaderboardSnapshot(retry.client, context)).enabled, true)
  assert.equal(retry.commands.filter(command => command === 'begin isolation level repeatable read').length, 2)
  const fail = fixture({ failInsert: '23505', constraint: 'leaderboard_snapshots_pkey' })
  await assert.rejects(captureLeaderboardSnapshot(fail.client, context), /injected insert failure/)
  assert.equal(fail.commands.filter(command => command.startsWith('begin')).length, 1)
  assert.equal(fail.commands.at(-1), 'rollback')
})

test('capture before nominal boundary fails without writing either arm', async () => {
  const f = fixture({ capture: '2026-09-27 08:29:59.999999+00' })
  await assert.rejects(captureLeaderboardSnapshot(f.client, context), /precedes/)
  assert.equal(f.saved.length, 0)
  assert.equal(f.commands.at(-1), 'rollback')
})

test('valid persisted pairs are replayed without rescoring or inserting', async () => {
  const existing = ['time-tight','time-off'].map(arm => ({ id: arm, section: null, experimental_arm: arm,
    standings: [], captured_at: capturedAt, capture_snapshot: token, expected_sections: null }))
  const f = fixture({ existing })
  const result = await captureLeaderboardSnapshot(f.client, context)
  assert.equal(result.enabled && result.id, 'time-tight')
  assert.ok(!f.commands.some(command => command.includes('from events e')))
  assert.equal(f.saved.length, 0)
})

test('legacy null-section fallback requires a null requester and empty current section set', async () => {
  const existing = ['time-tight','time-off'].map(arm => ({ id: arm, section: null, experimental_arm: arm,
    standings: [], captured_at: capturedAt, capture_snapshot: token, expected_sections: null }))
  for (const options of [
    { section: 'Section A', expectedSections: [] },
    { section: null, expectedSections: ['Section A'] },
    { section: 'Section A', expectedSections: ['Section A'] },
  ]) {
    const f = fixture({ existing, ...options })
    await assert.rejects(captureLeaderboardSnapshot(f.client, context), /legacy snapshot batch is incomplete or obsolete/)
    assert.equal(f.commands.at(-1), 'rollback')
  }
})
