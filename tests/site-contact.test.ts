import test from 'node:test'
import assert from 'node:assert/strict'

import { CONTACT, isConfigured, splitEmail } from '../lib/site/contact.ts'

// WHY THIS FILE EXISTS, AND WHY IT MAY BE RED RIGHT NOW.
//
// /about is a consent document. It tells a student what the study collects, and
// it tells them that if they want to withdraw they should email me and I will
// close their account and exclude their records. The login page sends "Forgot
// password?" to the same block, because there is no self-serve reset.
//
// Every one of those promises resolves to lib/site/contact.ts. Ship it with the
// placeholders still in and the page degrades politely -- it renders "contact
// details are being finalised" instead of a dead mailto -- but the stated
// withdrawal mechanism does not exist, on a page 110 students are asked to read
// before consenting. Nothing else catches that: `tsc --noEmit` is happy with a
// placeholder string, and the page renders without error by design.
//
// So the check lives here. A failing test is the cheapest thing in this repo
// that cannot be ignored, and this is the seventh time a package would
// otherwise have passed every static check while broken in a way only a human
// looking at the artifact would notice.
//
// TO MAKE THIS PASS: fill in `email` and/or `linkedin` in lib/site/contact.ts.

test('at least one contact channel is actually configured', () => {
  const configured = [
    isConfigured(CONTACT.email) ? 'email' : null,
    isConfigured(CONTACT.linkedin) ? 'linkedin' : null,
  ].filter(Boolean)

  assert.ok(
    configured.length > 0,
    'lib/site/contact.ts still holds REPLACE_ME placeholders, so /about renders no way ' +
      'to reach anyone -- while promising an address for withdrawal, for a forgotten ' +
      'password, and for a roll number that will not sign up. Fill in email and/or ' +
      'linkedin before deploying.'
  )
})

test('a configured email is a plausible address and a configured profile is a real URL', () => {
  // Guards the shape, not the value -- a typo that drops the @ would otherwise
  // render a mailto: nobody can use, and splitEmail would put the whole string
  // in the local part.
  if (isConfigured(CONTACT.email)) {
    assert.match(CONTACT.email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'contact email is malformed')
    const { local, domain } = splitEmail(CONTACT.email)
    assert.ok(local.length > 0 && domain.length > 0)
    assert.equal(`${local}@${domain}`, CONTACT.email, 'splitEmail must be lossless')
  }
  if (isConfigured(CONTACT.linkedin)) {
    assert.match(
      CONTACT.linkedin,
      /^https:\/\//,
      'the LinkedIn URL needs its scheme, or the href resolves relative to the app'
    )
  }
})

test('isConfigured rejects every placeholder shape, not just the exact default', () => {
  // The page keys its whole contact block on this predicate, so a half-edited
  // value must still count as unset.
  assert.equal(isConfigured('REPLACE_ME@xlri.ac.in'), false)
  assert.equal(isConfigured('https://www.linkedin.com/in/REPLACE_ME'), false)
  assert.equal(isConfigured('REPLACE_ME_ROLE'), false)
  assert.equal(isConfigured(''), false)
  assert.equal(isConfigured('someone@xlri.ac.in'), true)
})

test('splitEmail keeps the domain intact for an address containing an @', () => {
  assert.deepEqual(splitEmail('a.b@c.ac.in'), { local: 'a.b', domain: 'c.ac.in' })
  // Degenerate inputs must not throw -- this runs at module scope in the page.
  assert.deepEqual(splitEmail('noatsign'), { local: 'noatsign', domain: '' })
  assert.deepEqual(splitEmail('@leading'), { local: '@leading', domain: '' })
})
