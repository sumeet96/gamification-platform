import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildClusterPrompt,
  parseClusterOutput,
  clustersToWorkItems,
  computePlanFingerprint,
  renderClusterContent,
} from '../lib/vault-generation.ts'

const chunk = (locator: string, content: string) => ({
  type: 'vault_note' as const,
  title: locator,
  heading: '',
  locator,
  label: locator,
  content,
  outgoingLinks: [],
})

const cluster = (hubLocator: string, locators: string[]) => ({
  hubLocator,
  chunks: locators.map(l => chunk(l, `content of ${l}`)),
})

test('renderClusterContent emits a Locator marker per chunk', () => {
  const text = renderClusterContent(cluster('h', ['a', 'b']).chunks)
  assert.ok(text.includes('--- [Locator: a] ---'))
  assert.ok(text.includes('--- [Locator: b] ---'))
  assert.ok(text.includes('content of a'))
})

test('buildClusterPrompt honours mcqsPerCluster and embeds the source material', () => {
  const p = buildClusterPrompt(cluster('h', ['a']), { mcqsPerCluster: 7 })
  assert.ok(p.includes('Generate up to 7 cognitively demanding'))
  assert.ok(p.includes('--- [Locator: a] ---'))
  assert.ok(p.includes('"questions"') && p.includes('"terms"'), 'asks for both in one call')
})

test('parseClusterOutput keeps a locator that was sent to the model', () => {
  const c = cluster('hub', ['note/one', 'note/two'])
  const out = parseClusterOutput(
    JSON.stringify({ questions: [{ prompt: 'q', locator: 'note/two' }], terms: [] }), c)
  assert.equal(out.questions.length, 1)
  assert.equal(out.questions[0].locator, 'note/two')
  assert.equal(out.questions[0].clusterKey, 'hub')
})

test('parseClusterOutput nulls a hallucinated locator', () => {
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(
    JSON.stringify({ questions: [{ prompt: 'q', locator: 'note/invented' }] }), c)
  assert.equal(out.questions[0].locator, null, 'invented citation must not survive')
})

test('parseClusterOutput nulls a REAL locator belonging to a different cluster', () => {
  // The subtle case: 'other/note' is a genuine locator elsewhere in the vault, but it was
  // not part of THIS cluster's prompt, so the model could not have read it here.
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(
    JSON.stringify({ terms: [{ term: 't', gloss: 'a definition', locator: 'other/note' }] }), c)
  assert.equal(out.terms[0].locator, null)
})

test('parseClusterOutput never throws on malformed output', () => {
  const c = cluster('hub', ['a'])
  const bad = parseClusterOutput('not json at all {{{', c)
  assert.deepEqual(bad.questions, [])
  assert.deepEqual(bad.terms, [])
  assert.equal(bad.warnings.length, 1)

  const wrongShape = parseClusterOutput(JSON.stringify({ questions: 'nope' }), c)
  assert.deepEqual(wrongShape.questions, [])
  assert.ok(wrongShape.warnings[0].includes('not an array'))

  const nulls = parseClusterOutput(JSON.stringify({ questions: [null, { prompt: 'ok' }] }), c)
  assert.equal(nulls.questions.length, 1, 'skips non-object entries rather than crashing')
})

// A cluster whose response fails to parse must not be indistinguishable from a genuine
// zero-item success (HANDOFF: silent-data-loss bug #1). parseFailed is the explicit signal
// callers must check before committing a work item as 'done'.

test('parseClusterOutput flags parseFailed on invalid JSON', () => {
  const c = cluster('hub', ['a'])
  const out = parseClusterOutput('not json at all {{{', c)
  assert.equal(out.parseFailed, true)
  assert.deepEqual(out.questions, [])
  assert.deepEqual(out.terms, [])
})

