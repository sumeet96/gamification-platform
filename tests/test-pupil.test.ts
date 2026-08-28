import test from 'node:test'
import assert from 'node:assert/strict'

import {
  TEST_PUPIL_LIKE,
  TEST_PUPIL_PREFIX,
  TEST_PUPIL_ROLL_PATTERN,
  isTestPupilRoll,
  testPupilName,
  testPupilRoll,
} from '../lib/identity/test-pupil.ts'
import { normaliseRollNumber, isPlausibleRollNumber } from '../lib/identity/roll-number.ts'

// The reserved roll numbers are seeded into course_roster by db/038 and by
// createCourse(), and looked up by the ordinary signup claim. Three things have
// to agree on one string, and the failure when they do not is silent: the
// roster row exists, the tester types what they were told, and signup answers
// "that roll number isn't on the class list for this course". These tests make
// that mismatch a red test instead of a confusing afternoon.

test('a generated roll number is already in normalised form', () => {
  // The roster stores normalised values (course_roster_roll_number_normalised_check
  // enforces ^[A-Z0-9]+$) and signup looks up the normalised form of what the
  // tester typed. If the generated value is not a fixed point of the normaliser,
  // the seeded row can never be matched by any input.
  for (const courseId of [8, 9, 42, 1234, '8', '99']) {
    const roll = testPupilRoll(courseId)
    assert.equal(normaliseRollNumber(roll), roll, `${roll} must survive normaliseRollNumber unchanged`)
    assert.match(roll, /^[A-Z0-9]+$/, `${roll} must satisfy the database CHECK constraint`)
  }
})

test('a generated roll number passes the same plausibility gate as a real one', () => {
  // Signup rejects an implausible roll BEFORE it reaches the database, so a
  // value that failed here would be refused with "letters and numbers only" and
  // never reach the seeded roster row at all.
  assert.equal(isPlausibleRollNumber(testPupilRoll(8)), true)
})

test('numeric and string course ids produce the same roll number', () => {
  // courses.id is a bigserial and arrives as a STRING through both the pg and
  // Neon drivers. If these diverged, createCourse() (string) would seed a row
  // that a migration or script written with a number could never find.
  assert.equal(testPupilRoll(8), testPupilRoll('8'))
  assert.equal(testPupilRoll(8), 'T808C8')
})

test('the roll number matches what db/038 builds in SQL', () => {
  // db/038 constructs the value as `'T808C' || c.id`. This asserts the JS side
  // is the same concatenation, so the migration and the app cannot drift.
  for (const courseId of ['8', '9', '117']) {
    assert.equal(testPupilRoll(courseId), `${TEST_PUPIL_PREFIX}${courseId}`)
  }
})

test('every way a tester might type it normalises to the stored value', () => {
  // Separators are the reason this exists: the roll is readable as "T808-C8" or
  // "T-808-C8" and stored without punctuation, because the normaliser strips it.
  for (const typed of ['T808C8', 't808c8', 'T808-C8', 'T-808-C8', '  t808 c8  ']) {
    assert.equal(normaliseRollNumber(typed), 'T808C8', `"${typed}" should normalise to T808C8`)
    assert.equal(isTestPupilRoll(normaliseRollNumber(typed)), true)
  }
})

test('isTestPupilRoll does not match real roll numbers', () => {
  // A false positive silently drops a real participant's data from the study.
  for (const real of ['G25111', 'T808', 'T808C', 'T808CX', 'XT808C8', 'T808C8X', 'GM25111', '']) {
    assert.equal(
      isTestPupilRoll(normaliseRollNumber(real)),
      false,
      `${real} must not be treated as a test pupil`
    )
  }
})

test('the legacy global T808 is no longer a test pupil', () => {
  // db/037 seeded a single global 'T808'; db/038 replaced and deletes it. If
  // the predicate still matched it, the purge script would delete a row the
  // migration deliberately leaves alone when claimed.
  assert.equal(isTestPupilRoll('T808'), false)
})

test('the LIKE pattern is a superset of the regex, never the reverse', () => {
  // The purge script uses LIKE in SQL (which cannot express "digits only") and
  // then re-checks each row against the regex. That is only safe if LIKE
  // catches everything the regex would.
  const likePrefix = TEST_PUPIL_LIKE.replace(/%$/, '')
  for (const courseId of [1, 8, 999]) {
    const roll = testPupilRoll(courseId)
    assert.ok(roll.startsWith(likePrefix), `${roll} must be caught by ${TEST_PUPIL_LIKE}`)
    assert.ok(TEST_PUPIL_ROLL_PATTERN.test(roll))
  }
  // And the broad net does catch things the regex rejects -- which is exactly
  // why the script filters in JS rather than trusting the LIKE.
  assert.ok('T808CX'.startsWith(likePrefix))
  assert.equal(isTestPupilRoll('T808CX'), false)
})

test('the roster display name identifies itself as not a student', () => {
  // Prof. Singh sees this row in his roster beside ~110 real names. It has to
  // read as obviously synthetic, or it is a mystery entry he may delete --
  // silently breaking end-to-end testing -- or count as a student.
  const name = testPupilName(8)
  assert.ok(name.includes(testPupilRoll(8)))
  assert.match(name, /test/i)
  assert.match(name, /not a student/i)
})
