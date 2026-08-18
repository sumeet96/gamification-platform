// scripts/lib/crossword-author.mjs -- increment 3 of the "one upload -> all six game tiles" plan
// (extraction of scripts/author-crossword-boards.mjs's pipeline into a pure, reusable module).
// Structural equivalence against the live deck (src_68e293780ea1874e) is covered by the throwaway
// spike-data/compare-crossword-refactor.mjs script, run manually against real Neon data -- not
// reproducible here without a live DB. These tests instead lock in the two genuinely NEW pieces of
// logic this increment added: autoResolveCollisions (DECISIONS.md "Crossword fragment collisions may
// be resolved automatically, 17 Aug 2026") and mintClues' provenance precheck (moved out of
// runBackstop so it costs zero model calls instead of one wasted call per bad-page entry).

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { autoResolveCollisions, mintClues, boardRowsFor } from '../scripts/lib/crossword-author.mjs'

function makePlan(collisions: any[], assignedTermIds: string[] = []) {
  return {
    collisions,
    resolvedEntries: [] as any[],
    excluded: [] as any[],
    assignedTermIds: new Set(assignedTermIds),
  }
}

test('autoResolveCollisions picks the first claimant not already placed, tags it auto-first-claimant', () => {
  const plan = makePlan([
    {
      fragment: 'ANALYTICS', x: 11, y: 5, direction: 'V',
      claimants: [
        { contentItemId: 'itm_descriptive', term: 'Descriptive Analytics' },
        { contentItemId: 'itm_predictive', term: 'Predictive Analytics' },
      ],
      resolvedContentItemId: null,
    },
  ])
  autoResolveCollisions(plan)
  assert.equal(plan.collisions.length, 0, 'a resolved collision must not remain pending')
  assert.equal(plan.resolvedEntries.length, 1)
  assert.equal(plan.resolvedEntries[0].contentItemId, 'itm_descriptive')
  assert.equal(plan.resolvedEntries[0].resolution, 'auto-first-claimant')
  assert.deepEqual(plan.resolvedEntries[0], {
    contentItemId: 'itm_descriptive', term: 'Descriptive Analytics', fragment: 'ANALYTICS',
    x: 11, y: 5, direction: 'V', resolution: 'auto-first-claimant',
  })
  assert.ok(plan.assignedTermIds.has('itm_descriptive'))
  assert.equal(plan.excluded.length, 0)
})

test('autoResolveCollisions drops a fragment to excluded when every claimant is already placed', () => {
  const claimants = [
    { contentItemId: 'itm_usage', term: 'Web Usage Mining' },
    { contentItemId: 'itm_content', term: 'Web Content Mining' },
  ]
  // Both claimants already supply another entry elsewhere on the board (e.g. via their other
  // fragments), so this collision has no unplaced claimant left to win it.
  const plan = makePlan(
    [{ fragment: 'WEB', x: 6, y: 9, direction: 'H', claimants, resolvedContentItemId: null }],
    ['itm_usage', 'itm_content'],
  )
  autoResolveCollisions(plan)
  assert.equal(plan.collisions.length, 0)
  assert.equal(plan.resolvedEntries.length, 0, 'nothing should be resolved when every claimant is taken')
  assert.equal(plan.excluded.length, 1)
  assert.equal(plan.excluded[0].reason, 'auto-resolved-drop')
  assert.equal(plan.excluded[0].fragment, 'WEB')
  assert.deepEqual(plan.excluded[0].claimants, claimants)
})

