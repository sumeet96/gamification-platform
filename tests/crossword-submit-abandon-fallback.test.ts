// Covers the abandon-path fallback in app/api/crossword/submit/route.ts's
// events.course_id resolution.
//
// THE BUG (MED finding, 21 Aug 2026 adversarial review): a transient
// resolveCurrentStudentCourseId() 'error' hard-503'd unconditionally,
// including on the ABANDON path -- app/games/crossword/page.tsx's
// exitMidRound() fires completeBoard('abandoned', { keepalive: true }) and
// returns WITHOUT ever reading the response (the page is unloading), so
// there is no retry. A 503 there means no `board_complete` row is EVER
// written, and for a student_id-filtered read-back (crossword-lever.ts's
// timing-dose reconstruction) a missing row is exactly as invisible as a
// null-attributed one -- so the 503 bought nothing on that path while
// costing the row outright. The interactive 'solved' path DOES retry
// (retryComplete) so its 503 is correct and must stay; 'check' never touches
// this at all and must also keep the 503.
//
// THE FIX: `isAbandonComplete` (kind === 'complete' && terminal_reason ===
// 'abandoned') is the only signal available to tell the two apart -- there
// is no server-visible keepalive marker. On that path only, a transient
// 'error' now retries with an independent query (NOT a second call to
// resolveCurrentStudentCourseId, which is wrapped in React's cache() and
// would just replay the same cached rejection) and, if still unresolved,
// falls back to an anonymous write (student_id = null, course_id = null
// together, never one without the other -- db/032's CHECK forbids it)
// instead of returning nothing.
//
// WHY THIS IS A SOURCE-TEXT TEST, NOT AN EXECUTION TEST -- same reasoning as
// tests/signup-route-invite-gate.test.ts: the route imports next/headers
// (via lib/auth/current-student.ts) and @neondatabase/serverless, both of
// which fail to resolve under plain `node --test` with no bundler. This
// cannot prove the route writes a row at runtime; it catches exactly the
// class of regression an adversarial review already found once: the abandon
// path reverting to an unconditional 503, the interactive/'check' paths
// losing their hard-fail, or a "retry" that is actually a no-op cache hit.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROUTE = 'app/api/crossword/submit/route.ts'
const src = readFileSync(ROUTE, 'utf8')

test('the abandon signal is derived from kind + terminal_reason, not a made-up client flag', () => {
  assert.match(src, /const isAbandonComplete = kind === 'complete' && body\.terminal_reason === 'abandoned'/,
    `${ROUTE} must gate the fallback on kind === 'complete' && body.terminal_reason === 'abandoned' -- ` +
    `there is no other server-visible signal that distinguishes the fire-and-forget abandon request ` +
    `from an interactive completion.`)
})

test("'check' and the interactive 'solved' path still hard-503 on a transient course-resolution error", () => {
  // Was a {0,N} char-distance window, bumped twice (700 -> 2200) as the branch
  // grew a retry and then a token fallback -- a number that has to be raised
  // every time the code lengthens is a test that will eventually be widened
  // until it asserts nothing. Extracting the branch body and asserting the 503
  // lies INSIDE it is strictly tighter than any window (it cannot match a 503
  // belonging to a later branch) and does not rot.
  const block = src.match(/if \(courseResult\.reason === 'error' && !isAbandonComplete\) \{([\s\S]*?)\n      \} else if/)
  assert.ok(block, `${ROUTE} must have the non-abandon branch`)
  assert.match(block![1],
    /status: 503 \}\)/,
    `${ROUTE} must still return 503 when the failure is not on the abandon path -- 'check' and ` +
    `completeBoard('solved') both await the response and can retry.`)
})

