// Who runs this artifact and how to reach them. Rendered on the public /about
// page, which is the ONLY page an unauthenticated visitor can read (proxy.ts
// sends everything else to /login), so this is the project's entire public face.
//
// Everything here is deliberately in one module rather than inlined in the page:
// these strings are the kind of thing that gets changed once, late, by someone
// who should not have to read JSX to do it.
//
// PLACEHOLDERS: any value still containing 'REPLACE_ME' is treated as
// unconfigured and its whole block is omitted from the page — see
// `isConfigured` below. A half-filled contact file therefore renders a smaller
// page, never a broken `mailto:` or a link to nowhere. Fill these in before the
// next `vercel --prod`.

export const CONTACT = {
  /** Shown as the person behind the artifact. */
  name: 'Sumeet Mohanty',
  /** One line under the name. Adjust to your actual designation. */
  role: 'General Management — Researcher',
  /** Institution, shown beside the role. */
  institution: 'XLRI Jamshedpur',
  /** Institutional address. Preferred channel — it signals supervised academic work. */
  email: 'g25111@astra.xlri.ac.in',
  /** Full profile URL, including https://. */
  linkedin: 'https://www.linkedin.com/in/sumeet-mohanty-xlri/',
} as const

/**
 * A contact value is usable only if it was actually filled in. Callers use this
 * to decide whether to render a channel at all, so an unedited placeholder
 * degrades to a missing row rather than a dead link a visitor clicks and
 * bounces off.
 */
export function isConfigured(value: string): boolean {
  return value.length > 0 && !value.includes('REPLACE_ME')
}

/**
 * The email as an obfuscated pair, for rendering the local part and domain in
 * separate elements. Naive address harvesters scrape `mailto:` hrefs and plain
 * `a@b.c` text out of the HTML; splitting the visible text across two spans
 * defeats the cheapest of them without touching accessibility (a screen reader
 * still reads the two runs as one string) and without needing JavaScript.
 *
 * This is friction, not protection. The href still has to be a real mailto for
 * the link to work at all, so a determined scraper wins. That is an accepted
 * trade: a contact address nobody can click is worth less than one that gets
 * some spam.
 */
export function splitEmail(email: string): { local: string; domain: string } {
  const at = email.lastIndexOf('@')
  if (at <= 0) return { local: email, domain: '' }
  return { local: email.slice(0, at), domain: email.slice(at + 1) }
}