test('autoResolveCollisions is order-dependent: which collision is processed first wins a shared claimant', () => {
  const shared = { contentItemId: 'itm_shared', term: 'Shared Term' }
  const onlyInFirst = { contentItemId: 'itm_x', term: 'X Term' }
  const onlyInSecond = { contentItemId: 'itm_y', term: 'Y Term' }
  const first = { fragment: 'FIRST', x: 0, y: 0, direction: 'H', claimants: [shared, onlyInFirst], resolvedContentItemId: null }
  const second = { fragment: 'SECOND', x: 1, y: 1, direction: 'V', claimants: [shared, onlyInSecond], resolvedContentItemId: null }

  const planFirstThenSecond = makePlan([first, second])
  autoResolveCollisions(planFirstThenSecond)
  const winnerOfFirst = planFirstThenSecond.resolvedEntries.find((e) => e.fragment === 'FIRST')
  const winnerOfSecond = planFirstThenSecond.resolvedEntries.find((e) => e.fragment === 'SECOND')
  // FIRST is processed first and claims the shared term; SECOND must fall back to its other claimant.
  assert.equal(winnerOfFirst.contentItemId, 'itm_shared')
  assert.equal(winnerOfSecond.contentItemId, 'itm_y')

  const planSecondThenFirst = makePlan([second, first])
  autoResolveCollisions(planSecondThenFirst)
  const winnerOfSecond2 = planSecondThenFirst.resolvedEntries.find((e) => e.fragment === 'SECOND')
  const winnerOfFirst2 = planSecondThenFirst.resolvedEntries.find((e) => e.fragment === 'FIRST')
  // Reversed processing order flips which collision claims the shared term.
  assert.equal(winnerOfSecond2.contentItemId, 'itm_shared')
  assert.equal(winnerOfFirst2.contentItemId, 'itm_x')
})

test('mintClues marks needs_review/no-provenance before any model call when page is missing or non-positive', async () => {
  const entries: any[] = [
    { contentItemId: 'itm_1', term: 'Term One', fragment: 'ONE' },
    { contentItemId: 'itm_2', term: 'Term Two', fragment: 'TWO' },
  ]
  const rowsById = new Map([
    ['itm_1', { id: 'itm_1', term: 'Term One', clue: 'A vetted clue.', page: null }], // degraded page (content-processor.ts)
    ['itm_2', { id: 'itm_2', term: 'Term Two', clue: 'Another vetted clue.', page: 0 }], // non-positive
  ])
  const rowFragsById = new Map([['itm_1', ['ONE']], ['itm_2', ['TWO']]])
  let calls = 0
  const generateJSON = async () => {
    calls++
    return { data: { status: 'ok', clue: 'should never be reached', reason: null }, usage: { in: 1, out: 1 } }
  }
  const { tokensIn, tokensOut } = await mintClues({ entries, rowsById, rowFragsById, generateJSON })
  assert.equal(calls, 0, 'an item with no usable page must never reach the model')
  assert.equal(tokensIn, 0)
  assert.equal(tokensOut, 0)
  for (const e of entries) {
    assert.equal(e.clueStatus, 'needs_review')
    assert.equal(e.clueReason, 'no-provenance')
    assert.equal(e.clue, null)
  }
})

test('mintClues mints through the injected generateJSON when the item has a usable page', async () => {
  const entries: any[] = [{ contentItemId: 'itm_3', term: 'Big Data', fragment: 'BIG' }]
  const rowsById = new Map([
    ['itm_3', { id: 'itm_3', term: 'Big Data', clue: 'Massive datasets exceeding traditional processing capacity.', page: 4 }],
  ])
  const rowFragsById = new Map([['itm_3', ['BIG', 'DATA']]]) // multi-fragment term -> fragment-masking prompt path
  let promptSeen = ''
  const generateJSON = async ({ prompt }: { prompt: string }) => {
    promptSeen = prompt
    return { data: { status: 'ok', clue: 'The adjective describing exceptionally large, complex datasets.', reason: null }, usage: { in: 10, out: 5 } }
  }
  const { tokensIn, tokensOut } = await mintClues({ entries, rowsById, rowFragsById, generateJSON })
  assert.ok(promptSeen.includes('Big Data'), 'the whole term must be passed to the fragment-masking prompt')
  assert.equal(entries[0].clueStatus, 'ok')
  assert.equal(entries[0].clue, 'The adjective describing exceptionally large, complex datasets.')
  assert.equal(entries[0].clueReason, null)
  assert.equal(tokensIn, 10)
  assert.equal(tokensOut, 5)
})

