// Regression guard for the /api/auth/me active-course ordering bug (P3, 1 Sep
// 2026): the route used to run its own `left join course_enrollments` with NO
// ordering, so a student enrolled in more than one course got an ARBITRARY
// enrollment's arm rather than the one for their active course. Multi-course
// support shipped this month, so this was live.
//
// The fix is NOT "add `order by enrolled_at asc` to the route's own query" --
// that still disagrees with resolveActiveEnrollment's ordering (active/
// requested course first, THEN oldest -- lib/auth/current-student.ts:57-103),
// so a dual-enrolled student who switched to their newer course would still
// get the wrong arm. The fix is deduplication: the route now reads the arm
// through getCurrentStudentArm(), the same cache()-wrapped resolver every
// other arm-consuming route already uses, instead of hand-rolling a second
// copy of the ordering.
//
// WHY THIS IS A SOURCE-TEXT TEST AND NOT AN EXECUTION TEST
//
// app/api/auth/me/route.ts imports next/server and lib/auth/current-student.ts
// imports next/headers; `npm test` is plain `node --test` with no bundler or
// resolver, so importing either fails outright, and a student-with-two-
// enrollments fixture would need a live (or mocked) Neon connection this
// project's test setup does not provide. Adding either would mean adding test
// tooling, which AGENTS.md forbids. So, in the same style as
// tests/active-course.test.ts and tests/courses-join-route.test.ts, this
// asserts on the route's and the resolver's source text instead.
//
// KNOW WHAT THIS DOES NOT DO. It cannot prove that a student seeded with two
// enrollments in different courses -- one where the arbitrary/first-by-
// insertion row differs from the active-course row -- actually gets the
// active course's arm back over HTTP. It catches exactly the thing the bug
// was: the route running its own unordered (or `enrolled_at`-only) enrollment
// lookup instead of delegating to the one place the active-course ordering
// lives. The real end-to-end check is a browser or curl against a running
// instance with such a student seeded, which belongs in the pre-deploy
// rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ROUTE = 'app/api/auth/me/route.ts'
const RESOLVER = 'lib/auth/current-student.ts'
const routeSrc = readFileSync(ROUTE, 'utf8')
const resolverSrc = readFileSync(RESOLVER, 'utf8')

test('the me route no longer runs its own course_enrollments join', () => {
  assert.doesNotMatch(
    routeSrc,
    /left join course_enrollments/,
    `${ROUTE} must not hand-roll its own enrollment join -- that query had no ORDER BY and returned an ` +
      `arbitrary course's arm for a dual-enrolled student`
  )
  assert.doesNotMatch(
    routeSrc,
    /ce\.experimental_arm|from course_enrollments/,
    `${ROUTE} must not select experimental_arm directly; it must go through getCurrentStudentArm()`
  )
})

test('the me route delegates the arm lookup to getCurrentStudentArmResult()', () => {
  // Widened P3 fix (1 Sep 2026): the route used to read the arm via
  // getCurrentStudentArm(), which collapses a genuine DB lookup error into
  // the SAME null it returns for "never assigned" -- so a transient Neon
  // error produced 200 { arm: null }, indistinguishable from a genuinely
  // unassigned student, and downstream a time-tight student could play
  // untimed while their events stayed labelled time-tight. The route now
  // uses getCurrentStudentArmResult(), which keeps the error apart (see its
  // header in lib/auth/current-student.ts) so this route can return 500
  // instead of a silently-wrong 200.
  assert.match(
    routeSrc,
    /import \{ getCurrentStudent, getCurrentStudentArmResult \} from '@\/lib\/auth\/current-student'/,
    `${ROUTE} must import getCurrentStudentArmResult alongside getCurrentStudent`
  )
  // The CALL is pinned, not its syntactic form. It is currently awaited inside
  // a Promise.all alongside the name lookup (see the next test for why), and
  // pinning `const armResult = await ...` would fail on that refactor while
  // the behaviour under test was still correct. The import line reads
  // `getCurrentStudentArmResult }`, not `getCurrentStudentArmResult()`, so
  // this matches the call site only.
  assert.match(
    routeSrc,
    /getCurrentStudentArmResult\(\)/,
    `${ROUTE} must read the arm via getCurrentStudentArmResult(), the error-aware resolver, instead of the ` +
      `plain getCurrentStudentArm() that collapses a lookup error into arm: null`
  )
})

test('the me route treats an arm lookup error as a failure, not arm: null', () => {
  assert.match(
    routeSrc,
    /if \(!armResult\.ok\)/,
    `${ROUTE} must branch on armResult.ok and refuse to fall through to arm: null on a lookup error`
  )
})

test('the me route resolves the arm INSIDE the lookup guard, not after it', () => {
  // The single-join version this route used to have was written that way on
  // purpose: a bare name lookup followed by a SEPARATE, UNGUARDED arm query
  // meant a DB error on the second one threw uncaught instead of the JSON 500
  // this route's callers depend on (the dashboard's logout control keys off
  // the 401-vs-500 distinction). Deduplicating onto getCurrentStudentArm()
  // re-split the queries, so the guard has to be re-established explicitly --
  // hence Promise.all inside the try rather than a trailing await.
  //
  // Scoped to the guard BODY rather than comparing indexOf offsets across the
  // whole file: the route's header comment names getCurrentStudentArm() too,
  // so a naive first-occurrence search finds the prose, not the call. (This
  // still cannot tell a call inside the try from a mention in a comment inside
  // the try -- an accepted limit of a source-text test.)
  const guardOpen = routeSrc.indexOf('try {')
  const guardClose = routeSrc.indexOf('catch (err)')
  assert.ok(guardOpen !== -1 && guardClose !== -1, `${ROUTE} must keep its try/catch lookup guard`)
  const guardBody = routeSrc.slice(guardOpen, guardClose)
  assert.match(
    guardBody,
    /getCurrentStudentArmResult\(\)/,
    `${ROUTE} must resolve the arm inside the try/catch, so a lookup failure returns the JSON 500 this ` +
      `route promises instead of escaping as an uncaught error`
  )
})

test('the me route still reads the student name from a plain students lookup', () => {
  assert.match(
    routeSrc,
    /select name from students where id = \$\{current\.id\}/,
    `${ROUTE} must keep selecting name from students -- that part of the original query was correct`
  )
})

test('the me route never reintroduces a bare enrolled_at-only ordering', () => {
  // A naive fix would add `order by enrolled_at asc limit 1` to the route's own
  // query -- that still disagrees with resolveActiveEnrollment's
  // active-course-first ordering below, so a dual-enrolled student who
  // switched courses would still get the wrong arm.
  assert.doesNotMatch(
    routeSrc,
    /order by enrolled_at/,
    `${ROUTE} must not order by enrolled_at alone -- that ignores the active/requested course and would ` +
      `still be wrong for a student who switched courses`
  )
})

test('resolveActiveEnrollment orders active/requested course first, then oldest -- the ordering getCurrentStudentArm relies on', () => {
  assert.match(
    resolverSrc,
    /order by \(course_id::text = \$\{requested\}\) desc, enrolled_at asc/,
    `${RESOLVER} must keep the active-course-first, then-oldest ordering that makes getCurrentStudentArm ` +
      `correct for a dual-enrolled student`
  )
})
