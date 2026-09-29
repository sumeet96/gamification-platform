import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ALWAYS_PUBLIC_PAGES,
  AUTH_PAGES,
  PUBLIC_API_ROUTES,
  isAlwaysPublicPage,
  isAuthPage,
  isPublicApiRoute,
} from '../lib/site/public-routes.ts'

// The whole app is deny-by-default in proxy.ts. These lists are the only thing
// that widens that, so the risk they carry is one-directional: an entry that
// should not be here exposes a page to the internet. The tests below are
// therefore mostly about what is NOT public.

test('the public surface is exactly three pages, three auth routes, and the bearer-authenticated cron route', () => {
  // Deliberately asserted as whole lists rather than membership. Adding a page
  // to either list is a decision about what the internet can read, and it
  // should not be possible to do it without a test turning red and making
  // someone say so out loud.
  assert.deepEqual([...AUTH_PAGES], ['/login', '/signup'])
  assert.deepEqual([...ALWAYS_PUBLIC_PAGES], ['/about', '/system-flow', '/flow'])
  assert.deepEqual(
    [...PUBLIC_API_ROUTES],
    ['/api/auth/login', '/api/auth/signup', '/api/auth/logout', '/api/cron/stale-board-expiry']
  )
})

test('/about is always-public, not an auth page', () => {
  // This is the distinction the module exists for. /about carries the
  // restricted-access explanation, the data/consent summary the signup
  // checkboxes link to, and the contact address. proxy.ts redirects a SIGNED-IN
  // visitor away from auth pages to their dashboard -- so if /about were
  // classified as one, the readers most entitled to it (an enrolled student
  // re-reading what they consented to, or looking up the address to withdraw)
  // would be the only ones who could never load it.
  assert.equal(isAlwaysPublicPage('/about'), true)
  assert.equal(isAuthPage('/about'), false)
})

test('auth pages are not always-public', () => {
  for (const page of AUTH_PAGES) {
    assert.equal(isAuthPage(page), true, `${page} should be an auth page`)
    assert.equal(
      isAlwaysPublicPage(page),
      false,
      `${page} must stay redirectable for signed-in visitors`
    )
  }
})

test('matching is exact, never by prefix', () => {
  // A prefix test would make /about-the-answers, /login-as-admin and
  // /api/auth/login/../../events public. Every one of these must fall through
  // to the deny branch.
  for (const impostor of [
    '/about-the-answers',
    '/aboutx',
    '/about/',
    '/instructor/about',
    '/login-as',
    '/signup2',
    '/api/auth/login/extra',
  ]) {
    assert.equal(isAlwaysPublicPage(impostor), false, `${impostor} must not be always-public`)
    assert.equal(isAuthPage(impostor), false, `${impostor} must not be an auth page`)
    assert.equal(isPublicApiRoute(impostor), false, `${impostor} must not be a public API route`)
  }
})

test('the routes that carry student data are not public by any classifier', () => {
  for (const gated of [
    '/dashboard',
    '/instructor',
    '/quiz',
    '/results',
    '/api/answer',
    '/api/events',
    '/api/questions',
    '/api/stats',
  ]) {
    assert.equal(isAlwaysPublicPage(gated), false, `${gated} must stay gated`)
    assert.equal(isAuthPage(gated), false, `${gated} must stay gated`)
    assert.equal(isPublicApiRoute(gated), false, `${gated} must stay gated`)
  }
})
