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

// One key to rotate, not two (FIX 1 in the A1 rework brief): board tokens are
// signed off the SAME secret and env var as session cookies. Since 18 Aug 2026
// board-token.ts gets that by importing signPayload/verifySignedPayload below
// rather than calling secret() itself, so this stays exported mainly for tests
// and for anything that needs the raw key -- the one-key invariant is now held
// by the shared envelope, not by this export.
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

// The `<base64url(json)>.<hmac>` envelope shared by session cookies and board
// tokens. Both used to carry their own byte-identical copy of the sign step and
// the verify prologue (split on the last dot, constant-time compare, parse) --
// two copies of a constant-time comparison is precisely the thing you do not
// want to have to fix twice. The envelope is shared here; what each token MEANS
// -- its payload shape and its expiry rule -- deliberately stays with its own
// module, because those genuinely differ (sessions carry an absolute `exp`,
// board tokens an `iat` plus a TTL).

/** Encode and sign a payload object. JSON.stringify drops `undefined` fields,
 *  so an optional field left unset is omitted from the envelope entirely. */
export function signPayload(payload: unknown): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${payloadB64}.${sign(payloadB64)}`
}

/** Verify the signature in constant time and JSON-parse the payload. Returns
 *  `unknown` — the caller MUST still check the shape and expiry it expects, and
 *  must never treat a non-null return as a trusted, well-formed payload.
 *  Returns null on any failure and never throws on untrusted input. */
export function verifySignedPayload(token: string | undefined | null): unknown | null {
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

  try {
    return JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  } catch {
    return null
  }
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
  return signPayload(payload)
}

/** Verify signature and expiry. Returns null on any failure — never throws on bad input. */
export function readSession(token: string | undefined | null): SessionPayload | null {
  const payload = verifySignedPayload(token) as SessionPayload | null
  if (payload === null) return null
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