// boardRowsFor -- docs/architecture/pooled-crossword-boards.md work package 4/5. The 17-entry
// board id below (ee971e29014ffa5686c6c071938fbbc9) is the LIVE board id for src_68e293780ea1874e
// as of 18 Aug 2026 (spike-data/crossword-board-src_68e293780ea1874e.json) -- this test is the
// "existing source-scoped board ids must not change" guard the spec demands.
const LIVE_SOURCE_ID = 'src_68e293780ea1874e'
const LIVE_SUBJECT = 'DT-2026'
const LIVE_CONTENT_ITEM_IDS = [
  'itm_d7423a349841f0e9', 'itm_e24345294a2704f4', 'itm_af0ee3e1035aa0bb', 'itm_75937f865f88a17f',
  'itm_cefc64dd6357f02a', 'itm_90eeb8423f820d6b', 'itm_3f8c3eada671d46c', 'itm_d19844ed24e97cae',
  'itm_b35fc805b0524333', 'itm_b91434fa728371d0', 'itm_bb9dc8e2e3d9e2fd', 'itm_773178c42b4a9153',
  'itm_c0b76922d3d0dd0e', 'itm_9353efee3cec04f9', 'itm_367abded08411ef5', 'itm_dafd3717eb95fa9f',
  'itm_323b2d3d5236a97e',
]
const LIVE_BOARD_ID = 'ee971e29014ffa5686c6c071938fbbc9'

function makeResolvedEntries(contentItemIds: string[]) {
  return contentItemIds.map((contentItemId, i) => ({
    contentItemId, term: `Term ${i}`, fragment: `FRAG${i}`, x: i, y: 0, direction: 'H', ordinal: i, clue: `Clue ${i}`,
  }))
}

test('boardRowsFor default scope ("source") reproduces the live board id byte-for-byte', () => {
  const { board } = boardRowsFor({
    sourceId: LIVE_SOURCE_ID, subject: LIVE_SUBJECT, width: 14, height: 21,
    resolvedEntries: makeResolvedEntries(LIVE_CONTENT_ITEM_IDS),
  })
  assert.equal(board.id, LIVE_BOARD_ID, 'source-scoped board ids must not move -- students/events may already reference this id')
  assert.equal(board.sourceId, LIVE_SOURCE_ID)
  assert.equal(board.scope, 'source')
})

test('boardRowsFor scope "source" explicit is identical to the default', () => {
  const args = {
    sourceId: LIVE_SOURCE_ID, subject: LIVE_SUBJECT, width: 14, height: 21,
    resolvedEntries: makeResolvedEntries(LIVE_CONTENT_ITEM_IDS),
  }
  const withDefault = boardRowsFor(args)
  const withExplicit = boardRowsFor({ ...args, scope: 'source' })
  assert.deepEqual(withDefault, withExplicit)
})

test('boardRowsFor scope "subject" keys the id off `${subject}::pooled`, not a source id, with sourceId null', () => {
  const entries = makeResolvedEntries(['itm_a', 'itm_b', 'itm_c'])
  const { board } = boardRowsFor({
    sourceId: null, subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'subject',
  })
  assert.equal(board.sourceId, null)
  assert.equal(board.scope, 'subject')
  assert.notEqual(board.id, LIVE_BOARD_ID)
})

test('boardRowsFor scope "subject" is idempotent for the same subject and item set regardless of triggering source', () => {
  const entries = makeResolvedEntries(['itm_a', 'itm_b', 'itm_c'])
  const first = boardRowsFor({ sourceId: null, subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'subject' })
  const second = boardRowsFor({ sourceId: null, subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'subject' })
  assert.equal(first.board.id, second.board.id, 'same subject + same resolved item set must converge on the same pooled board id')
})

test('boardRowsFor scope "subject" produces a DIFFERENT id than scope "source" for the identical item set', () => {
  const entries = makeResolvedEntries(['itm_a', 'itm_b', 'itm_c'])
  const sourceScoped = boardRowsFor({ sourceId: 'src_x', subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'source' })
  const subjectScoped = boardRowsFor({ sourceId: null, subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'subject' })
  assert.notEqual(sourceScoped.board.id, subjectScoped.board.id)
})

test('boardRowsFor throws if scope "subject" is given a non-null sourceId', () => {
  const entries = makeResolvedEntries(['itm_a'])
  assert.throws(() => boardRowsFor({
    sourceId: 'src_x', subject: 'DT-2026', width: 10, height: 10, resolvedEntries: entries, scope: 'subject',
  }), /scope 'subject' requires sourceId to be null/)
})
