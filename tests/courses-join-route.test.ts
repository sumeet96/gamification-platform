import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Source assertions on app/api/courses/join/route.ts, in the same style as
// tests/signup-route-roster-gate.test.ts.
//
// This route enrolls an ALREADY REGISTERED student in another course. It is the
// second way an enrollment can come into existence, and the first one -- signup
// -- is the security boundary for student identity. The properties below are
// what keep this route from being a weaker second door into the same table.

const ROUTE = 'app/api/courses/join/route.ts'
const src = readFileSync(ROUTE, 'utf8')

test('the roll number comes from the database, never from the request body', () => {
  // The whole reason this route is small: identity already exists. Signup has
  // to take a roll number from the body and spends a CTE making sure the body
  // cannot lie about it. Here, reading it from the signed-in student's own row
  // means the body contributes nothing but a join code, so there is no new
  // identity surface at all.
  assert.match(
    src,
    /select roll_number from students where id = \$\{student\.id\}/,
    `${ROUTE} must read the roll number from the student's own row`
  )
  assert.doesNotMatch(
    src,
    /body\.rollNumber|body\['rollNumber'\]/,
    `${ROUTE} must never read a roll number from the request body -- that would let a caller ` +
      `claim another student's roster row`
  )
})

test('the request body contributes only a join code', () => {
  const bodyReads = [...src.matchAll(/body\.([A-Za-z_$][A-Za-z0-9_$]*)/g)].map((m) => m[1])
  assert.deepEqual(
    [...new Set(bodyReads)].sort(),
    ['joinCode'],
    `${ROUTE} must read exactly one field from the body; found: ${[...new Set(bodyReads)].join(', ')}`
  )
})

test('the student id comes from the session, never the body', () => {
  assert.match(src, /const student = await getCurrentStudent\(\)/)
  assert.match(
    src,
    /if \(!student\) \{[\s\S]{0,200}status: 401/,
    `${ROUTE} must reject an unauthenticated caller with 401 before touching the database`
  )
  assert.doesNotMatch(src, /body\.studentId/, 'the student id must never come from the body')
})

test('the roster claim is the gate, and it locks on claimed_by is null', () => {
  // Same discipline as signup: `where claimed_by is null` inside the UPDATE is
  // the lock. A concurrent second claim blocks, then matches zero rows, so no
  // enrollment is created. The advisory read before it exists only to produce a
  // better error message and is explicitly not the gate.
  assert.match(
    src,
    /update course_roster set claimed_by = \$\{student\.id\}, claimed_at = now\(\)[\s\S]{0,220}claimed_by is null/,
    `${ROUTE} must claim the roster row with a \`claimed_by is null\` guard`
  )
})

test('the enrollment is inserted FROM the claim, so no claim means no enrollment', () => {
  // The dependency chain is what makes the claim authoritative rather than
  // decorative. If the insert did not select from the claim, a failed claim
  // would still produce an enrollment.
  assert.match(
    src,
    /insert into course_enrollments \(student_id, course_id, experimental_arm, comparison_arm\)[\s\S]{0,200}from claim/,
    `${ROUTE} must insert the enrollment FROM the claim CTE`
  )
})

test('a claim that matched nothing is treated as a failure, not a success', () => {
  assert.match(
    src,
    /if \(rows\.length === 0\) \{/,
    `${ROUTE} must handle the claim matching zero rows -- the advisory read above it can be raced`
  )
})

test('the arm is drawn server-side, never accepted from the client', () => {
  assert.match(src, /assign_timer_arm_for_roster\(\$\{courseId\}, claim\.roll_number, \$\{tieBit\}\)/)
  assert.match(src, /const tieBit = drawTimerTieBit\(\)/)
  assert.doesNotMatch(src, /body\.arm|body\.experimentalArm/)
})

test('a duplicate enrollment is reported, not swallowed', () => {
  // course_enrollments' primary key is (student_id, course_id). Reachable only
  // if two joins race past the pre-check.
  assert.match(src, /err\.code === '23505'/, `${ROUTE} must handle the unique violation explicitly`)
})

test('the active-course cookie set on success is httpOnly and scoped to the whole app', () => {
  assert.match(src, /httpOnly: true/, 'the cookie must not be readable from client JS')
  assert.match(src, /sameSite: 'lax'/)
  assert.match(src, /path: '\/'/)
  assert.match(
    src,
    /secure: process\.env\.NODE_ENV === 'production'/,
    'the cookie must be secure in production'
  )
})

test('the switch route validates enrollment before writing the cookie', () => {
  const switchSrc = readFileSync('app/api/courses/active/route.ts', 'utf8')
  assert.match(
    switchSrc,
    /select 1 from course_enrollments where student_id = \$\{student\.id\} and course_id = \$\{courseId\}/,
    'switching must be authorised against the student\'s own enrollments'
  )
  assert.match(
    switchSrc,
    /if \(enrolled\.length === 0\) \{[\s\S]{0,200}status: 403/,
    'switching to a course you are not enrolled in must fail loudly, not silently fall back'
  )
  // It must use the SAME validator the cookie reader uses, or a value this
  // route accepts could be discarded on the next request -- a switch that
  // reports success and then does nothing.
  assert.match(switchSrc, /parseActiveCourseCookie\(/)
})
