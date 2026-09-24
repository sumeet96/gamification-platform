import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { timeBonusFor } from '../lib/games/crossword.ts'

test('timer-off Crossword has no bonus and its saved window is null', () => {
  assert.equal(timeBonusFor(0, 0, 20), 0)
  const serve = readFileSync('app/api/crossword/board/route.ts', 'utf8')
  assert.match(serve, /effectiveLever === 'time'\s*\? await resolveCrosswordTimeWindowSeconds/)
  assert.match(serve, /: null\s*\n\s*const clueNumbers/)
  assert.match(serve, /timeWindowSeconds: timeLimitSeconds/)
})

test('Crossword replay sends server elapsed time and the client preserves it', () => {
  const serve = readFileSync('app/api/crossword/board/route.ts', 'utf8')
  const client = readFileSync('app/games/crossword/page.tsx', 'utf8')
  assert.match(serve, /clock_timestamp\(\) - opened_at/)
  assert.match(serve, /boardToken, timeLimitSeconds: snapshot\.timeWindowSeconds, serverElapsedMs/)
  assert.match(client, /boardStartRef\.current = Date\.now\(\) - elapsed/)
  assert.match(client, /board\.timeLimitSeconds !== null/)
})