test('the abandon path never 503s and never returns early -- it falls through to the insert', () => {
  const block = src.match(/if \(courseResult\.reason === 'error' && isAbandonComplete\) \{([\s\S]*?)\n      \} else \{/)
  assert.ok(block, `${ROUTE} must have an isAbandonComplete branch distinct from the hard-503 branch`)
  const body = block![1]
  assert.doesNotMatch(body, /status: 503/, 'the abandon branch must never respond 503 -- the client never reads it')
  assert.doesNotMatch(body, /return Response\.json/,
    'the abandon branch must fall through to the board_complete insert, never return early, or the row is still lost')
})

test('the abandon-path retry is an independent query, not a second call to the cache()-wrapped resolver', () => {
  const block = src.match(/if \(courseResult\.reason === 'error' && isAbandonComplete\) \{([\s\S]*?)\n      \} else \{/)
  assert.ok(block)
  const body = block![1]
  // This used to assert the retry contained a literal `select course_id from
  // course_enrollments` -- an inlined copy of the resolver's own SELECT. That
  // copy was deliberately removed: the ordering that picks a student's ACTIVE
  // course (rather than merely their oldest) must have exactly one definition,
  // or the retry silently attributes the event to a course the student was not
  // playing. The invariant was never "inline the SQL"; it was "run a real
  // second query instead of replaying a memoized rejection".
  assert.match(body, /resolveActiveCourseIdUncached\(/,
    'the retry must go through the uncached resolver, which runs a genuine second query')
  assert.doesNotMatch(body, /resolveCurrentStudentCourseId\(\)/,
    'resolveCurrentStudentCourseId is wrapped in React cache() (lib/auth/current-student.ts) -- calling ' +
    'it again in the same request replays the SAME cached rejection instantly, it is not a real retry')
})

test('resolveActiveCourseIdUncached really is uncached, or the retry above is not a retry', () => {
  // The whole abandon-path fallback rests on this. If someone later wraps this
  // export in cache() for consistency with its neighbours, the retry silently
  // becomes a no-op replaying the first failure, and board_complete rows start
  // losing attribution again -- with every other test here still green.
  const resolverSrc = readFileSync(
    fileURLToPath(new URL('../lib/auth/current-student.ts', import.meta.url)),
    'utf8'
  )
  const decl = resolverSrc.match(/export async function resolveActiveCourseIdUncached[\s\S]*?\n\}/)
  assert.ok(decl, 'lib/auth/current-student.ts must export resolveActiveCourseIdUncached')
  assert.doesNotMatch(decl![0], /\bcache\(/,
    'resolveActiveCourseIdUncached must NOT be wrapped in React cache() -- being uncached is its whole purpose')
  // And it must honour the active-course preference exactly like the cached
  // path, or the two disagree about which course is active.
  assert.ok(
    decl![0].includes('order by (course_id::text = ${requested}) desc, enrolled_at asc'),
    'the uncached resolver must use the same active-course ordering as resolveActiveEnrollment'
  )
})

test('a still-failed abandon-path retry nulls student_id, never leaving student_id set with course_id null', () => {
  const block = src.match(/if \(courseResult\.reason === 'error' && isAbandonComplete\) \{([\s\S]*?)\n      \} else \{/)
  assert.ok(block)
  const body = block![1]
  // Three-step order, pinned exactly (2 Sep 2026): DB retry, then the signed
  // token's serve-time course, and only then anonymise. Anonymising before
  // consulting the token would throw away a verified attribution we already
  // hold -- and an anonymous crossword row is invisible to the student_id-
  // filtered read-backs in crossword-lever.ts and crossword-serve-anchor.ts.
  assert.match(body, /if \(retryCourseId\) \{\s*courseId = retryCourseId\s*\} else if \(tokenPayload\.courseId\) \{[\s\S]*?courseId = tokenPayload\.courseId\s*\} else \{[\s\S]*?studentIdForInsert = null/,
    'on a failed retry the abandon path must try the signed token before anonymising, and only then ' +
    "null studentIdForInsert -- db/032's CHECK forbids student_id set with course_id null")
})

test("the interactive path retries via resolveActiveCourseIdUncached before 503-ing, and never nulls student_id", () => {
  // Companion fix (1 Sep 2026): the interactive path used to hard-503 on the
  // FIRST transient failure, because resolveCurrentStudentCourseId() is
  // cache()-wrapped and a same-request second call would just replay the
  // memoized rejection -- so it never even attempted a real retry. It now
  // makes one genuine attempt via the same uncached resolver the abandon path
  // uses, but -- unlike the abandon path -- must NEVER fall back to nulling
  // studentIdForInsert: board_complete rows on this path are read back
  // student_id-filtered by resolveCrosswordTimeWindowSeconds and by
  // check_spent/board_served in crossword-serve-anchor.ts, so an anonymous
  // row would be invisible to both and corrupt the time-dose record and the
  // check-budget gate. A still-failed retry must still 503, exactly as before.
  const block = src.match(/if \(courseResult\.reason === 'error' && !isAbandonComplete\) \{([\s\S]*?)\n      \} else if/)
  assert.ok(block, `${ROUTE} must have the non-abandon hard-fail branch`)
  const body = block![1]
  assert.match(body, /resolveActiveCourseIdUncached\(/,
    'the interactive path must retry via the uncached resolver before giving up')
  assert.doesNotMatch(body, /await resolveCurrentStudentCourseId\(\)/,
    'a second call to the cache()-wrapped resolver would just replay the same memoized rejection')
  assert.doesNotMatch(body, /studentIdForInsert = null/,
    'the interactive path must never anonymise on a failed retry -- that is deliberately the abandon ' +
    "path's behaviour only; here the row must be dropped (503) rather than written unattributed")
  assert.match(body, /if \(retryCourseId\) \{\s*courseId = retryCourseId\s*\} else if \(tokenPayload\.courseId\) \{[\s\S]*?courseId = tokenPayload\.courseId\s*\} else \{[\s\S]*?status: 503/,
    'on a failed retry the branch must consult the signed token, and 503 only when that is absent too -- ' +
    'the 503 itself is unchanged from the pre-fix behaviour')
})

test("'no-session' stays an unconditional hard 401, not gated by the abandon signal", () => {
  assert.match(src,
    /if \(courseResult\.reason === 'no-session'\) \{[\s\S]{0,700}status: 401 \}\)/,
    `${ROUTE} must keep 'no-session' as a plain 401 -- genuine auth failures are never eligible for the ` +
    `anonymized fallback, abandon path or not.`)
  assert.doesNotMatch(src, /reason === 'no-session'[^)]*isAbandonComplete/,
    "the no-session branch must not reference isAbandonComplete at all")
})
