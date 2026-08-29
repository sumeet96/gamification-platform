import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  GENDER_OPTIONS,
  MAX_AGE_YEARS,
  MIN_AGE_YEARS,
  PROFILE_ERROR_MESSAGES,
  profileErrorMessage,
  validateDob,
  validateGender,
} from '../lib/identity/student-profile.ts'

// dob and gender became mandatory for students on 29 Aug 2026. The risk here is
// one-directional and this repo has been bitten by it five times: an
// over-rejecting validator destroys yield as surely as a loose one lets bad data
// through, and a rejected student is a lost participant at the study's front
// door. So the acceptance cases below matter more than the rejections, and every
// rejection has to be something a person would want to be told about.

const NOW = new Date(Date.UTC(2026, 7, 29)) // 29 Aug 2026, frozen

test('accepts the dates a real MBA cohort would enter', () => {
  for (const dob of ['1995-06-15', '2001-01-01', '2004-12-31', '1988-02-29', '2000-02-29']) {
    assert.equal(validateDob(dob, NOW), null, `${dob} must be accepted`)
  }
})

test('the age calculation subtracts a year when the birthday is still to come', () => {
  // Off-by-one here would reject or accept someone one day either side of the
  // bound, so the boundary is pinned exactly rather than approximately.
  assert.equal(validateDob('2005-12-31', NOW), null, 'turns 21 in December, is 20 today')
  assert.equal(validateDob('2016-08-29', NOW), null, 'turns 10 exactly today, so is 10')
  assert.equal(
    validateDob('2016-08-30', NOW),
    'implausible-age',
    'turns 10 tomorrow, so is still 9 today and below the floor'
  )
})

test('an empty value is missing, not malformed', () => {
  // The two produce different messages, and "this is required" is the one a
  // student who skipped the field needs to see.
  assert.equal(validateDob('', NOW), 'missing')
  assert.equal(validateDob('   ', NOW), 'missing')
  assert.equal(validateGender(''), 'missing')
  assert.equal(validateGender('   '), 'missing')
})

test('rejects a date that does not exist instead of silently moving it', () => {
  // new Date('2001-02-30') rolls forward to 2 March, so a naive parse would
  // accept nonsense and store a DIFFERENT real date. The round-trip check is
  // what catches that, and this is the test that proves it is doing something.
  assert.equal(validateDob('2001-02-30', NOW), 'not-a-real-date')
  assert.equal(validateDob('2001-13-01', NOW), 'not-a-real-date')
  assert.equal(validateDob('2001-04-31', NOW), 'not-a-real-date')
  assert.equal(validateDob('2001-02-29', NOW), 'not-a-real-date', '2001 was not a leap year')
})

test('rejects a future date of birth', () => {
  assert.equal(validateDob('2026-08-30', NOW), 'in-the-future')
  assert.equal(validateDob('2030-01-01', NOW), 'in-the-future')
})

test('rejects a mistyped year, which is the whole point of the age bounds', () => {
  // 2025 instead of 1995 is the realistic slip. It parses, it is not in the
  // future, and without bounds it would be stored as a one-year-old student.
  assert.equal(validateDob('2025-06-15', NOW), 'implausible-age')
  assert.equal(validateDob('1850-06-15', NOW), 'implausible-age')
})

test('the age bounds are generous enough not to reject a real student', () => {
  // Guards against someone tightening these toward a "typical MBA age". A
  // rejection here is a person who cannot enrol.
  assert.ok(MIN_AGE_YEARS <= 12, 'minimum age must stay well below any real cohort')
  assert.ok(MAX_AGE_YEARS >= 80, 'maximum age must not exclude a mature student')
  for (const dob of ['1950-03-03', '1970-11-20', '2006-09-09']) {
    assert.equal(validateDob(dob, NOW), null, `${dob} is a plausible student and must pass`)
  }
})

test('rejects shapes the date input cannot produce but a request body can', () => {
  // The server runs this same validator on a raw JSON body, where none of the
  // <input type="date"> guarantees hold.
  for (const bad of ['15/06/1995', '1995-6-15', '1995', 'yesterday', '1995-06-15T00:00:00Z']) {
    assert.equal(validateDob(bad, NOW), 'malformed', `${bad} must be refused as malformed`)
  }
  // Non-strings must not throw -- body.dob can be anything.
  for (const bad of [null, undefined, 42, {}, []] as unknown[]) {
    assert.equal(validateDob(bad as string, NOW), 'missing')
  }
})

