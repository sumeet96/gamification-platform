import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const root = process.cwd()
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8')

test('Match serve replays the immutable open-attempt snapshot before selecting a new board', () => {
  const source = read('app/api/match/board/route.ts')
  assert.match(source, /loadCurrentBoardAttempt\(sql, \{ studentId: student\.id, courseId, gameType: 'match' \}\)/)
  assert.match(source, /scoringSnapshot,/)
  assert.match(source, /progressVersion: currentAttempt\.currentProgressVersion/)
})

test('Match placement writes are versioned full snapshots and terminal requests contain no client score or terminal reason', () => {
  const page = read('app/games/match/page.tsx')
  assert.match(page, /action: 'progress'/)
  assert.match(page, /progress_version: progressVersionRef\.current \+ 1/)
  assert.match(page, /placements: snapshot/)
  assert.match(page, /placementQueueRef\.current = placementQueueRef\.current\.then\(send, send\)/)
  const terminalBody = page.slice(page.indexOf("action: opts?.terminalReason === 'abandoned' ? 'abandon' : 'submit'"), page.indexOf('}),\n      })', page.indexOf("action: opts?.terminalReason === 'abandoned' ? 'abandon' : 'submit'")))
  assert.doesNotMatch(terminalBody, /terminal_reason|round_net_before|time_taken_ms|submission:/)
})

test('Match finalization is one claimed-attempt CTE with linked terminal records and zero abandoned payouts', () => {
  const source = read('app/api/match/submit/route.ts')
  assert.match(source, /with event_ids as \([\s\S]*?claimed as \([\s\S]*?update board_attempts/)
  assert.match(source, /and state='open' and current_progress_version=\$5/)
  assert.match(source, /board_attempt_id/)
  assert.match(source, /round_stop_event_id=case when \$10(::boolean)? then \(select stop_id from event_ids\)/)
  assert.match(source, /terminalReason === 'submitted' && pair\.correct \? snapshot\.points\.perPair : 0/)
  assert.match(source, /terminalSource === 'expiry'/)
})
