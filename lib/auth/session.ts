// Stateless signed session cookie (server-only). Payload { id, exp }, base64url-encoded,
// HMAC-SHA256 signed with SESSION_SECRET. No server-side session store — everything
// needed to verify a session lives in the cookie itself.
//
// Framework-agnostic on purpose (no next/headers here) so `proxy.ts` — which gets a
// plain cookie string off the request, not the cookies() API — can verify with it too.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const SESSION_COOKIE = 'session'
// Sessions are stateless signed cookies with no server-side store and no revocation
// mechanism -- the TTL is the only bound on how long a leaked or withdrawn participant's
// cookie stays valid. A shorter TTL is the cheap partial mitigation, chosen over a
// per-request database existence check because that would add a round trip to the hot
// path of a timed manipulation.
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 // 24 hours

export interface SessionPayload {
  id: string
  exp: number // unix seconds
}

// Exported (not just used internally) so lib/auth/board-token.ts can sign/verify
// match-the-following board tokens off the SAME secret and env var, per FIX 1 in
// the A1 rework brief -- one key to rotate, not two.
export function secret(): string {
  const s = process.env.SESSION_SECRET
  if (!s) {
    throw new Error(
      'SESSION_SECRET is not set. Set it in .env.local (see .env.local.example) — refusing to sign or verify sessions without it.'
    )
  }
  return s
}

function sign(payloadB64: string): string {
  return createHmac('sha256', secret()).update(payloadB64).digest('base64url')
}

/** Generate the opaque student id: 's_' + 12 random bytes, base64url. Never the email. */
export function generateStudentId(): string {
  return `s_${randomBytes(12).toString('base64url')}`
}

export function generateInstructorId(): string {
  return `i_${randomBytes(12).toString('base64url')}`
}

export function signSession(id: string, maxAgeSeconds = SESSION_MAX_AGE_SECONDS): string {
  const payload: SessionPayload = { id, exp: Math.floor(Date.now() / 1000) + maxAgeSeconds }
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${payloadB64}.${sign(payloadB64)}`
}

/** Verify signature and expiry. Returns null on any failure — never throws on bad input. */
export function readSession(token: string | undefined | null): SessionPayload | null {
  if (!token) return null
  const dot = token.lastIndexOf('.')
  if (dot < 0) return null
  const payloadB64 = token.slice(0, dot)
  const sig = token.slice(dot + 1)
  if (!payloadB64 || !sig) return null

  const expected = sign(payloadB64)
  const a = Buffer.from(sig)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null

  let payload: SessionPayload
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (typeof payload?.id !== 'string' || typeof payload?.exp !== 'number') return null
  if (payload.exp < Math.floor(Date.now() / 1000)) return null
  return payload
}

/** Cookie flags shared by every route/response that sets or clears the session cookie. */
export function sessionCookieOptions(maxAgeSeconds = SESSION_MAX_AGE_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: true,
    maxAge: maxAgeSeconds,
  }
}
