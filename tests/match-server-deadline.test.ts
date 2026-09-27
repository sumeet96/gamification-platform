import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

test('Match derives a fixed timer at serve without client session/round history', () => {
  const source = read('app/api/match/board/route.ts')
  assert.match(source, /resolveRoundTimeLimit\(effectiveLever, resolveArmTimeDose\(armResult\.arm\), \[\], 'board'\)/)
  assert.doesNotMatch(source, /resolveRoundLeverTimeLimit/)
  assert.match(source, /deadlineInSeconds: timeLimit/)
  assert.match(source, /deadline_at - now\(\)/)
})

test('late Match claims keep acknowledged pair facts and apply only the fixed floor', () => {
  const source = read('app/api/match/submit/route.ts')
  assert.match(source, /deadline_at <= now\(\)/)
  assert.match(source, /deadline_at is null or deadline_at > now\(\)/)
  assert.match(source, /scoreTimedOutBoard\(snapshot\.pairs, progress\.placements, snapshot\.points\)/)
  assert.match(source, /!forceTimedOut && terminalReason === 'submitted' && pair\.correct/)
  assert.match(source, /!forceTimedOut && boardCompleteIsCorrect/)
  assert.match(source, /attempt\.terminalSource === 'expiry' && attempt\.deadlineAt !== null/)
  assert.match(source, /timedOut: true/)
  assert.match(source, /'submitted', 'expiry', version - 1, true/)
  assert.match(source, /case when \$6(::boolean)? then coalesce\(deadline_at, expires_at\) else now\(\) end/)
})

test('Match client does not treat factual timeout placements as an adaptivity success', () => {
  const source = read('app/games/match/page.tsx')
  assert.match(source, /!result\.timedOut && boardSucceeded\(result\.correctCount, result\.total\)/)
})

test('deadline is immutable and indexed without changing historical attempt expiry', () => {
  const migration = read('db/048_match_timer_deadline.sql')
  assert.match(migration, /add column if not exists deadline_at timestamptz/i)
  assert.match(migration, /board_attempts_deadline_after_open_check/i)
  assert.match(migration, /board_attempts_open_deadline_idx/i)
  assert.match(migration, /new\.deadline_at is distinct from old\.deadline_at/i)
  assert.doesNotMatch(migration, /\bdrop\s+(table|column|constraint|index)\b|\bdelete\s+from\b/i)
})
