// scripts/author-connections-boards.mjs's no-I/O planning helpers, split into
// scripts/lib/connections-plan.mjs so db/011's authoring-time-only invariants (exactly 4 members
// per group, exactly 4 groups per board, no tile in two groups of one board) are testable without
// a live Neon connection -- same pattern as tests/term-import-plan.test.ts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  computeBoardId,
  computeGroupId,
  validateCuratedBoardShape,
  planGroups,
  validateBoardFromGroups,
} from '../scripts/lib/connections-plan.mjs'

const goodBoard = {
  id: 'b1-data-ai',
  groups: [
    { label: 'Dimensions of big data', members: ['Volume', 'Velocity', 'Variety', 'Veracity'] },
    { label: 'Types of data analytics', members: ['Descriptive', 'Diagnostic', 'Predictive', 'Prescriptive'] },
    { label: 'Major types of AI', members: ['Expert Systems', 'Genetic Algorithms', 'Computer Vision', 'Natural Language Processing'] },
    { label: 'Characteristics of blockchain', members: ['Decentralization', 'Immutability', 'Tokenization', 'Distributed Ledger'] },
  ],
}

test('computeBoardId is deterministic and sensitive to subject and slug', () => {
  const a = computeBoardId('Digital Transformation', 'b1-data-ai')
  const b = computeBoardId('Digital Transformation', 'b1-data-ai')
  assert.equal(a, b)
  assert.equal(a.length, 32)
  assert.match(a, /^[0-9a-f]{32}$/)
  assert.notEqual(a, computeBoardId('International Management', 'b1-data-ai'))
  assert.notEqual(a, computeBoardId('Digital Transformation', 'b2-change-process'))
})

test('computeGroupId is scoped to its board -- the same label on two different boards must not collide', () => {
  const g1 = computeGroupId('Digital Transformation', 'b1-data-ai', 'Stages of a process')
  const g2 = computeGroupId('Digital Transformation', 'b2-change-process', 'Stages of a process')
  assert.notEqual(g1, g2)
})

test('validateCuratedBoardShape passes a well-formed board (no problems)', () => {
  assert.deepEqual(validateCuratedBoardShape(goodBoard), [])
})

test('validateCuratedBoardShape rejects a board with the wrong number of groups', () => {
  const bad = { ...goodBoard, groups: goodBoard.groups.slice(0, 3) }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /has 3 group\(s\), expected exactly 4/.test(p)))
})

test('validateCuratedBoardShape rejects a group with the wrong number of members', () => {
  const bad = {
    ...goodBoard,
    groups: [
      { ...goodBoard.groups[0], members: ['Volume', 'Velocity', 'Variety'] },
      ...goodBoard.groups.slice(1),
    ],
  }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /has 3 member\(s\), expected exactly 4/.test(p)))
})

test('validateCuratedBoardShape rejects a tile that appears in two groups of the same board', () => {
  const bad = {
    ...goodBoard,
    groups: [
      goodBoard.groups[0],
      { ...goodBoard.groups[1], members: ['Volume', 'Diagnostic', 'Predictive', 'Prescriptive'] }, // "Volume" stolen from group 0
      goodBoard.groups[2],
      goodBoard.groups[3],
    ],
  }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /tile "Volume" appears in both/.test(p)))
})

test('validateCuratedBoardShape is case- and whitespace-insensitive for the cross-group collision check', () => {
  const bad = {
    ...goodBoard,
    groups: [
      goodBoard.groups[0],
      { ...goodBoard.groups[1], members: [' volume ', 'Diagnostic', 'Predictive', 'Prescriptive'] },
      goodBoard.groups[2],
      goodBoard.groups[3],
    ],
  }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /tile "volume" appears in both/.test(p)))
})

