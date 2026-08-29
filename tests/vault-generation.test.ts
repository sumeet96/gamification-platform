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
    JSON.stringify({ terms: [{ term: 't', locator: 'other/note' }] }), c)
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
