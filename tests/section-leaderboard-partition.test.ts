import assert from 'node:assert/strict'
import test from 'node:test'
import { captureLeaderboardSnapshot, type SnapshotClient } from '../lib/leaderboard/snapshot.ts'

const boundaryAt = new Date('2026-10-10T08:30:00Z')
const capturedAt = '2026-10-10 08:35:00.123456+00'
const token = '1:200:'

function sectionFixture() {
  const commands: string[] = []
  const saved: Record<string, unknown>[] = []
  const client: SnapshotClient = {
    async query(text, values = []) {
      commands.push(text.trim())
      if (text.includes('pg_current_snapshot')) {
        return { rows: [{ capturedAt, captureSnapshot: token }] }
      }
      if (text.includes('as approved')) {
        return {
          rows: [{
            experimental_arm: 'time-tight',
            section: 'Section A',
            approved: true,
            roster_present: true,
            roster_incomplete: false,
          }],
        }
      }
      if (text.includes('from leaderboard_snapshots where course_id = $1 and boundary_at = $2')) {
        return { rows: [] }
      }
      if (text.includes('from events e')) {
        return {
          rows: [
            // Student in Section A
            { section: 'Section A', arm: 'time-tight', eventId: 1, studentId: 'stu_a1', gameType: 'match',
              eventType: 'question_answered', pointsDelta: 30, terminalReason: null },
            // Student in Section B
            { section: 'Section B', arm: 'time-off', eventId: 2, studentId: 'stu_b1', gameType: 'match',
              eventType: 'question_answered', pointsDelta: 50, terminalReason: null },
          ],
        }
      }
      if (text.includes('join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id')) {
        return {
          rows: [
            { section: 'Section A', arm: 'time-tight', studentId: 'stu_a1', firstName: 'Alice' },
            { section: 'Section B', arm: 'time-off', studentId: 'stu_b1', firstName: 'Bob' },
          ],
        }
      }
      if (text.includes('from course_section_settings')) {
        return {
          rows: [
            { section: 'Section A', timer_arm: 'time-tight' },
            { section: 'Section B', timer_arm: 'time-off' },
          ],
        }
      }
      if (text.includes('insert into leaderboard_snapshots')) {
        // Values array contains inserts for each section
        // Every section row is inserted with its section, arm, standings, capturedAt, captureSnapshot
        const numRows = (values.length / 11)
        for (let i = 0; i < numRows; i++) {
          const base = i * 11
          const id = String(values[base])
          const sec = String(values[base + 2])
          const arm = String(values[base + 3])
          const standings = JSON.parse(String(values[base + 7]))
          saved.push({
            id,
            section: sec,
            experimental_arm: arm,
            standings,
            captured_at: values[base + 9],
            capture_snapshot: values[base + 10],
          })
        }
        return { rows: saved }
      }
      return { rows: [] }
    },
  }
  return { client, commands, saved }
}

test('captureLeaderboardSnapshot partitions standings by section and isolates Section A from Section B', async () => {
  const f = sectionFixture()
  const result = await captureLeaderboardSnapshot(f.client, {
    courseId: '8',
    studentId: 'stu_a1',
    boundaryAt,
  })

  assert.equal(result.enabled, true)
  if (!result.enabled) throw new Error('Expected enabled snapshot')

  // Section A student receives Section A standings only
  assert.equal(result.section, 'Section A')
  assert.equal(result.arm, 'time-tight')
  assert.deepEqual(result.standings, [
    { studentId: 'stu_a1', firstName: 'Alice', points: 30, rank: 1 },
  ])

  // Both section snapshots were inserted into leaderboard_snapshots
  assert.equal(f.saved.length, 2)
  const secA = f.saved.find(r => r.section === 'Section A')
  const secB = f.saved.find(r => r.section === 'Section B')
  assert.ok(secA, 'Expected Section A snapshot')
  assert.ok(secB, 'Expected Section B snapshot')

  assert.equal(secA.experimental_arm, 'time-tight')
  assert.equal(secB.experimental_arm, 'time-off')
  assert.deepEqual(secB.standings, [
    { studentId: 'stu_b1', firstName: 'Bob', points: 50, rank: 1 },
  ])

  // Both snapshots share the exact same MVCC captured_at and capture_snapshot provenance
  assert.equal(secA.captured_at, capturedAt)
  assert.equal(secB.captured_at, capturedAt)
  assert.equal(secA.capture_snapshot, token)
  assert.equal(secB.capture_snapshot, token)
})