test('validateCuratedBoardShape rejects a duplicate member within one group', () => {
  const bad = {
    ...goodBoard,
    groups: [
      { ...goodBoard.groups[0], members: ['Volume', 'Volume', 'Variety', 'Veracity'] },
      ...goodBoard.groups.slice(1),
    ],
  }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /member "Volume" is duplicated within its own group/.test(p)))
})

test('validateCuratedBoardShape rejects a duplicate group label on one board', () => {
  const bad = { ...goodBoard, groups: [goodBoard.groups[0], goodBoard.groups[0], goodBoard.groups[2], goodBoard.groups[3]] }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.some((p) => /group label .* is duplicated/.test(p)))
})

test('validateCuratedBoardShape reports every problem in one pass, not just the first', () => {
  const bad = {
    id: 'bad',
    groups: [
      { label: 'A', members: ['x', 'x', 'y'] }, // wrong count + internal dup
      { label: 'B', members: ['p', 'q', 'r', 's'] },
    ],
  }
  const problems = validateCuratedBoardShape(bad)
  assert.ok(problems.length >= 3) // 4-groups check, 3-members check, internal dup
})

test('planGroups flattens a board in authored order and tags deterministic group ids', () => {
  const planned = planGroups('Digital Transformation', goodBoard)
  assert.equal(planned.length, 4)
  assert.equal(planned[0].label, 'Dimensions of big data')
  assert.equal(planned[0].ordinal, 0)
  assert.deepEqual(planned[0].members, ['Volume', 'Velocity', 'Variety', 'Veracity'])
  assert.equal(planned[0].groupId, computeGroupId('Digital Transformation', 'b1-data-ai', 'Dimensions of big data'))
  assert.equal(planned[3].ordinal, 3)
})

// --- validateBoardFromGroups: increment 7's instructor board-formation flow. Same invariant set
// as validateCuratedBoardShape above, but over already-resolved group/member rows rather than
// curated JSON member strings -- see the function's own doc comment for the two invariants that
// only exist on this path (linkedToBoard, retiredAt).

type ResolvedGroup = {
  id: string
  subject: string
  label: string
  retiredAt: string | null
  linkedToBoard: boolean
  members: Array<{ contentItemId: string; retiredAt: string | null }>
}

function resolvedGroup(overrides: Partial<ResolvedGroup> = {}): ResolvedGroup {
  return {
    id: 'g1',
    subject: 'DT2026',
    label: 'Group 1',
    retiredAt: null,
    linkedToBoard: false,
    members: [
      { contentItemId: 'ci1', retiredAt: null },
      { contentItemId: 'ci2', retiredAt: null },
      { contentItemId: 'ci3', retiredAt: null },
      { contentItemId: 'ci4', retiredAt: null },
    ],
    ...overrides,
  }
}

function fourGoodGroups() {
  return [1, 2, 3, 4].map((n) =>
    resolvedGroup({
      id: `g${n}`,
      label: `Group ${n}`,
      members: [1, 2, 3, 4].map((m) => ({ contentItemId: `g${n}-ci${m}`, retiredAt: null })),
    })
  )
}

test('validateBoardFromGroups passes 4 live, unlinked, same-subject groups with 16 distinct live members', () => {
  assert.deepEqual(validateBoardFromGroups(fourGoodGroups()), [])
})

test('validateBoardFromGroups rejects anything other than exactly 4 groups', () => {
  const problems = validateBoardFromGroups(fourGoodGroups().slice(0, 3))
  assert.ok(problems.some((p) => /expected exactly 4 groups, got 3/.test(p)))
})

test('validateBoardFromGroups rejects a group already linked to a board', () => {
  const groups = fourGoodGroups()
  groups[1] = resolvedGroup({ ...groups[1], linkedToBoard: true })
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /"Group 2" is already linked to a board/.test(p)))
})

test('validateBoardFromGroups rejects a retired group', () => {
  const groups = fourGoodGroups()
  groups[0] = resolvedGroup({ ...groups[0], retiredAt: '2026-08-17T00:00:00Z' })
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /"Group 1" is retired/.test(p)))
})

