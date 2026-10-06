import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string) => readFileSync(root + path, 'utf8').replace(/\r\n/g, '\n')
const migration = read('db/054_partial_release_publication.sql')
const schema = read('db/schema.sql')

test('migration 054 is additive and matches the canonical schema block exactly', () => {
  const marker = '-- Migration 054: publish one immutable release with a six-game ready/blocked'
  const start = schema.lastIndexOf(marker)
  assert.notEqual(start, -1, 'schema.sql must include migration 054')
  assert.equal(schema.slice(start), migration)
  assert.doesNotMatch(migration, /\b(drop|truncate)\b|\bdelete\s+from\b/i)
  assert.doesNotMatch(migration, /alter\s+table\s+\S+\s+disable\s+trigger/i)
})

test('active pointer requires a complete ready-or-blocked manifest and a paired Quiz', () => {
  const guard = migration.match(/create or replace function validate_active_content_release\(\)[\s\S]*?\n\$\$;/i)?.[0]
  assert.ok(guard, 'active-release pointer guard must be defined')
  assert.match(guard, /v_game_count <> 6 or v_terminal_count <> 6/)
  assert.match(guard, /status in \('ready', 'blocked'\)/)
  assert.match(guard, /v_quiz_normal_status is distinct from v_quiz_rapid_status/)
  assert.match(guard, /v_timer_ready_count < 1/)
  assert.match(guard, /'quiz-normal', 'match', 'choose-word', 'crossword'/)
})

