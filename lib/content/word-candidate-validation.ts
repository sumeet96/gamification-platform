/** Mirrors Choose Word's rendered option contract. Only the first three
 * distractors are ever offered, so later values cannot affect serve safety. */
export function hasServeSafeWordDistractors(term: string, distractors: unknown): distractors is string[] {
  if (term.trim() === '') return false
  if (!Array.isArray(distractors) || distractors.length < 3) return false
  const offered = distractors.slice(0, 3)
  if (!offered.every((value): value is string => typeof value === 'string' && value.trim() !== '')) return false
  return new Set([term, ...offered]).size === 4
}
