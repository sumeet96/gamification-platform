// The app's public surface, as data.
//
// This lived inline in proxy.ts until /about was added. It moved here for two
// reasons: proxy.ts imports `next/server`, which makes it awkward to exercise
// from `node --test`, and the difference between the two kinds of public page
// below is subtle enough to be worth a test that reads it directly.
//
// Deny-by-default still lives in proxy.ts. These lists only widen it.

/**
 * Pages whose entire purpose is to get you signed in. Public, but pointless once
 * you already are — proxy.ts redirects a signed-in visitor away from these to
 * their own home (dashboard or instructor console).
 */
export const AUTH_PAGES = ['/login', '/signup'] as const

/**
 * Pages readable by ANYONE, signed in or not, with no redirect in either
 * direction.
 *
 * /about is the only page a stranger can read — every other path redirects to
 * /login — so it carries the explanation of what this app is, why access is
 * restricted, what data the study collects, and how to contact the researcher.
 * It must stay reachable for signed-in students too: the signup consent
 * checkboxes and the login footer both link here, and a participant who wants
 * to re-read what they consented to, or find the contact address to withdraw,
 * is by definition signed in. Putting it in AUTH_PAGES would bounce them to the
 * dashboard instead — the exact people most entitled to read it.
 */
export const ALWAYS_PUBLIC_PAGES = ['/about', '/system-flow', '/flow'] as const

/**
 * Logout is public on purpose: signing out must always work, including when the
 * cookie is already expired or malformed. Gating it means the 401 fires before
 * the handler runs, so the Set-Cookie that clears the stale cookie never gets
 * sent and the user is stuck with it. There is nothing to protect — the route
 * only clears the caller's own cookie. Flagged independently by two reviewers,
 * 28 Jul 2026.
 */
export const PUBLIC_API_ROUTES = [
  '/api/auth/login',
  '/api/auth/signup',
  '/api/auth/logout',
  // Vercel cannot carry a student session. The handler independently requires
  // CRON_SECRET Bearer authentication before it can inspect any attempt.
  '/api/cron/stale-board-expiry',
] as const

const authPages: readonly string[] = AUTH_PAGES
const alwaysPublicPages: readonly string[] = ALWAYS_PUBLIC_PAGES
const publicApiRoutes: readonly string[] = PUBLIC_API_ROUTES

/** Exact-match only. A path is never public by prefix — /about-secret is not /about. */
export const isAuthPage = (pathname: string): boolean => authPages.includes(pathname)
export const isAlwaysPublicPage = (pathname: string): boolean => alwaysPublicPages.includes(pathname)
export const isPublicApiRoute = (pathname: string): boolean => publicApiRoutes.includes(pathname)
