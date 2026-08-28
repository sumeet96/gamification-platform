import { NextResponse, type NextRequest } from 'next/server'
import { readSession, SESSION_COOKIE } from '@/lib/auth/session'
import { isAlwaysPublicPage, isAuthPage, isPublicApiRoute } from '@/lib/site/public-routes'

// Route gate for the game itself. This is Next 16's `proxy.ts` convention (the
// renamed, Node.js-runtime successor to `middleware.ts` — see
// https://nextjs.org/docs/messages/middleware-to-proxy), which is why a signed-cookie
// check using node:crypto (via lib/auth/session) can run here at all: proxy always
// runs on the Node.js runtime, unlike edge middleware.
//
// Deny by default: nothing is reachable without a valid session except the pages and
// API routes listed in lib/site/public-routes.ts. The matcher below already excludes
// Next's internals/static assets, so those lists only need the app's own public
// surface. They moved out of this file when /about was added, because /about is
// public in a DIFFERENT sense from /login — see that module.

export default function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl

  // Checked BEFORE the session is read at all. /about explains why access is
  // restricted and carries the contact address and the data/consent summary that
  // the signup checkboxes link to, so it must render identically to a stranger and
  // to a signed-in student. Ordering it after the auth-page branch would redirect
  // the signed-in reader to their dashboard.
  if (isAlwaysPublicPage(pathname)) return NextResponse.next()

  const session = readSession(req.cookies.get(SESSION_COOKIE)?.value)

  if (isAuthPage(pathname)) {
    // A signed-in visitor doesn't need the login/signup form — send them to the
    // dashboard instead of showing it again.
    if (session) {
      const isInstructor = session.id.startsWith('i_')
      const url = req.nextUrl.clone()
      url.pathname = isInstructor ? '/instructor' : '/dashboard'
      url.search = ''
      return NextResponse.redirect(url)
    }
    return NextResponse.next()
  }

  if (isPublicApiRoute(pathname)) return NextResponse.next()

  if (session) {
    const isInstructor = session.id.startsWith('i_')
    
    // Cross-role access control
    if (isInstructor && pathname.startsWith('/dashboard')) {
      const url = req.nextUrl.clone()
      url.pathname = '/instructor'
      url.search = ''
      return NextResponse.redirect(url)
    }
    if (!isInstructor && pathname.startsWith('/instructor')) {
      const url = req.nextUrl.clone()
      url.pathname = '/dashboard'
      url.search = ''
      return NextResponse.redirect(url)
    }

    return NextResponse.next()
  }

  // Unauthenticated and not on the public list. API routes get a 401 so fetch()
  // callers see a clean failure instead of following an HTML redirect; pages get
  // sent to /login.
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ ok: false, error: 'not signed in' }, { status: 401 })
  }

  const url = req.nextUrl.clone()
  url.pathname = '/login'
  url.search = ''
  return NextResponse.redirect(url)
}

export const config = {
  // Everything except Next's internals and the favicon — deny-by-default happens
  // inside proxy() above, not via a narrow matcher.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
