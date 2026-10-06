import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hasServeSafeQuizCandidate } from '../lib/content/quiz-candidate-validation.ts'

test('quiz candidate guard accepts a renderable question with distinct answer choices', () => {
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['One', 'Two']), true)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['One', 'Two', 'Three']), true)
})

test('quiz candidate guard rejects blank identity/display and unanswerable options', () => {
  assert.equal(hasServeSafeQuizCandidate('', 'Question?', ['One', 'Two']), false)
  assert.equal(hasServeSafeQuizCandidate('q1', ' ', ['One', 'Two']), false)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['Only one']), false)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['One', 'One']), false)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['One', ' ']), false)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', ['One', 2]), false)
  assert.equal(hasServeSafeQuizCandidate('q1', 'Question?', { first: 'One' }), false)
})

test('quiz pool, count, and anchor issuance share a JSON-safe eligible-row predicate without selecting answers', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const routes = [
    root + 'app/api/questions/route.ts',
    root + 'app/api/questions/count/route.ts',
    root + 'lib/quiz-serve-anchor.ts',
  ].map((path) => readFileSync(path, 'utf8'))

  for (const source of routes) {
    assert.match(source, /case when jsonb_typeof\(ci\.options\) = 'array' then/)
    assert.match(source, /jsonb_array_length\(ci\.options\) >= 2/)
    assert.match(source, /jsonb_array_elements\(case when jsonb_typeof\(ci\.options\) = 'array'[\s\S]*?else '\[\]'::jsonb end\) as option_value\(value\)/)
    assert.match(source, /btrim\(option_value\.value #>> '\{\}'\) <> ''/)
    assert.match(source, /count\(distinct option_value\.value #>> '\{\}'\) = jsonb_array_length\(ci\.options\)/)
    assert.match(source, /ci\.answer >= 0/)
    assert.match(source, /ci\.answer < jsonb_array_length\(ci\.options\)/)
  }

  const pool = routes[0]
  assert.match(pool, /hasServeSafeQuizCandidate\(r\.id, r\.stem, r\.options\)/)
  const selectedColumns = pool.slice(pool.indexOf('select ci.id'), pool.indexOf('from content_items ci'))
  assert.doesNotMatch(selectedColumns, /ci\.answer/)
})