test('validateBoardFromGroups rejects a retired member', () => {
  const groups = fourGoodGroups()
  groups[0].members[0] = { contentItemId: 'g1-ci1', retiredAt: '2026-08-17T00:00:00Z' }
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /content item "g1-ci1" is retired/.test(p)))
})

test('validateBoardFromGroups rejects a content item shared across two selected groups', () => {
  const groups = fourGoodGroups()
  groups[1].members[0] = { contentItemId: 'g1-ci1', retiredAt: null } // stolen from group 1
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /content item "g1-ci1" appears in both "Group 1" and "Group 2"/.test(p)))
})

test('validateBoardFromGroups rejects groups spanning more than one subject', () => {
  const groups = fourGoodGroups()
  groups[2] = resolvedGroup({ ...groups[2], subject: 'IM2026' })
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /span more than one subject/.test(p)))
})

test('validateBoardFromGroups rejects a group with the wrong member count', () => {
  const groups = fourGoodGroups()
  groups[3] = resolvedGroup({ ...groups[3], members: groups[3].members.slice(0, 3) })
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /"Group 4" has 3 member\(s\), expected exactly 4/.test(p)))
})

test('validateBoardFromGroups reports every problem in one pass, not just the first', () => {
  const groups = fourGoodGroups()
  groups[0] = resolvedGroup({ ...groups[0], retiredAt: '2026-08-17T00:00:00Z' })
  groups[1] = resolvedGroup({ ...groups[1], linkedToBoard: true })
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.length >= 2)
})

// --- distinct-tile-TEXT check: added for the "Edit Connections draft groups" editor, which lets an
// instructor swap a group's members freely -- so two selected groups can now carry two different
// content_item ids for the identical term, which the pre-existing distinct-id check alone would
// not catch.

test('validateBoardFromGroups passes when every member also carries distinct term text', () => {
  const groups = fourGoodGroups().map((g) => ({
    ...g,
    members: g.members.map((m, i) => ({ ...m, term: `${g.label} term ${i}` })),
  }))
  assert.deepEqual(validateBoardFromGroups(groups), [])
})

test('validateBoardFromGroups rejects two different content items carrying the identical term', () => {
  const groups = fourGoodGroups().map((g) => ({
    ...g,
    members: g.members.map((m, i) => ({ ...m, term: `${g.label} term ${i}` })),
  }))
  // Different content_item_id (so the pre-existing id check stays silent), identical term text.
  groups[1].members[0] = { contentItemId: 'g1-ci1-alias', retiredAt: null, term: groups[0].members[0].term }
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => new RegExp(`tile "${groups[0].members[0].term}" appears in both "Group 1" and "Group 2"`).test(p)))
  // The distinct-id check must not also fire for this case -- the ids genuinely differ.
  assert.ok(!problems.some((p) => /content item .* appears in both/.test(p)))
})

test('validateBoardFromGroups is case- and whitespace-insensitive for the distinct-tile-text check', () => {
  const groups = fourGoodGroups().map((g) => ({
    ...g,
    members: g.members.map((m, i) => ({ ...m, term: `${g.label} term ${i}` })),
  }))
  groups[1].members[0] = { contentItemId: 'g1-ci1-alias', retiredAt: null, term: `  ${groups[0].members[0].term.toUpperCase()}  ` }
  const problems = validateBoardFromGroups(groups)
  assert.ok(problems.some((p) => /appears in both "Group 1" and "Group 2"/.test(p)))
})

test('validateBoardFromGroups skips the distinct-tile-text check for callers that never resolve term (backward compatible)', () => {
  // No member here carries a `term` field at all -- the pre-existing fourGoodGroups() shape, used
  // by every test above this one. Must report zero NEW problems from the text check.
  assert.deepEqual(validateBoardFromGroups(fourGoodGroups()), [])
})
