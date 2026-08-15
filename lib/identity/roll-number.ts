// Roll-number normalisation. Pure — no imports, no I/O, no framework.
//
// THIS IS THE SINGLE NORMALISER, AND THAT IS THE WHOLE POINT.
//
// Two call sites pass strings through here: the instructor's roster paste
// (which decides what is stored in course_roster.roll_number) and student
// signup (which decides what is looked up). They must agree exactly. If the
// two ever diverge by one character class -- one strips hyphens and the other
// does not, one uppercases and the other does not -- then EVERY STUDENT IN THE
// COHORT IS REJECTED at signup, with an error message telling them their roll
// number is not on the class list. Never inline "just a trim and uppercase"
// at a call site; import from here.
//
// The stored value is always the normalised form, so lookups are exact-match
// on an already-normalised key rather than a function-of-column comparison.
//
// ON LOOSENESS (deliberate, and load-bearing):
// A roll number looks like G25111 -- one or more programme letters (G, GM, H,
// B, ...), a two-digit joining year, a three-digit roll. This module does NOT
// enforce that shape. A rejected student is a lost participant at the study's
// front door, and the roster is the real arbiter of what exists: a value that
// is not on the class list is rejected by the claim, not by a regex. So the
// rules here only stop obvious garbage from reaching the database.
//
// In particular there is NO requirement that a letter be present. If the
// instructor pastes a purely numeric list, a letter requirement would reject
// the entire cohort in one go.
//
// There IS a requirement that at least one digit be present. That is not a
// format assertion -- it is what separates a roll number from a spreadsheet
// header. Pasting a column out of Excel routinely includes "Roll No" or
// "S.No" in the first row, which would otherwise normalise to ROLLNO / SNO,
// pass a length check, and be silently added to the roster as a phantom
// student. Every roll-number scheme described for this cohort carries a year
// and a serial, so requiring one digit costs no real yield.

/** Longest and shortest normalised value accepted. Generous on purpose. */
export const ROLL_MIN_LENGTH = 3
export const ROLL_MAX_LENGTH = 24

/**
 * Canonical form: uppercase, letters and digits only.
 *
 * Strips zero-width characters and non-breaking spaces BEFORE anything else.
 * This is not paranoia -- roll numbers get pasted out of PDFs and Excel, and a
 * single invisible U+FEFF on the instructor's side would store a roster key no
 * student could ever match, rejecting that student forever with a message
 * saying their roll number is not on the list.
 *
 * Note this is not a security boundary: it strips characters, it does not
 * escape them. SQL safety comes from parameterised queries, as everywhere else
 * in this repo.
 */
export function normaliseRollNumber(input: string): string {
  if (typeof input !== 'string') return ''
  return input
    // Zero-width space/non-joiner/joiner, BOM, and non-breaking space. Written as
    // escapes deliberately: literal invisible characters here would be unreviewable
    // and one careless edit away from silently changing the stored key.
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

/** Accepts an ALREADY-NORMALISED value. See the header for why the rules are this loose. */
export function isPlausibleRollNumber(normalised: string): boolean {
  if (normalised.length < ROLL_MIN_LENGTH || normalised.length > ROLL_MAX_LENGTH) return false
  return /[0-9]/.test(normalised)
}

export interface RosterEntry {
  roll: string
  name: string | null
}

export interface RosterRejection {
  /** 1-based line number as the instructor sees it in their paste. */
  line: number
  /** The original text, verbatim, so the instructor can find and fix it. */
  raw: string
  reason: 'too-short' | 'too-long' | 'no-digit' | 'empty'
}

export interface RosterPasteResult {
  entries: RosterEntry[]
  invalid: RosterRejection[]
  /** Normalised rolls that appeared more than once in the paste. Reported, not an error. */
  duplicatesInPaste: string[]
}

/**
 * Parse a pasted roster. Handles what actually arrives from a spreadsheet: one
 * column of rolls, or two columns separated by a tab (Excel) or a comma (CSV
 * export). Splits on the FIRST separator only, so a name containing a comma
 * survives intact.
 *
 * Returns a receipt rather than a boolean. The instructor must be shown what
 * was rejected and why, verbatim -- a silent "108 of 112 added" is how two
 * students discover on the first day of the pilot that they cannot sign up.
 */
export function parseRosterPaste(text: string): RosterPasteResult {
  const entries: RosterEntry[] = []
  const invalid: RosterRejection[] = []
  const seen = new Set<string>()
  const duplicates = new Set<string>()

  const lines = String(text ?? '').split(/\r?\n/)

  lines.forEach((rawLine, i) => {
    const line = i + 1
    // A blank line is not a mistake worth reporting -- trailing newlines are
    // normal in any paste.
    if (rawLine.trim() === '') return

    const sepIndex = ((): number => {
      const tab = rawLine.indexOf('\t')
      const comma = rawLine.indexOf(',')
      if (tab === -1) return comma
      if (comma === -1) return tab
      return Math.min(tab, comma)
    })()

    const rollPart = sepIndex === -1 ? rawLine : rawLine.slice(0, sepIndex)
    const namePart = sepIndex === -1 ? '' : rawLine.slice(sepIndex + 1).trim()

    const roll = normaliseRollNumber(rollPart)

    if (roll === '') {
      invalid.push({ line, raw: rawLine, reason: 'empty' })
      return
    }
    if (roll.length < ROLL_MIN_LENGTH) {
      invalid.push({ line, raw: rawLine, reason: 'too-short' })
      return
    }
    if (roll.length > ROLL_MAX_LENGTH) {
      invalid.push({ line, raw: rawLine, reason: 'too-long' })
      return
    }
    if (!/[0-9]/.test(roll)) {
      // Almost always a header row ("Roll No", "S.No", "Name").
      invalid.push({ line, raw: rawLine, reason: 'no-digit' })
      return
    }

    if (seen.has(roll)) {
      duplicates.add(roll)
      return
    }
    seen.add(roll)
    entries.push({ roll, name: namePart === '' ? null : namePart })
  })

  return { entries, invalid, duplicatesInPaste: [...duplicates] }
}
