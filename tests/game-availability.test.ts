import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const read = (...path: string[]) => readFileSync(join(ROOT, ...path), 'utf8')

test('active release availability requires published ready manifest rows and keeps legacy attempts resumable', () => {
  const source = read('lib', 'content', 'game-availability.ts')

  assert.match(source, /r\.id = c\.active_content_release_id/)
  assert.match(source, /r\.published_at is not null/)
  assert.match(source, /content_release_game_status gs on gs\.release_id = r\.id/)
  assert.match(source, /row\.status === 'ready'/)
  assert.match(source, /ready\.has\('quiz-normal'\) && ready\.has\('quiz-rapid'\)/)
  assert.match(source, /a\.consumed_event_id is null and a\.invalidated_at is null/)
  assert.match(source, /\) as quiz_game_type/)
  assert.match(source, /games\.quiz\.resumeMode = resumableRows\[0\]\.quiz_game_type === 'quiz-rapid'/)
  const quizPending = source.slice(source.indexOf('select 1 from quiz_serve_anchors'), source.indexOf(') as quiz,'))
  assert.doesNotMatch(quizPending, /a\.expires_at > clock_timestamp\(\)/)
  assert.doesNotMatch(quizPending, /a\.deadline_at is null or a\.deadline_at > clock_timestamp\(\)/)
  assert.match(source, /a\.game_type = 'match' and a\.state = 'open'/)
  assert.match(source, /a\.game_type = 'connections' and a\.state = 'open'/)
  assert.match(source, /a\.game_type = 'crossword' and a\.state = 'open'/)
  const resumableQueries = source.slice(source.indexOf('select 1 from quiz_serve_anchors'), source.indexOf('`\) as ResumableRow\[\]'))
  assert.doesNotMatch(resumableQueries, /expires_at > clock_timestamp\(\)/)
  assert.doesNotMatch(resumableQueries, /deadline_at is null or .*deadline_at > clock_timestamp\(\)/)
  assert.match(source, /error: 'game unavailable'[\s\S]*status: 409/)
})

test('new-start gates run only after each game has recovered an issued attempt', () => {
  const quizPool = read('app', 'api', 'questions', 'route.ts')
  const quizServe = read('app', 'api', 'questions', 'serve', 'route.ts')
  const word = read('app', 'api', 'word', 'question', 'route.ts')
  const match = read('app', 'api', 'match', 'board', 'route.ts')
  const connections = read('app', 'api', 'connections', 'board', 'route.ts')
  const crossword = read('app', 'api', 'crossword', 'board', 'route.ts')

  assert.ok(quizPool.indexOf('const pending = await loadPendingQuizServeAnchor') < quizPool.indexOf('const availability = await getCourseGameAvailability'))
  assert.match(quizPool, /if \(pending\.outcome === 'found'\) \{[\s\S]*questions: \[pending\.anchor\.question\]/)
  assert.ok(quizServe.indexOf('const recovery = await resumeOrClosePending()') < quizServe.indexOf('const availability = await getCourseGameAvailability'))
  assert.ok(word.indexOf('const recovery = await resumeOrClosePending()') < word.indexOf('const availability = await getCourseGameAvailability'))
  assert.ok(match.indexOf('if (currentAttempt) {') < match.indexOf('const availability = await getCourseGameAvailability'))
  assert.ok(connections.indexOf("openAttempt.scoringSnapshot.gameType === 'connections'") < connections.indexOf('const availability = await getCourseGameAvailability'))
  assert.ok(crossword.indexOf("openAttempt.scoringSnapshot.gameType === 'crossword'") < crossword.indexOf('const availability = await getCourseGameAvailability'))
})

test('Match candidate cache is release-keyed and dashboard/API use the shared read model', () => {
  const match = read('app', 'api', 'match', 'board', 'route.ts')
  const endpoint = read('app', 'api', 'games', 'availability', 'route.ts')

  assert.match(match, /releaseId: string/)
  assert.match(match, /matchCandidatesCache\.releaseId === activeReleaseId/)
  assert.match(match, /matchCandidatesCache = \{ courseId, releaseId: activeReleaseId/)
  assert.match(endpoint, /getCurrentStudentGameAvailability\(\)/)
  assert.equal((endpoint.match(/Cache-Control': 'private, no-store, max-age=0'/g) ?? []).length, 2)
})
