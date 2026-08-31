import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  ACTIVE_COURSE_COOKIE,
  ACTIVE_COURSE_MAX_AGE_SECONDS,
  activeCourseSqlParam,
  parseActiveCourseCookie,
} from '../lib/auth/active-course.ts'

// The active-course cookie is the one piece of client-supplied state that
// influences which course a student is served. It is deliberately unsigned,
// because it is re-validated against course_enrollments on every read -- so
// these tests are about the two properties that make that safe: nothing
// malformed reaches SQL, and "no preference" and "preference that matched
// nothing" take the identical path.

test('accepts a plain course id', () => {
  assert.equal(parseActiveCourseCookie('8'), '8')
  assert.equal(parseActiveCourseCookie('1234567890'), '1234567890')
})

test('rejects everything that is not digits', () => {
  // Defence in depth -- the query is parameterised and additionally filtered by
  // `student_id = <session id>` -- but a malformed cookie should be discarded
  // identically everywhere rather than each caller inventing its own rule.
  for (const bad of [
    '',
    ' ',
    ' 8 ',
    '8; drop table students',
    "8' or '1'='1",
    '0x08',
    '8.0',
    '-8',
    '+8',
    'eight',
    '8\n9',
    'null',
    'undefined',
  ]) {
    assert.equal(parseActiveCourseCookie(bad), null, `${JSON.stringify(bad)} must be refused`)
  }
})

test('rejects a value longer than a bigint can be', () => {
  // Stops a hostile cookie making Postgres parse a huge numeric literal.
  assert.equal(parseActiveCourseCookie('9'.repeat(19)), '9'.repeat(19))
  assert.equal(parseActiveCourseCookie('9'.repeat(20)), null)
  assert.equal(parseActiveCourseCookie('1'.repeat(400)), null)
})

test('rejects non-strings without throwing', () => {
  // It is read straight off a cookie jar, which can hand back undefined.
  for (const bad of [undefined, null]) {
    assert.equal(parseActiveCourseCookie(bad), null)
  }
})

test('no preference and an unmatched preference produce the same SQL parameter path', () => {
  // The ordering clause compares `course_id::text = $2`. With NULL that
  // expression is NULL rather than false, which drags NULLS FIRST/LAST into an
  // ORDER BY already doing two jobs. Empty string is plainly false for every
  // row, so both cases fall through to the oldest enrollment identically.
  assert.equal(activeCourseSqlParam(null), '')
  assert.equal(activeCourseSqlParam('8'), '8')
  assert.notEqual(activeCourseSqlParam(null), null)
})

test('the cookie is not the session cookie', () => {
  // Switching course must never re-issue or invalidate the session.
  assert.notEqual(ACTIVE_COURSE_COOKIE, 'session')
  assert.ok(ACTIVE_COURSE_MAX_AGE_SECONDS > 0)
})

test('the resolver validates the cookie against the student, and reads it only as a sort key', () => {
  const src = readFileSync('lib/auth/current-student.ts', 'utf8')

  // The cookie must never be used as a filter -- only as an ordering
  // preference over rows already restricted to this student. If it ever became
  // `where course_id = <cookie>`, a student with a stale or forged cookie would
  // resolve to NO course and every game route would fail closed, instead of
  // falling back to their real enrollment.
  assert.match(
    src,
    /where student_id = \$\{current\.id\}\s*\n\s*order by \(course_id::text = \$\{requested\}\) desc, enrolled_at asc/,
    'the active-course cookie must be a sort key over the student\'s own rows, never a filter'
  )

  // Course and both arms must come from ONE row. Separate lookups could
  // return a course from one enrollment and an arm from another, so a round
  // would be served from one course and scored under another course's time
  // dose (or standings visibility).
  assert.match(
    src,
    /select course_id, experimental_arm, comparison_arm\s*\n\s*from course_enrollments/,
    'course, experimental_arm, and comparison_arm must be read together from a single enrollment row'
  )
})
