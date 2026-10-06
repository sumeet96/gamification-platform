import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hasServeSafeWordDistractors } from '../lib/content/word-candidate-validation.ts'

test('Choose Word candidate guard accepts exactly three distinct nonblank strings different from the term', () => {
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', 'Two', 'Three']), true)
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', 'Two', 'Three', null]), true)
})

test('Choose Word candidate guard excludes malformed, blank, duplicate, and answer-repeating options', () => {
  assert.equal(hasServeSafeWordDistractors(' ', ['One', 'Two', 'Three']), false)
  assert.equal(hasServeSafeWordDistractors('Correct', { first: 'One' }), false)
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', 'Two', 3]), false)
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', ' ', 'Three']), false)
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', 'One', 'Three']), false)
  assert.equal(hasServeSafeWordDistractors('Correct', ['One', 'Correct', 'Three']), false)
})

test('Choose Word SQL guards JSON array functions and only validates the first three distractors', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const source = readFileSync(root + 'app/api/word/question/route.ts', 'utf8')
  assert.match(source, /case when jsonb_typeof\(ci\.distractors\) = 'array' then/)
  assert.match(source, /jsonb_array_elements\(case when jsonb_typeof\(ci\.distractors\) = 'array'[\s\S]*?else '\[\]'::jsonb end\) with ordinality/)
  assert.match(source, /ordinal <= 3/)
  assert.match(source, /count\(distinct value #>> '\{\}'\)/)
  assert.match(source, /value #>> '\{\}' = ci\.term/)
  assert.match(source, /hasServeSafeWordDistractors\(r\.term, r\.distractors\)/)
})
