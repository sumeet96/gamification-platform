// scripts/lib/connections-propose.mjs -- increment 4 of the "one upload -> all six game tiles" plan
// ("Connections -- propose from `content_items`, not the PDF"). These tests lock in
// validateProposedGroup's structural checks (the model-side hallucination guards a curated-board
// validator doesn't need, since a curated board is hand-authored) and the two id/prompt helpers.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildProposalPrompt,
  RELATION_TYPES,
  validateProposedGroup,
  computeDraftGroupId,
} from '../scripts/lib/connections-propose.mjs'

function termsByIndexFrom(terms: { index: number; term: string; clue: string }[]) {
  return new Map(terms.map((t) => [t.index, t]))
}

const bigDataGroup = [
  { index: 0, term: 'Volume', clue: 'The sheer scale of data generated.' },
  { index: 1, term: 'Velocity', clue: 'The speed at which data is generated and processed.' },
  { index: 2, term: 'Variety', clue: 'The many different formats and types of data.' },
  { index: 3, term: 'Veracity', clue: 'The trustworthiness and accuracy of data.' },
]

test('buildProposalPrompt lists every term by its index and includes the closed relation enum', () => {
  const prompt = buildProposalPrompt({ subject: 'DT-2026', terms: bigDataGroup })
  assert.ok(prompt.includes('0: Volume'))
  assert.ok(prompt.includes('3: Veracity -- The trustworthiness'))
  for (const r of RELATION_TYPES) assert.ok(prompt.includes(r))
  assert.ok(prompt.toLowerCase().includes('mutually exclusive'))
})

test('validateProposedGroup passes a well-formed group of 4 distinct, unrelated siblings', () => {
  const group = { label: 'Dimensions of big data', relation_type: 'constituents_of', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(bigDataGroup))
  assert.deepEqual(problems, [])
})

test('validateProposedGroup rejects fewer than 4 distinct members after de-duplication, never repairs', () => {
  const group = { label: 'Dimensions', relation_type: 'constituents_of', member_indices: [0, 1, 1, 2] }
  const problems = validateProposedGroup(group, termsByIndexFrom(bigDataGroup))
  assert.ok(problems.some((p) => /has 3 distinct member\(s\) after de-duplication, expected exactly 4/.test(p)))
})

test('validateProposedGroup rejects an out-of-range or invalid index', () => {
  const group = { label: 'Dimensions', relation_type: 'constituents_of', member_indices: [0, 1, 2, 99] }
  const problems = validateProposedGroup(group, termsByIndexFrom(bigDataGroup))
  assert.ok(problems.some((p) => /not a valid index/.test(p)))
})

test('validateProposedGroup rejects the Clustering / Hierarchical Clustering containment case', () => {
  const terms = [
    { index: 0, term: 'Clustering', clue: 'Grouping similar data points together with no labels.' },
    { index: 1, term: 'Hierarchical Clustering', clue: 'A clustering method that builds a tree of nested groups.' },
    { index: 2, term: 'Regression', clue: 'Predicting a continuous numeric value from input data.' },
    { index: 3, term: 'Classification', clue: 'Assigning input data to one of several predefined categories.' },
  ]
  const group = { label: 'Machine learning techniques', relation_type: 'members_of_type', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(terms))
  assert.ok(problems.some((p) => /"Clustering" is a whole-word substring of "Hierarchical Clustering"/.test(p)),
    'a parent/child pair sharing a whole word must be rejected as not mutually exclusive')
})

test('validateProposedGroup does NOT false-positive containment on a non-whole-word substring match', () => {
  // "Data" is a substring of "Database" by raw character count, but never as a whole word (no
  // boundary between "data" and "base" -- it is one word, "database"). Whole-word matching must not
  // reject this pair on that basis alone.
  const terms = [
    { index: 0, term: 'Data', clue: 'Raw facts and figures with no inherent meaning until processed.' },
    { index: 1, term: 'Database', clue: 'An organized, persistent collection of structured records.' },
    { index: 2, term: 'Algorithm', clue: 'A finite, well-defined sequence of steps to solve a problem.' },
    { index: 3, term: 'Encryption', clue: 'Transforming data so only an authorized party can read it.' },
  ]
  const group = { label: 'Core computing concepts', relation_type: 'members_of_type', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(terms))
  assert.ok(!problems.some((p) => /whole-word substring/.test(p)),
    '"Data" inside "Database" is not a whole-word match and must not trip the containment check')
})

