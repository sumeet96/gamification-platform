import { timingSafeEqual } from 'crypto'

/**
 * Constant-time check of the instructor invite secret.
 *
 * Extracted from app/api/auth/signup/route.ts so it can be tested directly.
 *
 * The important property is that it FAILS CLOSED. `timingSafeEqual` returns true
 * for two zero-length buffers, so comparing an unset `PROFESSOR_INVITE_SECRET`
 * (which reads as '') against a submitted '' previously granted the instructor
 * role to any caller. An unconfigured deployment is the likeliest state of a new
 * environment, not an exotic one, so "no secret configured" must mean "nobody can
 * sign up as an instructor" rather than "everybody can".
 */
export function verifyInviteSecret(submitted: string, expected: string): boolean {
  // Unconfigured server, or empty submission: reject before any comparison.
  if (expected.length === 0 || submitted.length === 0) return false

  const a = Buffer.from(submitted)
  const b = Buffer.from(expected)

  // Length inequality is checked first because timingSafeEqual throws on a
  // length mismatch. This leaks the secret's length, which is an accepted
  // trade-off already present in the original implementation.
  if (a.length !== b.length) return false

  return timingSafeEqual(a, b)
}
