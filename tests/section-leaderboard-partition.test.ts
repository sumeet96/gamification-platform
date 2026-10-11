import assert from 'node:assert/strict'
import test from 'node:test'
import { captureLeaderboardSnapshot, type SnapshotClient } from '../lib/leaderboard/snapshot.ts'

const boundaryAt = new Date('2026-10-10T08:30:00Z')
const capturedAt = '2026-10-10 08:35:00.123456+00'
const token = '1:200:'

interface FixtureStudent {
  section: string
  arm: 'time-tight' | 'time-off'
  studentId: string
  firstName: string
  points?: number
}

interface FixtureOptions {
  expectedSections?: string[]
  students?: FixtureStudent[]
  targetSection?: string | null
  targetArm?: 'time-tight' | 'time-off'
  settings?: Array<{ section: string; timer_arm: 'time-tight' | 'time-off' }>
  existing?: Record<string, unknown>[]
}

function sectionFixture(options: FixtureOptions = {}) {
  const expectedSections = options.expectedSections ?? ['Section A', 'Section B']
  const students = options.students ?? [
    { section: 'Section A', arm: 'time-tight', studentId: 'stu_a1', firstName: 'Alice', points: 30 },
    { section: 'Section B', arm: 'time-off', studentId: 'stu_b1', firstName: 'Bob', points: 50 },
  ]
  const settings = options.settings ?? expectedSections.map(section => ({
    section,
    timer_arm: section === 'Section B' ? 'time-off' as const : 'time-tight' as const,
  }))
  const commands: string[] = []
  const saved: Record<string, unknown>[] = []
  const client: SnapshotClient = {
    async query(text, values = []) {
      commands.push(text.trim())
      if (text.includes('pg_current_snapshot')) return { rows: [{ capturedAt, captureSnapshot: token }] }
      if (text.includes('as approved')) return { rows: [{
        experimental_arm: options.targetArm ?? 'time-tight',
        section: options.targetSection === undefined ? 'Section A' : options.targetSection,
        approved: true,
        roster_present: true,
        roster_incomplete: false,
      }] }
      if (text.includes('select section from (')) {
        return { rows: expectedSections.map(section => ({ section })) }
      }
      if (text.includes('from leaderboard_snapshots where course_id = $1 and boundary_at = $2')) {
        return { rows: options.existing ?? [] }
      }
      if (text.includes('from events e')) return { rows: students
        .filter(student => student.points !== undefined)
        .map((student, index) => ({
          section: student.section, arm: student.arm, eventId: index + 1, studentId: student.studentId,
          gameType: 'match', eventType: 'question_answered', pointsDelta: student.points, terminalReason: null,
        })) }
      if (text.includes('join course_roster cr on cr.course_id = en.course_id and cr.claimed_by = en.student_id')) {
        return { rows: students.map(student => ({
          section: student.section, arm: student.arm, studentId: student.studentId, firstName: student.firstName,
        })) }
      }
      if (text.includes('from course_section_settings')) return { rows: settings }
      if (text.includes('insert into leaderboard_snapshots')) {
        assert.equal(values.length % 12, 0)
        for (let base = 0; base < values.length; base += 12) {
          saved.push({
            id: String(values[base]),
            section: String(values[base + 2]),
            experimental_arm: String(values[base + 3]),
            standings: JSON.parse(String(values[base + 7])),
            captured_at: values[base + 9],
            capture_snapshot: values[base + 10],
            expected_sections: JSON.parse(String(values[base + 11])),
          })
        }
        return { rows: saved }
      }
      return { rows: [] }
    },
  }
  return { client, commands, saved }
}

function storedSectionRows(sections: string[], manifest: unknown = sections): Record<string, unknown>[] {
  return sections.map((section, index) => ({
    id: `saved-${section}`,
    section,
    experimental_arm: section === 'Section B' ? 'time-off' : 'time-tight',
    standings: [{ studentId: `saved-${index}`, firstName: `Saved${index}`, points: 10, rank: 1 }],
    captured_at: capturedAt,
    capture_snapshot: token,
    expected_sections: manifest,
  }))
}

