import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string) => readFileSync(root + path, 'utf8')

test('Connections candidate pool excludes mixed malformed boards before least-recent selection', () => {
  const source = read('app/api/connections/board/route.ts')
  const candidateQuery = source.slice(source.indexOf('let allBoards'), source.indexOf('if (allBoards.length === 0)'))

  assert.match(candidateQuery, /count\(\*\) from connection_board_groups[\s\S]*= 4/)
  assert.match(candidateQuery, /count\(distinct cbg\.group_id\)[\s\S]*= 4/)
  assert.match(candidateQuery, /count\(distinct cbg\.ordinal\)[\s\S]*= 4/)
  assert.match(candidateQuery, /cbg\.ordinal not between 0 and 3/)
  assert.match(candidateQuery, /having count\(gm\.content_item_id\) <> 4/)
  assert.match(candidateQuery, /count\(distinct gm\.content_item_id\)[\s\S]*= 16/)
  assert.match(candidateQuery, /ci\.kind <> 'term_definition'/)
  assert.match(candidateQuery, /ci\.term is null or btrim\(ci\.term\) = ''/)
  assert.match(candidateQuery, /cg\.label is null or btrim\(cg\.label\) = ''/)
  assert.ok(candidateQuery.indexOf('count(distinct gm.content_item_id)') < source.indexOf('const selection = selectConnectionsBoard'),
    'selection must only see boards that already satisfy the 4×4 payload geometry')
})

test('Crossword candidate pool excludes malformed geometry and entries before selection', () => {
  const source = read('app/api/crossword/board/route.ts')
  const candidateQuery = source.slice(source.indexOf('let allBoardRows'), source.indexOf('if (allBoardRows.length === 0)'))

  assert.match(candidateQuery, /b\.width > 0 and b\.height > 0/)
  assert.match(candidateQuery, /count\(\*\) from crossword_entries[\s\S]*>= 6/)
  assert.match(candidateQuery, /count\(distinct ci\.source_id\)[\s\S]*>= 2/)
  assert.match(candidateQuery, /count\(distinct ce\.content_item_id\) = count\(\*\)/)
  assert.match(candidateQuery, /having count\(\*\) > case cardinality/)
  assert.match(candidateQuery, /ci\.kind is distinct from 'term_definition'/)
  assert.match(candidateQuery, /ce\.clue is null or btrim\(ce\.clue\) = ''/)
  assert.match(candidateQuery, /ce\.fragment is null or btrim\(ce\.fragment\) = ''/)
  assert.match(candidateQuery, /ce\.x < 0 or ce\.x >= b\.width or ce\.y < 0 or ce\.y >= b\.height/)
  assert.match(candidateQuery, /ce\.direction not in \('H', 'V'\)/)
  assert.match(candidateQuery, /ce\.direction = 'H' and ce\.x \+ char_length\(ce\.fragment\) > b\.width/)
  assert.match(candidateQuery, /ce\.direction = 'V' and ce\.y \+ char_length\(ce\.fragment\) > b\.height/)
  assert.ok(candidateQuery.indexOf("ce.direction not in ('H', 'V')") < source.indexOf('const selection = selectCrosswordBoard'),
    'selection must only see boards whose rendered entries fit the grid')
})

test('Crossword does not treat its zero-based authoring ordinal as the emitted clue number', () => {
  const source = read('app/api/crossword/board/route.ts')
  const candidateQuery = source.slice(source.indexOf('let allBoardRows'), source.indexOf('if (allBoardRows.length === 0)'))
  assert.doesNotMatch(candidateQuery, /ce\.ordinal\s*[>=<]/)
  assert.match(source, /computeClueNumbers\(rows\.map\(/)
  assert.match(source, /ordinal: clueNumbers\.get\(r\.content_item_id\)/)
})
