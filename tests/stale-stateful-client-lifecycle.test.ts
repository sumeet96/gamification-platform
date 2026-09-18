// The stale-attempt finalizer writes the linked terminal board_complete and
// round_stop rows. These page guards ensure the fast client abandon path does
// not write a second, unlinked round_stop through GameContext.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const pages = [
  'app/games/connections/page.tsx',
  'app/games/crossword/page.tsx',
] as const

function abandonFunction(source: string): string {
  const match = source.match(/function abandonInFlightBoard\(\) \{([\s\S]*?)\n  \}/)
  assert.ok(match, 'each stateful board page must retain one shared abandon callback')
  return match[1]
}

for (const page of pages) {
  test(`${page}: the server finalizer, not the client, owns abandonment round_stop`, () => {
    const abandon = abandonFunction(readFileSync(page, 'utf8'))
    assert.match(abandon, /completeBoard\('abandoned', \{ keepalive: true \}\)/,
      'the client must still make its best-effort keepalive terminal request')
    assert.doesNotMatch(abandon, /\babandonRound\(/,
      'the client must not independently emit round_stop after the terminal finalizer request')
  })
}