test('parseClusterOutput flags parseFailed when the JSON is not an object', () => {
  // A bare number, not an array -- typeof [] is 'object' in JS, so an array would (harmlessly)
  // fall through to the questions/terms-not-present branches instead; a scalar is the case that
  // actually exercises the "not an object" guard.
  const c = cluster('hub', ['a'])
  const out = parseClusterOutput('42', c)
  assert.equal(out.parseFailed, true)
})

test('parseClusterOutput does NOT flag parseFailed on a genuine zero-item response', () => {
  // A well-formed response that legitimately has nothing to say must stay a real success --
  // over-rejecting this would destroy yield on every cluster with thin source material.
  const c = cluster('hub', ['a'])
  const out = parseClusterOutput(JSON.stringify({ questions: [], terms: [] }), c)
  assert.equal(out.parseFailed, false)
  assert.deepEqual(out.warnings, [])
})

test('parseClusterOutput does NOT flag parseFailed for a per-item skip (term with no clue)', () => {
  // Matches the existing "skips a term with neither clue nor gloss rather than failing the
  // insert" test above: an individual malformed item is a warning, not a parse failure --
  // the response as a whole DID parse.
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(JSON.stringify({ terms: [{ term: 'Orphan' }] }), c)
  assert.equal(out.parseFailed, false)
})

test('clustersToWorkItems keys on hubLocator and is stable across calls', () => {
  const cs = [cluster('hub/a', ['x']), cluster('composite:folder:y', ['y', 'z'])]
  const first = clustersToWorkItems(cs)
  const second = clustersToWorkItems(cs)
  assert.deepEqual(first.map(i => i.key), ['hub/a', 'composite:folder:y'])
  assert.deepEqual(first, second, 'resume depends on identical keys and prompts across runs')
  assert.equal(first[1].meta?.chunkCount, 2)
})

test('computePlanFingerprint is order-independent but config-sensitive', () => {
  const cfg = { minInDegree: 2, mcqs: 3 }
  assert.equal(
    computePlanFingerprint(['a', 'b', 'c'], cfg),
    computePlanFingerprint(['c', 'a', 'b'], cfg),
    'cluster ordering must not change the fingerprint')
  assert.notEqual(
    computePlanFingerprint(['a', 'b'], cfg),
    computePlanFingerprint(['a', 'b'], { minInDegree: 3, mcqs: 3 }),
    'a config change must invalidate a resume')
  assert.notEqual(
    computePlanFingerprint(['a', 'b'], cfg),
    computePlanFingerprint(['a', 'b', 'c'], cfg),
    'a changed cluster set must invalidate a resume')
})

test('parseClusterOutput maps gloss -> clue, which the DB constraint requires', () => {
  // content_items_term_definition_complete_check enforces term IS NOT NULL AND clue IS NOT NULL.
  // Both glossary prompts ask the model for `gloss`, and the insert reads `clue` -- so without
  // this normalisation every single term insert violated the constraint. It took a real
  // deployment run to surface: 38 of 39 clusters failed on exactly this.
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(
    JSON.stringify({ terms: [{ term: 'Gamification', gloss: 'use of game mechanics', locator: 'note/one' }] }), c)
  assert.equal(out.terms.length, 1)
  assert.equal(out.terms[0].clue, 'use of game mechanics')
  assert.equal(out.terms[0].locator, 'note/one')
})

test('parseClusterOutput prefers an explicit clue over gloss', () => {
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(
    JSON.stringify({ terms: [{ term: 'T', clue: 'explicit', gloss: 'fallback' }] }), c)
  assert.equal(out.terms[0].clue, 'explicit')
})

test('parseClusterOutput skips a term with neither clue nor gloss rather than failing the insert', () => {
  const c = cluster('hub', ['note/one'])
  const out = parseClusterOutput(JSON.stringify({ terms: [{ term: 'Orphan' }] }), c)
  assert.deepEqual(out.terms, [], 'an undefinable term must not reach the DB')
  assert.ok(out.warnings[0].includes('no clue/gloss'))
})
