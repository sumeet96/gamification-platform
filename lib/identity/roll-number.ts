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
 * Does this FIELD look like the roll-number column? Used ONLY to choose between
 * two columns -- never to accept or reject a value. The fallback when neither
 * column wins is always column 1, so nothing this rejects is ever lost.
 *
 * The internal-whitespace rule is what makes detection work on real rosters. A
 * roll number has no space inside it, but the normaliser strips spaces, so a
 * name like "Student 001" or "Asha 2" would otherwise normalise to a perfectly
 * plausible roll and outvote the actual roll beside it.
 *
 * The '@' rule is the same idea for a Name/Email/Roll export: "asha25@x.com"
 * normalises to ASHA25XCOM, which is a perfectly plausible roll number. No roll
 * number contains an '@'. Both checks look at the RAW field, because
 * normalisation is exactly what destroys the evidence.
 */
function looksLikeRollField(field: string): boolean {
  const trimmed = field.trim()
  if (trimmed === '' || /\s/.test(trimmed) || trimmed.includes('@')) return false
  return isPlausibleRollNumber(normaliseRollNumber(trimmed))
}

/** Index of the first tab or comma, or -1. Tab and comma rank equally; whichever comes first wins. */
function firstSeparator(s: string): number {
  const tab = s.indexOf('\t')
  const comma = s.indexOf(',')
  if (tab === -1) return comma
  if (comma === -1) return tab
  return Math.min(tab, comma)
}

interface SplitLine {
  field1: string
  /** Everything after the first separator, kept whole. */
  rest: string
  field2: string
  /** Everything after the second separator. */
  afterField2: string
  hasSeparator: boolean
}

function splitLine(rawLine: string): SplitLine {
  const sepIndex = firstSeparator(rawLine)
  if (sepIndex === -1) {
    return { field1: rawLine, rest: '', field2: '', afterField2: '', hasSeparator: false }
  }
  const rest = rawLine.slice(sepIndex + 1)
  const restSep = firstSeparator(rest)
  return {
    field1: rawLine.slice(0, sepIndex),
    rest,
    field2: restSep === -1 ? rest : rest.slice(0, restSep),
    afterField2: restSep === -1 ? '' : rest.slice(restSep + 1),
    hasSeparator: true,
  }
}

/**
 * Decide, for the WHOLE paste, which of the first two columns holds the roll.
 *
 * This is deliberately a vote across every line rather than a decision per line.
 * A per-line decision looks equivalent and is not: with an "S.No, Roll, Name"
 * spreadsheet the serial column is implausible while it is 1 or 2 digits and
 * becomes plausible at 100, so the first 99 students parse correctly and the
 * rest are silently filed under their row number, with a receipt that says
 * "110 added" and reports nothing wrong. A whole-paste vote cannot split that
 * way, because 110 rolls in column 2 outvote 11 three-digit serials in column 1.
 *
 * When both columns are plausible on EVERY line the count ties, and a zero-padded
 * serial ("001,G25111,Asha") is exactly that case. The tie-break is then which
 * column carries letters: G25111 is a stronger roll candidate than a bare 001.
 * This is only ever a tie-break -- a genuinely all-numeric roster still wins on
 * count, because the name column beside it is not plausible at all.
 *
 * Remaining ties go to roll-first, which is what keeps every pre-existing
 * roll-first fixture behaving identically.
 */
function detectRollColumn(lines: string[]): 1 | 2 {
  let votes1 = 0
  let votes2 = 0
  let letters1 = 0
  let letters2 = 0
  for (const rawLine of lines) {
    if (rawLine.trim() === '') continue
    const { field1, field2, hasSeparator } = splitLine(rawLine)
    // A one-column line says nothing about column order.
    if (!hasSeparator) continue
    if (looksLikeRollField(field1)) {
      votes1++
      if (/[A-Z]/.test(normaliseRollNumber(field1))) letters1++
    }
    if (looksLikeRollField(field2)) {
      votes2++
      if (/[A-Z]/.test(normaliseRollNumber(field2))) letters2++
    }
  }
  if (votes1 !== votes2) return votes2 > votes1 ? 2 : 1
  return letters2 > letters1 ? 2 : 1
}

/**
 * Parse a pasted roster. Handles what actually arrives from a spreadsheet: one
 * column of rolls, or two columns separated by a tab (Excel) or a comma (CSV
 * export).
 *
 * COLUMN ORDER IS DETECTED, NOT ASSUMED. The order the instructor's spreadsheet
 * happens to use is not knowable in advance, and it is not worth a configuration
 * switch or a question they have to answer correctly before 110 students can
 * sign up. `detectRollColumn` votes across the whole paste -- see there for why
 * a per-line decision is actively dangerous. Ties go to roll-first, so every
 * pre-existing roll-first fixture behaves identically.
 *
 * When no column wins, column 1 is used, so nothing detection dislikes is ever
 * lost, and a header row ("Roll No,Name") still comes back as one 'no-digit'
 * rejection rather than something confusing about the second column.
 *
 * Known limits, both accepted because they REJECT VISIBLY rather than corrupt
 * silently -- the receipt shows the offending line verbatim and the instructor
 * can fix the paste:
 *   - a name-first paste whose NAME contains the separator ("Menon, Asha,G25111")
 *     rejects, because neither of the first two columns is a roll. Roll-first
 *     pastes are immune: only the first separator is honoured there.
 *   - only the first two columns are examined, so a Name/Email/Roll export with
 *     the roll in column 3 rejects rather than storing the email column.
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

  // Decided ONCE, from the whole paste, before any line is parsed.
  const rollColumn = detectRollColumn(lines)

  lines.forEach((rawLine, i) => {
    const line = i + 1
    // A blank line is not a mistake worth reporting -- trailing newlines are
    // normal in any paste.
    if (rawLine.trim() === '') return

    const { field1, rest, field2, afterField2, hasSeparator } = splitLine(rawLine)

    let rollPart: string
    let namePart: string

    if (rollColumn === 1 || !hasSeparator) {
      // Roll-first. `rest` is kept whole, so a line only ever splits once and a
      // comma inside the name survives -- the original guarantee, unchanged.
      rollPart = field1
      namePart = rest.trim()
    } else {
      // Name-first: field 2 is the roll and field 1 is the name.
      rollPart = field2
      // A leading serial column ("1, G25111, Asha Menon") is the other common
      // Excel shape, and taking field 1 there would file every student under
      // their row number. If field 1 is purely numeric it is a serial, not a
      // name, so fall through to what follows the roll.
      namePart = /^[0-9]+$/.test(field1.trim()) ? afterField2.trim() : field1.trim()
    }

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
