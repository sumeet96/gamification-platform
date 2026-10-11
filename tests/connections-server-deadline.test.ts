import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { CONNECTIONS_TIME_LIMIT } from '../lib/games/connections.ts'
import { getGame } from '../lib/games/registry.ts'

const root = process.cwd()
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

test('Connections exports a 45-second time limit constant and registry lever is time', () => {
  assert.equal(CONNECTIONS_TIME_LIMIT, 45)
  const game = getGame('connections')
  assert.equal(game.lever, 'time')
})

test('Connections derives fixed 45s timer at serve from enrolled arm', () => {
  const source = read('app/api/connections/board/route.ts')
  assert.match(source, /getCurrentStudentArmResult/)
  assert.match(source, /effectiveLever = resolveArmLever\(armResult\.arm\)/)
  assert.match(source, /timeLimit = effectiveLever === 'time' \? CONNECTIONS_TIME_LIMIT : null/)
  assert.match(source, /deadlineInSeconds: timeLimit/)
  assert.match(source, /isAttemptTerminalExpired\(openAttempt\)/)
  assert.match(source, /clock_timestamp\(\)/)
  assert.match(source, /deadlineAtEpochMs - measuredAtEpochMs/)
  assert.match(source, /remainingTimeSeconds/)
})

test('Connections submit enforces deadline on guesses and finalization', () => {
  const source = read('app/api/connections/submit/route.ts')
  assert.match(source, /isAttemptTerminalExpired\(attempt\)/)
  assert.match(source, /deadline_at <= now\(\)/)
  assert.match(source, /\(deadline_at is null or deadline_at > now\(\)\)/)
  assert.match(source, /coalesce\(deadline_at, expires_at\)/)
  assert.match(source, /terminalSource: 'expiry'/)
  assert.match(source, /mode,lever,time_limit/)
})

test('Connections client gates timer on arm, counts down, and handles timeout', () => {
  const source = read('app/games/connections/page.tsx')
  assert.match(source, /useExperimentalArm\(\)/)
  assert.match(source, /CONNECTIONS_TIME_LIMIT/)
  assert.match(source, /connectionsClientDeadline/)
  assert.match(source, /connectionsSecondsRemaining\(clientDeadlineRef\.current, performance\.now\(\)\)/)
  assert.match(source, /board\?\.timeLimited/)
  assert.match(source, /completeBoardRef\.current\('abandoned', \{ timedOut: true \}\)/)
  assert.match(source, /lastScored\.timedOut/)
  assert.match(source, /Time ran out!/)
})