test('validateProposedGroup DOES reject a genuine whole-word containment even when short ("Data" inside "Big Data")', () => {
  // Deliberate: unlike the Database case above, "Data" IS a standalone word inside "Big Data" (there
  // is a space, i.e. a real word boundary, between "Big" and "Data"). This is the same parent/child
  // shape as Clustering/Hierarchical Clustering and must be rejected, not exempted for being short.
  const terms = [
    { index: 0, term: 'Data', clue: 'Raw facts and figures with no inherent meaning until processed.' },
    { index: 1, term: 'Big Data', clue: 'Data sets too large or complex for traditional processing tools.' },
    { index: 2, term: 'Algorithm', clue: 'A finite, well-defined sequence of steps to solve a problem.' },
    { index: 3, term: 'Encryption', clue: 'Transforming data so only an authorized party can read it.' },
  ]
  const group = { label: 'Core computing concepts', relation_type: 'members_of_type', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(terms))
  assert.ok(problems.some((p) => /"Data" is a whole-word substring of "Big Data"/.test(p)))
})

test('validateProposedGroup rejects a term-in-clue parent/child pair', () => {
  const terms = [
    { index: 0, term: 'K-Means', clue: 'A clustering algorithm that partitions data into K groups by nearest mean.' },
    { index: 1, term: 'Regression', clue: 'Predicting a continuous numeric value from input data.' },
    { index: 2, term: 'Classification', clue: 'Assigning input data to one of several predefined categories.' },
    { index: 3, term: 'Reinforcement Learning', clue: 'Learning by trial and error via rewards and penalties.' },
  ]
  // "Clustering" never appears in "K-Means" the term string, so the containment check (3) would miss
  // this pair -- only the term-in-clue check (4) catches it, because K-Means's own clue names the
  // parent concept.
  const clusteringTerms = [
    { index: 0, term: 'Clustering', clue: 'Grouping similar data points together with no labels.' },
    ...terms.slice(1),
    { index: 4, term: 'K-Means', clue: 'A clustering algorithm that partitions data into K groups by nearest mean.' },
  ]
  const group = { label: 'ML techniques', relation_type: 'members_of_type', member_indices: [0, 1, 2, 4] }
  const problems = validateProposedGroup(group, termsByIndexFrom(clusteringTerms))
  assert.ok(problems.some((p) => /"Clustering" appears in "K-Means"'s clue/.test(p)))
})

test('validateProposedGroup rejects a near-duplicate pair via term-dedup.mjs normalisation', () => {
  const terms = [
    { index: 0, term: 'Minimum Viable Product', clue: 'The smallest version of a product that delivers value.' },
    { index: 1, term: 'Minimum Viable Products (MVPs)', clue: 'The smallest version of a product that delivers value, plural.' },
    { index: 2, term: 'Sprint', clue: 'A fixed, short iteration of work in agile development.' },
    { index: 3, term: 'Backlog', clue: 'The prioritized list of work still to be done.' },
  ]
  const group = { label: 'Agile concepts', relation_type: 'members_of_type', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(terms))
  assert.ok(problems.some((p) => /normalise to the same term key/.test(p)))
})

test('validateProposedGroup rejects a label over 6 words', () => {
  const group = {
    label: 'This particular label has way too many words in it',
    relation_type: 'constituents_of',
    member_indices: [0, 1, 2, 3],
  }
  const problems = validateProposedGroup(group, termsByIndexFrom(bigDataGroup))
  assert.ok(problems.some((p) => /expected at most 6/.test(p)))
})

test('validateProposedGroup rejects a label that is itself one of the member terms', () => {
  const group = { label: 'Volume', relation_type: 'constituents_of', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(bigDataGroup))
  assert.ok(problems.some((p) => /label "Volume" is itself one of the group's member terms/.test(p)))
})

test('validateProposedGroup PASSES a genuine taxonomy that shares a head noun (the four Analytics types)', () => {
  const terms = [
    { index: 0, term: 'Descriptive Analytics', clue: 'Analytics that summarizes what has already happened.' },
    { index: 1, term: 'Diagnostic Analytics', clue: 'Analytics that explains why something happened.' },
    { index: 2, term: 'Predictive Analytics', clue: 'Analytics that forecasts what is likely to happen next.' },
    { index: 3, term: 'Prescriptive Analytics', clue: 'Analytics that recommends what action to take.' },
  ]
  const group = { label: 'Types of data analytics', relation_type: 'members_of_type', member_indices: [0, 1, 2, 3] }
  const problems = validateProposedGroup(group, termsByIndexFrom(terms))
  assert.deepEqual(problems, [], 'sharing a head noun ("Analytics") must not be rejected -- these are correct siblings')
})

test('computeDraftGroupId is deterministic and sensitive to subject and member set', () => {
  const a = computeDraftGroupId('DT-2026', ['itm_1', 'itm_2', 'itm_3', 'itm_4'])
  const b = computeDraftGroupId('DT-2026', ['itm_1', 'itm_2', 'itm_3', 'itm_4'])
  assert.equal(a, b)
  assert.equal(a.length, 32)
  assert.match(a, /^[0-9a-f]{32}$/)
  assert.notEqual(a, computeDraftGroupId('International Management', ['itm_1', 'itm_2', 'itm_3', 'itm_4']))
  assert.notEqual(a, computeDraftGroupId('DT-2026', ['itm_1', 'itm_2', 'itm_3', 'itm_5']))
})
