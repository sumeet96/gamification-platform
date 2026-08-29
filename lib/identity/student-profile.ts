// Validation for the two student profile fields that are MANDATORY at signup:
// date of birth and gender. Pure -- no imports, no I/O, no framework.
//
// THIS IS THE SINGLE VALIDATOR, AND THAT IS THE WHOLE POINT.
//
// Two call sites use it: app/signup/page.tsx, which blocks submission and shows
// the message beside the offending field, and app/api/auth/signup/route.ts,
// which refuses the request. They must agree exactly. If the client is stricter
// than the server, students see errors for values the server would have taken;
// if the server is stricter, the form submits and comes back with a failure the
// form never warned about. Never inline "just check it is non-empty" at a call
// site; import from here.
//
// WHY THESE TWO ARE MANDATORY AT ALL (superseding the 20 Aug 2026 note)
//
// Until 29 Aug 2026 all four extended profile fields were optional. That was
// never a settled preference, it was damage control: the fields had carried a
// bare `required` attribute that nothing else agreed with, which made the whole
// form silently unsubmittable -- no error banner, no network request, and every
// server-side test still green. The fix at the time removed the attribute and
// left an explicit note in app/signup/page.tsx saying that if the age covariate
// was wanted, the answer was "real client-side validation with a visible error
// message ... not restoring a bare `required`".
//
// That is what this module is. dob and gender are now required for students;
// phone and education level remain optional and are untouched.
//
// The pressure behind it is that a student who skips these at signup can NEVER
// supply them later: there is no profile or account route anywhere in app/. With
// ~110 students enrolling from mid-Sept, a sparse age covariate is unrecoverable.
//
// ON GENDER AND CONSENT
//
// 'prefer-not-to-say' is a first-class option, not an afterthought, and it is
// what makes "mandatory" defensible: nobody is compelled to disclose a gender,
// only to answer the question deliberately rather than by skipping past it. A
// mandatory field with no such option would be compelling disclosure to enrol,
// which is a different thing and would need its own justification.

/** The gender values the form offers. The <select> in app/signup/page.tsx must
 *  render exactly these, and the server accepts nothing else -- an allowlist,
 *  not a free-text column, so the covariate stays analysable. */
export const GENDER_OPTIONS = ['male', 'female', 'non-binary', 'prefer-not-to-say'] as const

export type Gender = (typeof GENDER_OPTIONS)[number]

/** Oldest and youngest a student may claim to be. Deliberately generous: these
 *  exist to catch a mistyped year (2025 instead of 1995 puts the student at
 *  zero), not to police who may enrol. Anything this rejects produces a visible
 *  error the student can correct, so the cost of a rejection here is one retry,
 *  not a lost participant. */
export const MIN_AGE_YEARS = 10
export const MAX_AGE_YEARS = 100

export type ProfileFieldError =
  | 'missing'
  | 'malformed'
  | 'not-a-real-date'
  | 'in-the-future'
  | 'implausible-age'
  | 'not-an-option'

/** Messages shown to the student. Exported so the client and the server return
 *  the same wording for the same failure -- a student who somehow gets past the
 *  form should not see a differently phrased complaint from the API. */
export const PROFILE_ERROR_MESSAGES: Record<ProfileFieldError, string> = {
  missing: 'This is required.',
  malformed: 'Enter the date as a real calendar date.',
  'not-a-real-date': 'That date does not exist. Check the day and month.',
  'in-the-future': 'Date of birth cannot be in the future.',
  'implausible-age': 'Check the year. That date gives an age we cannot use.',
  'not-an-option': 'Choose one of the listed options.',
}

/**
 * Validate a date of birth as emitted by <input type="date">, i.e. YYYY-MM-DD.
 *
 * Parsed field by field rather than with `new Date(value)`, because Date's
 * parsing rolls overflow forward silently: new Date('2001-02-30') becomes 2
 * March, so a nonsense date would be accepted and stored as a different real
 * one. The round-trip check below is what catches that.
 *
 * `now` is injectable so the age bounds are testable without freezing the clock.
 */
export function validateDob(value: string, now: Date = new Date()): ProfileFieldError | null {
  if (typeof value !== 'string' || value.trim() === '') return 'missing'

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim())
  if (!match) return 'malformed'

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])

  // Date.UTC avoids the local-timezone shift that would make a date near
  // midnight land on the previous day in some regions.
  const parsed = new Date(Date.UTC(year, month - 1, day))
  const roundTrips =
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  if (!roundTrips) return 'not-a-real-date'

  if (parsed.getTime() > now.getTime()) return 'in-the-future'

  // Whole years elapsed, computed on the calendar rather than by dividing
  // milliseconds, which drifts across leap years.
  let age = now.getUTCFullYear() - year
  const hadBirthdayThisYear =
    now.getUTCMonth() + 1 > month || (now.getUTCMonth() + 1 === month && now.getUTCDate() >= day)
  if (!hadBirthdayThisYear) age -= 1

  if (age < MIN_AGE_YEARS || age > MAX_AGE_YEARS) return 'implausible-age'

  return null
}

/** Validate a gender selection against the allowlist. Empty means the student
 *  never opened the select, which is the case this whole module exists to
 *  catch -- 'prefer-not-to-say' is how you decline, and it is a real answer. */
export function validateGender(value: string): ProfileFieldError | null {
  if (typeof value !== 'string' || value.trim() === '') return 'missing'
  return (GENDER_OPTIONS as readonly string[]).includes(value.trim()) ? null : 'not-an-option'
}

/** Convenience for callers that just want the message. */
export function profileErrorMessage(error: ProfileFieldError): string {
  return PROFILE_ERROR_MESSAGES[error]
}
