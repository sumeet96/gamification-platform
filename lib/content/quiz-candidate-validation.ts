/** Mirrors the option and display fields accepted by isQuizServePayload.
 * `answer` remains server-only; callers validate its range in SQL without
 * selecting it into a browser response. */
export function hasServeSafeQuizCandidate(
  id: unknown,
  stem: unknown,
  options: unknown,
): options is string[] {
  if (typeof id !== 'string' || id.trim() === '' || typeof stem !== 'string' || stem.trim() === '') return false
  if (!Array.isArray(options) || options.length < 2) return false
  if (!options.every((option): option is string => typeof option === 'string' && option.trim() !== '')) return false
  return new Set(options).size === options.length
}