test('publication writes six statuses before atomically publishing and swapping the pointer', () => {
  const publish = migration.match(/create or replace function publish_content_release\([\s\S]*?\n\$\$;/i)?.[0]
  assert.ok(publish, 'publication function must be defined')
  assert.match(publish, /if cardinality\(v_selected_source_ids\) < 2 then/)
  assert.match(publish, /v_match_playable >= 6/)
  assert.match(publish, /v_mcq_playable = v_mcq_reviewed/)
  assert.match(publish, /values\s*\([\s\S]*?'quiz-normal'[\s\S]*?'quiz-rapid'[\s\S]*?'match'[\s\S]*?'choose-word'[\s\S]*?'connections'[\s\S]*?'crossword'/)
  assert.match(publish, /'ready'\s+else\s+'blocked'/)
  assert.ok(publish.indexOf('insert into content_release_game_status') < publish.indexOf('published_at = now()'))
  assert.ok(publish.indexOf('published_at = now()') < publish.indexOf('set active_content_release_id = p_release_id'))
  assert.ok(publish.indexOf('set active_content_release_id = p_release_id') < publish.indexOf('set status = \'retired\''))
})

test('Choose Word readiness counts only the exact four-option payload the route can serve', () => {
  const publish = migration.match(/create or replace function publish_content_release\([\s\S]*?\n\$\$;/i)?.[0]
  assert.ok(publish, 'publication function must be defined')
  const wordRows = publish.match(/with word_rows as \([\s\S]*?\n  from word_rows;/i)?.[0]
  assert.ok(wordRows, 'Choose Word readiness must be computed from a guarded row set')

  assert.match(wordRows, /case when jsonb_typeof\(ci\.distractors\) = 'array' then[\s\S]*?jsonb_array_length\(ci\.distractors\) >= 3/)
  assert.match(wordRows, /jsonb_array_elements\(\s*case when jsonb_typeof\(ci\.distractors\) = 'array'[\s\S]*?else '\[\]'::jsonb end\s*\)[\s\S]*?with ordinality as d\(value, ordinal\)/)
  assert.match(wordRows, /where d\.ordinal <= 3/)
  assert.match(wordRows, /jsonb_typeof\(d\.value\) = 'string'/)
  assert.match(wordRows, /btrim\(d\.value #>> '\{\}'\) <> ''/)
  assert.match(wordRows, /count\(distinct d\.value #>> '\{\}'\) = 3/)
  assert.match(wordRows, /count\(\*\) filter \(where \(d\.value #>> '\{\}'\) = ci\.term\) = 0/)
  assert.match(wordRows, /where reviewed_at is not null and retired_at is null and options_valid/)
  assert.match(publish, /v_word_status := case when v_word_playable >= 1 then 'ready' else 'blocked' end/)
  assert.doesNotMatch(publish, /v_word_playable\s*=\s*v_word_reviewed/)
})

test('Quiz readiness counts only renderable and server-scoreable MCQs', () => {
  const publish = migration.match(/create or replace function publish_content_release\([\s\S]*?\n\$\$;/i)?.[0]
  assert.ok(publish, 'publication function must be defined')
  const mcqCount = publish.slice(publish.indexOf('-- A quiz is ready'), publish.indexOf('into v_mcq_generated'))
  assert.match(mcqCount, /btrim\(ci\.id\) <> ''/)
  assert.match(mcqCount, /btrim\(ci\.stem\) <> ''/)
  assert.match(mcqCount, /case when jsonb_typeof\(ci\.options\) = 'array' then[\s\S]*?jsonb_array_length\(ci\.options\) >= 2/)
  assert.match(mcqCount, /jsonb_typeof\(option_value\.value\) = 'string'/)
  assert.match(mcqCount, /btrim\(option_value\.value #>> '\{\}'\) <> ''/)
  assert.match(mcqCount, /count\(distinct option_value\.value #>> '\{\}'\)[\s\S]*?= jsonb_array_length\(ci\.options\)/)
  assert.match(mcqCount, /jsonb_array_elements\(\s*case when jsonb_typeof\(ci\.options\) = 'array'[\s\S]*?else '\[\]'::jsonb end\s*\)/)
  assert.match(mcqCount, /ci\.answer >= 0/)
  assert.match(mcqCount, /ci\.answer < jsonb_array_length\(ci\.options\)/)
})

test('board readiness counts valid boards without letting malformed siblings poison the game', () => {
  const publish = migration.match(/create or replace function publish_content_release\([\s\S]*?\n\$\$;/i)?.[0]
  assert.ok(publish, 'publication function must be defined')

  const connectionsEnd = publish.indexOf('into v_connections_total, v_connections_ready')
  const connections = publish.slice(publish.lastIndexOf('\n  select\n', connectionsEnd), connectionsEnd)
  assert.match(connections, /select count\(\*\) from connection_board_groups bg where bg\.board_id = b\.id\) = 4/)
  assert.match(connections, /having count\(gm\.content_item_id\) <> 4/)
  assert.match(connections, /count\(distinct gm\.content_item_id\)[\s\S]*?= 16/)
  assert.match(connections, /cg\.content_release_id is distinct from p_release_id/)
  assert.match(connections, /cg\.label is null[\s\S]*?btrim\(cg\.label\) = ''/)
  assert.match(connections, /ci\.content_release_id is distinct from p_release_id/)
  assert.match(connections, /ci\.kind <> 'term_definition'/)
  assert.match(connections, /ci\.reviewed_at is null/)
  assert.match(publish, /v_connections_status := case when v_connections_ready >= 1 then 'ready' else 'blocked' end/)

  const crosswordEnd = publish.indexOf('into v_crossword_total, v_crossword_ready')
  const crossword = publish.slice(publish.lastIndexOf('\n  select\n', crosswordEnd), crosswordEnd)
  assert.match(crossword, /b\.width > 0[\s\S]*?b\.height > 0/)
  assert.match(crossword, /ce\.x >= 0[\s\S]*?ce\.y >= 0/)
  assert.match(crossword, /ce\.direction in \('H', 'V'\)/)
  assert.match(crossword, /ce\.x \+ char_length\(ce\.fragment\) <= b\.width/)
  assert.match(crossword, /ce\.y \+ char_length\(ce\.fragment\) <= b\.height/)
  assert.match(crossword, /count\(\*\) = count\(distinct ce\.content_item_id\)/)
  assert.match(crossword, /count\(\*\) = count\(distinct ce\.ordinal\)/)
  assert.doesNotMatch(crossword, /ce\.ordinal\s*(?:>=|>)\s*[01]/)
  assert.match(crossword, /count\(distinct ci\.source_id\)[\s\S]*?>= 2/)
  assert.match(crossword, /having count\(\*\) > v_source_cap/)
  assert.match(publish, /v_crossword_status := case when v_crossword_ready >= 1 then 'ready' else 'blocked' end/)
  assert.doesNotMatch(publish, /v_connections_ready\s*=\s*v_connections_total/)
  assert.doesNotMatch(publish, /v_crossword_ready\s*=\s*v_crossword_total/)

  const releasePreview = read('lib/content/releases.ts')
  assert.match(releasePreview, /ci\.kind = 'term_definition' and ci\.term is not null and btrim\(ci\.term\) <> ''/)
  assert.match(releasePreview, /ce\.direction = 'H' and \(ce\.y >= b\.height or ce\.x \+ char_length\(ce\.fragment\) > b\.width\)/)
  assert.match(releasePreview, /ce\.direction = 'V' and \(ce\.x >= b\.width or ce\.y \+ char_length\(ce\.fragment\) > b\.height\)/)

  const crosswordRoute = read('app/api/crossword/board/route.ts')
  assert.match(crosswordRoute, /ci\.kind is distinct from 'term_definition'/)
  assert.match(crosswordRoute, /ce\.direction = 'H' and ce\.x \+ char_length\(ce\.fragment\) > b\.width/)
  assert.match(crosswordRoute, /ce\.direction = 'V' and ce\.y \+ char_length\(ce\.fragment\) > b\.height/)
  assert.match(crosswordRoute, /ce\.x >= b\.width[\s\S]*ce\.y >= b\.height/)
  assert.doesNotMatch(crosswordRoute, /ce\.ordinal\s*(?:>=|>)\s*[01]/)
})

test('published game statuses are frozen against insert, update and delete', () => {
  assert.match(migration, /before insert or update or delete on content_release_game_status/i)
  assert.match(migration, /Published release % game status is immutable/)
})
