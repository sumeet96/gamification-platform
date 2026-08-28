import test from 'node:test'
import assert from 'node:assert/strict'

import { TEST_PUPIL_NAME, TEST_PUPIL_ROLL, isTestPupilRoll } from '../lib/identity/test-pupil.ts'
import { normaliseRollNumber, isPlausibleRollNumber } from '../lib/identity/roll-number.ts'

// T-808 is seeded into course_roster by db/037 and by createCourse(), and looked
// up by the ordinary signup claim. Three separate things therefore have to agree
// on one string, and the failure mode when they do not is silent: the roster row
// exists, the tester types the roll number they were told, and signup answers
// "that roll number isn't on the class list for this course". These tests exist
// so that mismatch is a red test rather than a confusing afternoon.

test('the constant is already in normalised form', () => {
  // The roster stores normalised values (course_roster_roll_number_normalised_check
  // enforces ^[A-Z0-9]+$) and signup looks up the normalised form of what the
  // tester typed. If the constant is not a fixed point of the normaliser, the
  // seeded row can never be matched by any input.
  assert.equal(
    normaliseRollNumber(TEST_PUPIL_ROLL),
    TEST_PUPIL_ROLL,
    'TEST_PUPIL_ROLL must survive normaliseRollNumber unchanged'
  )
})

test('the constant satisfies the database CHECK constraint', () => {
  // course_roster_roll_number_normalised_check, mirrored here so a change to the
  // constant cannot produce a migration that fails on apply.
  assert.match(TEST_PUPIL_ROLL, /^[A-Z0-9]+$/)
})

test('the constant passes the same plausibility gate as a real roll number', () => {
  // Signup rejects an implausible roll BEFORE it ever reaches the database, so a
  // constant that fails here would be refused with "letters and numbers only"
  // and never reach the seeded roster row at all. T808 is 4 characters (>= 3)
  // and contains a digit, which is what the gate actually requires.
  assert.equal(isPlausibleRollNumber(TEST_PUPIL_ROLL), true)
})

test('every way a tester might type T-808 normalises to the stored value', () => {
  // The hyphen is the whole reason this test exists: the roll number is written
  // "T-808" everywhere a human reads it, and stored without the hyphen because
  // the normaliser strips it.
  for (const typed of ['T-808', 't-808', 'T808', 't808', '  T-808  ', 'T - 808']) {
    assert.equal(
      normaliseRollNumber(typed),
      TEST_PUPIL_ROLL,
      `"${typed}" should normalise to ${TEST_PUPIL_ROLL}`
    )
    assert.equal(isTestPupilRoll(normaliseRollNumber(typed)), true)
  }
})

test('isTestPupilRoll does not match real roll numbers', () => {
  // The predicate is what excludes the test pupil from anything feeding the
  // paper, so a false positive silently drops a real participant's data.
  for (const real of ['G25111', 'T8080', 'T80', 'GM25111', 'T808X', '']) {
    assert.equal(
      isTestPupilRoll(normaliseRollNumber(real)),
      false,
      `${real} must not be treated as the test pupil`
    )
  }
})

test('the roster display name identifies itself as not a student', () => {
  // Prof. Singh sees this row in his roster list beside ~110 real names. It has
  // to read as obviously synthetic, or it is a mystery entry he may delete --
  // which would silently break end-to-end testing -- or worse, count as a
  // student.
  assert.ok(TEST_PUPIL_NAME.length > 0)
  assert.match(TEST_PUPIL_NAME, /test/i)
  assert.match(TEST_PUPIL_NAME, /not a student/i)
})
