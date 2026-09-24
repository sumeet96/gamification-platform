import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { isFullySolved } from '../lib/games/crossword.ts'

test('only a fully correct Crossword board qualifies as solved', () => {
  assert.equal(isFullySolved(5, 0, 0, 5), true)
  assert.equal(isFullySolved(0, 0, 5, 5), false)
  assert.equal(isFullySolved(4, 0, 1, 5), false)
  assert.equal(isFullySolved(4, 1, 0, 5), false)
  assert.equal(isFullySolved(0, 0, 0, 0), false)
})

test('Crossword completion and both replay paths gate answer reveal on stored server grading', () => {
  const route = readFileSync('app/api/crossword/submit/route.ts', 'utf8')
  assert.match(route, /terminalReasonClaimed === 'solved' && isFullySolved\(grading\.correct, grading\.wrong, grading\.notAttempted, entryCount\)/)
  assert.match(route, /terminalReason === 'solved' \? board\.entries\.map/)
  assert.match(route, /attempt\.terminalReason === 'solved' && isFullySolved\(/)
  assert.match(route, /stored\[0\]\.terminal_reason === 'solved' && isFullySolved\(/)
  assert.doesNotMatch(route, /terminalReasonClaimed === 'solved' \? board\.entries\.map/)
})