test('gender accepts exactly the allowlist and nothing else', () => {
  for (const g of GENDER_OPTIONS) {
    assert.equal(validateGender(g), null, `${g} must be accepted`)
  }
  for (const bad of ['Male', 'MALE', 'm', 'other', 'male ; drop table students', '<script>']) {
    assert.equal(validateGender(bad), 'not-an-option', `${bad} must be refused`)
  }
})

test('prefer-not-to-say is a real answer, not a rejection', () => {
  // This is what makes a mandatory gender field defensible: nobody is compelled
  // to disclose, only to answer deliberately. If this ever stops passing, the
  // field has quietly become compelled disclosure.
  assert.ok(
    (GENDER_OPTIONS as readonly string[]).includes('prefer-not-to-say'),
    'the allowlist must keep a way to decline'
  )
  assert.equal(validateGender('prefer-not-to-say'), null)
})

test('every failure reason has a message a student can act on', () => {
  for (const reason of Object.keys(PROFILE_ERROR_MESSAGES) as Array<keyof typeof PROFILE_ERROR_MESSAGES>) {
    const msg = profileErrorMessage(reason)
    assert.ok(msg.length > 0, `${reason} needs a message`)
    assert.doesNotMatch(msg, /undefined|null|\[object/, `${reason} message looks like a bug`)
  }
})

test('the form does NOT use a bare required attribute on these two controls', () => {
  // This is the regression that matters. A native `required` on dateOfBirth or
  // gender made the whole form silently unsubmittable until 20 Aug 2026: no
  // error banner, no network request, and every server-side test still green.
  // It was found by browser walkthrough, not review, so this test is the only
  // static thing standing between that bug and a repeat.
  const form = readFileSync('app/signup/page.tsx', 'utf8')
  for (const field of ['dateOfBirth', 'gender']) {
    const control = form.match(new RegExp(`name="${field}"[\\s\\S]{0,700}?/?>`))
    assert.ok(control, `could not find the ${field} control in app/signup/page.tsx`)
    assert.doesNotMatch(
      control![0],
      /\brequired\b/,
      `${field} must not carry a native required attribute -- it makes the form silently ` +
        `unsubmittable. The gate is validateDob/validateGender in handleSubmit.`
    )
  }
})

test('the form and the route run the same validator', () => {
  // If either side inlined its own check, they would drift, and a student would
  // either see errors the server would have accepted or submit values the form
  // never warned about.
  const form = readFileSync('app/signup/page.tsx', 'utf8')
  const route = readFileSync('app/api/auth/signup/route.ts', 'utf8')
  for (const [label, src] of [['form', form], ['route', route]] as const) {
    assert.match(src, /from '@\/lib\/identity\/student-profile'/, `${label} must import the shared validator`)
    assert.match(src, /validateDob\(/, `${label} must call validateDob`)
    assert.match(src, /validateGender\(/, `${label} must call validateGender`)
  }
})

test('the route rejects before hashing the password', () => {
  // scrypt is expensive and this route is unauthenticated, so the cheap
  // rejections have to come first. Same reasoning as the roll-number check.
  const route = readFileSync('app/api/auth/signup/route.ts', 'utf8')
  const dobCheck = route.indexOf('validateDob(')
  const hash = route.indexOf('await hashPassword(')
  assert.ok(dobCheck !== -1 && hash !== -1)
  assert.ok(dobCheck < hash, 'profile validation must run before hashPassword')
})

test('the route no longer coerces a missing dob or gender to null', () => {
  // The old behaviour silently accepted a blank field and wrote NULL. If that
  // came back, the field would be "mandatory" in the form only.
  const route = readFileSync('app/api/auth/signup/route.ts', 'utf8')
  assert.doesNotMatch(route, /const dob = typeof body\.dob === 'string' && body\.dob \? body\.dob : null/)
  assert.doesNotMatch(route, /const gender = typeof body\.gender === 'string' && body\.gender \? body\.gender : null/)
})
