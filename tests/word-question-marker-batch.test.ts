import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

test('word/question recovers the global open attempt before active-release selection', () => {
  const src = read('app/api/word/question/route.ts')
  const recovery = src.indexOf('const recovery = await resumeOrClosePending()')
  const activeReleasePool = src.indexOf('ci.content_release_id = c.active_content_release_id')
  assert.ok(recovery >= 0)
  assert.ok(activeReleasePool > recovery, 'an old published-release attempt must resume before the new release pool is read')
  assert.match(src, /loadPendingWordServeAnchor/)
  assert.match(src, /remainingTimeSeconds: anchor\.remainingTimeSeconds/)
})

test('word/question treats a marker insert conflict as an enrollment-level recovery race', () => {
  const src = read('app/api/word/question/route.ts')
  const inserted = src.indexOf("outcome.outcome === 'inserted'")
  const recovery = src.indexOf('const racedRecovery = await resumeOrClosePending()', inserted)
  assert.ok(inserted >= 0 && recovery > inserted)
  assert.match(src, /DIFFERENT item under the new global/)
  assert.doesNotMatch(src, /resolveWordTokenAnchor\(sql/)
})