test('captureLeaderboardSnapshot partitions a complete two-section batch', async () => {
  const f = sectionFixture()
  const result = await captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'stu_a1', boundaryAt })
  assert.equal(result.enabled, true)
  if (!result.enabled) throw new Error('Expected enabled snapshot')
  assert.equal(result.section, 'Section A')
  assert.equal(result.arm, 'time-tight')
  assert.deepEqual(result.standings, [
    { studentId: 'stu_a1', firstName: 'Alice', points: 30, rank: 1 },
  ])
  assert.equal(f.saved.length, 2)
  assert.deepEqual(f.saved.map(row => row.section), ['Section A', 'Section B'])
  assert.deepEqual(f.saved[0].expected_sections, ['Section A', 'Section B'])
  assert.deepEqual(f.saved[1].expected_sections, ['Section A', 'Section B'])
  assert.equal(f.saved[0].captured_at, capturedAt)
  assert.equal(f.saved[1].capture_snapshot, token)
})

test('complete batch includes an empty section from roster/settings at startup', async () => {
  const f = sectionFixture({ students: [
    { section: 'Section A', arm: 'time-tight', studentId: 'stu_a1', firstName: 'Alice', points: 30 },
  ] })
  const result = await captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'stu_a1', boundaryAt })
  assert.equal(result.enabled, true)
  assert.equal(f.saved.length, 2)
  assert.deepEqual(f.saved.find(row => row.section === 'Section B')?.standings, [])
})

test('one-section courses capture and serve one immutable row', async () => {
  const f = sectionFixture({
    expectedSections: ['Only Section'],
    targetSection: 'Only Section',
    students: [
      { section: 'Only Section', arm: 'time-tight', studentId: 'only', firstName: 'Only', points: 25 },
    ],
    settings: [{ section: 'Only Section', timer_arm: 'time-tight' }],
  })
  const result = await captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'only', boundaryAt })
  assert.equal(result.enabled && result.section, 'Only Section')
  assert.equal(f.saved.length, 1)
  assert.deepEqual(f.saved[0].expected_sections, ['Only Section'])
})

test('exact section match isolates sections even when both use the same arm', async () => {
  const existing = storedSectionRows(['Section A', 'Section B']).map(row => ({
    ...row,
    experimental_arm: 'time-tight',
  }))
  const f = sectionFixture({
    targetSection: 'Section B',
    targetArm: 'time-tight',
    existing,
    settings: [
      { section: 'Section A', timer_arm: 'time-tight' },
      { section: 'Section B', timer_arm: 'time-tight' },
    ],
  })
  const result = await captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'stu_b1', boundaryAt })
  assert.equal(result.enabled && result.id, 'saved-Section B')
})

test('missing target section never falls back by arm or row order', async () => {
  const f = sectionFixture({
    targetSection: 'Section C',
    existing: storedSectionRows(['Section A', 'Section B']),
  })
  await assert.rejects(
    captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'late', boundaryAt }),
    /unavailable for the requested section/,
  )
  assert.equal(f.commands.at(-1), 'rollback')
})

test('partial and obsolete section batches fail closed without mutation', async () => {
  const cases = [
    {
      expectedSections: ['Section A', 'Section B'],
      existing: storedSectionRows(['Section A'], ['Section A', 'Section B']),
    },
    {
      expectedSections: ['Section A', 'Section B', 'Section C'],
      existing: storedSectionRows(['Section A', 'Section B']),
    },
  ]
  for (const options of cases) {
    const f = sectionFixture(options)
    const before = structuredClone(options.existing)
    await assert.rejects(
      captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'stu_a1', boundaryAt }),
      /incomplete or obsolete/,
    )
    assert.deepEqual(options.existing, before)
    assert.equal(f.saved.length, 0)
    assert.equal(f.commands.at(-1), 'rollback')
  }
})

test('old sectioned v6 rows and malformed manifests fail closed without filling them', async () => {
  const malformed = [
    storedSectionRows(['Section A', 'Section B'], null),
    storedSectionRows(['Section A', 'Section B'], ['Section A', 'Section A']),
    [storedSectionRows(['Section A', 'Section B'])[0], {
      ...storedSectionRows(['Section A', 'Section B'])[1],
      expected_sections: ['Section A', 'Section C'],
    }],
    [storedSectionRows(['Section A'], ['Section A', 'Section B'])[0], {
      ...storedSectionRows(['Section B'], ['Section A', 'Section B'])[0],
      section: null,
    }],
  ]
  for (const existing of malformed) {
    const f = sectionFixture({ existing })
    await assert.rejects(
      captureLeaderboardSnapshot(f.client, { courseId: '8', studentId: 'stu_a1', boundaryAt }),
      /expected-section manifest|incomplete or obsolete/,
    )
    assert.equal(f.saved.length, 0)
    assert.equal(f.commands.at(-1), 'rollback')
  }
})
