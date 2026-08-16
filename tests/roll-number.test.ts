import test from 'node:test'
import assert from 'node:assert/strict'

import {
  normaliseRollNumber,
  isPlausibleRollNumber,
  parseRosterPaste,
  ROLL_MIN_LENGTH,
  ROLL_MAX_LENGTH,
} from '../lib/identity/roll-number.ts'

// The point of this file is YIELD as much as precision.
//
// An over-rejecting validator is not the safe direction: a roll number this
// module refuses is a student who cannot sign up at all, and the failure shows
// up during the pilot as "the app says I'm not on the class list". Four times
// in this project a guard has been tightened into destroying yield. So every
// acceptance case below is a real shape a student or an instructor's
// spreadsheet can plausibly produce, and they matter more than the rejections.

const ZWSP = '​'
const BOM = '﻿'
const NBSP = ' '

test('normaliseRollNumber: real-world spellings all collapse to one key', () => {
  const canonical = 'G25111'
  const variants = [
    'G25111',
    'g25111',
    ' G25111 ',
    'G-25111',
    'G 25111',
    'g-25111  ',
    `${BOM}G25111`,
    `G25111${ZWSP}`,
    `G${NBSP}25111`,
    'G/25111',
    'G.25111',
  ]
  for (const v of variants) {
    assert.equal(normaliseRollNumber(v), canonical, `variant ${JSON.stringify(v)} should normalise to ${canonical}`)
  }
})

test('normaliseRollNumber: other programme prefixes survive', () => {
  assert.equal(normaliseRollNumber('GM24007'), 'GM24007')
  assert.equal(normaliseRollNumber('h25001'), 'H25001')
  assert.equal(normaliseRollNumber('B24999'), 'B24999')
  assert.equal(normaliseRollNumber('bm-23-014'), 'BM23014')
})

test('normaliseRollNumber: non-string and empty input do not throw', () => {
  assert.equal(normaliseRollNumber(''), '')
  assert.equal(normaliseRollNumber('   '), '')
  // @ts-expect-error deliberately wrong type — this runs on untrusted input
  assert.equal(normaliseRollNumber(undefined), '')
  // @ts-expect-error deliberately wrong type
  assert.equal(normaliseRollNumber(null), '')
})

test('isPlausibleRollNumber: accepts the shapes a cohort actually contains', () => {
  const accepted = [
    'G25111',
    'GM24007',
    'H25001',
    'B24999',
    '25111', // a purely NUMERIC roll list must not be rejected wholesale
    'A1B',   // minimum length, has a digit
    'X'.repeat(ROLL_MAX_LENGTH - 1) + '9', // maximum length
  ]
  for (const r of accepted) {
    assert.equal(isPlausibleRollNumber(r), true, `${r} must be accepted`)
  }
})

test('isPlausibleRollNumber: rejects only genuine garbage', () => {
  assert.equal(isPlausibleRollNumber(''), false)
  assert.equal(isPlausibleRollNumber('A9'), false, 'below minimum length')
  assert.equal(isPlausibleRollNumber('9'.repeat(ROLL_MAX_LENGTH + 1)), false, 'above maximum length')
  // No digit: this is what catches a pasted spreadsheet header.
  assert.equal(isPlausibleRollNumber('ROLLNO'), false)
  assert.equal(isPlausibleRollNumber('SNO'), false)
  assert.equal(isPlausibleRollNumber('NAME'), false)
})

test('isPlausibleRollNumber: no letter is required', () => {
  // If the instructor pastes a numeric-only list, requiring a letter would
  // reject the entire cohort in one action.
  assert.equal(isPlausibleRollNumber('001'), true)
  assert.equal(isPlausibleRollNumber('25111'), true)
})

test('normaliseRollNumber is not a security boundary', () => {
  // It strips, it does not escape. Parameterised queries are what make this
  // safe; this assertion exists so nobody later mistakes it for sanitisation.
  assert.equal(normaliseRollNumber("G25111'; drop table students;--"), 'G25111DROPTABLESTUDENTS')
})

test('parseRosterPaste: one column, LF and CRLF, trailing blank lines', () => {
  const lf = parseRosterPaste('G25111\nG25112\nG25113\n')
  assert.deepEqual(lf.entries.map(e => e.roll), ['G25111', 'G25112', 'G25113'])
  assert.equal(lf.invalid.length, 0, 'a trailing newline is not an error')

  const crlf = parseRosterPaste('G25111\r\nG25112\r\n\r\n')
  assert.deepEqual(crlf.entries.map(e => e.roll), ['G25111', 'G25112'])
  assert.equal(crlf.invalid.length, 0, 'CRLF and blank lines are not errors')
})

test('parseRosterPaste: two columns via tab (Excel) and comma (CSV)', () => {
  const tab = parseRosterPaste('G25111\tAsha Rao\nG25112\tB Kumar')
  assert.deepEqual(tab.entries, [
    { roll: 'G25111', name: 'Asha Rao' },
    { roll: 'G25112', name: 'B Kumar' },
  ])

  const csv = parseRosterPaste('G25111,Asha Rao\nG25112,B Kumar')
  assert.deepEqual(csv.entries, [
    { roll: 'G25111', name: 'Asha Rao' },
    { roll: 'G25112', name: 'B Kumar' },
  ])
})

test('parseRosterPaste: a name containing a comma survives', () => {
  // Split on the FIRST separator only.
  const r = parseRosterPaste('G25111\tRao, Asha')
  assert.deepEqual(r.entries, [{ roll: 'G25111', name: 'Rao, Asha' }])
})

test('parseRosterPaste: name-first columns are detected, not assumed', () => {
  // The instructor's column order is not knowable in advance and is deliberately
  // not a question they have to answer correctly before 110 students can sign up.
  const tab = parseRosterPaste('Asha Rao\tG25111\nB Kumar\tG25112')
  assert.deepEqual(tab.entries, [
    { roll: 'G25111', name: 'Asha Rao' },
    { roll: 'G25112', name: 'B Kumar' },
  ])

  const csv = parseRosterPaste('Asha Rao,G25111\nB Kumar,G25112')
  assert.deepEqual(csv.entries, [
    { roll: 'G25111', name: 'Asha Rao' },
    { roll: 'G25112', name: 'B Kumar' },
  ])
})

test('parseRosterPaste: one-column lines mixed in with two-column lines still parse', () => {
  // A one-column line casts no vote on column order and is always read as a roll.
  const r = parseRosterPaste('Asha Rao\tG25111\nB Kumar\tG25112\nG25113')
  assert.deepEqual(r.entries, [
    { roll: 'G25111', name: 'Asha Rao' },
    { roll: 'G25112', name: 'B Kumar' },
    { roll: 'G25113', name: null },
  ])
  assert.equal(r.invalid.length, 0)
})

test('parseRosterPaste: a 3-digit serial column does not flip detection mid-paste', () => {
  // REGRESSION. Orientation used to be decided per line, and a serial column is
  // implausible at "99" but plausible at "100". The first 99 students parsed
  // correctly and the rest were silently filed under their row number, with a
  // receipt reporting nothing wrong. A whole-paste vote cannot split that way.
  const lines: string[] = []
  for (let i = 1; i <= 110; i++) {
    lines.push(`${i},G25${String(i).padStart(3, '0')},Student ${i}`)
  }
  const r = parseRosterPaste(lines.join('\n'))

  assert.equal(r.entries.length, 110)
  assert.equal(r.invalid.length, 0)
  assert.ok(
    r.entries.every(e => /^G25\d{3}$/.test(e.roll)),
    'every roll must come from the roll column, not the serial column'
  )
  assert.deepEqual(r.entries[99], { roll: 'G25100', name: 'Student 100' }, 'row 100 is where it used to break')
  assert.deepEqual(r.entries[109], { roll: 'G25110', name: 'Student 110' })
})

test('parseRosterPaste: zero-padded serials do not win the column vote either', () => {
  const r = parseRosterPaste('001,G25111,Asha\n002,G25112,Bala')
  assert.deepEqual(r.entries, [
    { roll: 'G25111', name: 'Asha' },
    { roll: 'G25112', name: 'Bala' },
  ])
})

test('parseRosterPaste: an email column never wins the roll column', () => {
  // "asha25@x.com" normalises to ASHA25XCOM, a perfectly plausible roll. Storing
  // that would lock out the whole cohort. Rejecting visibly is the safe failure.
  const r = parseRosterPaste('Asha Rao,asha25@x.com,G25111\nB Kumar,bk@x.com,G25112')
  assert.ok(
    r.entries.every(e => !e.roll.includes('XCOM')),
    'an email must never be stored as a roll number'
  )
  assert.equal(r.entries.length, 0, 'column 3 is out of range, so these reject rather than corrupt')
  assert.equal(r.invalid.length, 2, 'and the instructor is told, verbatim')
  assert.equal(r.invalid[0].raw, 'Asha Rao,asha25@x.com,G25111')
})

test('parseRosterPaste: roll-first wins when both columns could be rolls', () => {
  // Ambiguity resolves toward roll-first, which is what keeps every pre-existing
  // roll-first fixture behaving identically.
  const r = parseRosterPaste('G25111,25112')
  assert.deepEqual(r.entries, [{ roll: 'G25111', name: '25112' }])
})

test('parseRosterPaste: a leading serial column does not become the name', () => {
  // "S.No, Roll, Name" is the other common Excel shape. Taking field 1 blindly
  // would file every student under their row number.
  const r = parseRosterPaste('1,G25111,Asha Menon\n2,G25112,B Kumar')
  assert.deepEqual(r.entries, [
    { roll: 'G25111', name: 'Asha Menon' },
    { roll: 'G25112', name: 'B Kumar' },
  ])
})

test('parseRosterPaste: a name-first header row is rejected once, against the first column', () => {
  const r = parseRosterPaste('Name,Roll No\nAsha,G25111')
  assert.deepEqual(r.entries, [{ roll: 'G25111', name: 'Asha' }])
  assert.equal(r.invalid.length, 1, 'one rejection, not one per column')
  assert.equal(r.invalid[0].line, 1)
  assert.equal(r.invalid[0].raw, 'Name,Roll No')
  assert.equal(r.invalid[0].reason, 'no-digit')
})

test('parseRosterPaste: a roll written with an internal space still lands, via the field-1 fallback', () => {
  // Detection disqualifies both fields here (both contain whitespace), and the
  // fallback is field 1 -- which is the roll. Detection must never be able to
  // lose a value that the old roll-first parser would have accepted.
  const r = parseRosterPaste('G 25111\tAsha Rao')
  assert.deepEqual(r.entries, [{ roll: 'G25111', name: 'Asha Rao' }])
})

test('parseRosterPaste: KNOWN LIMIT -- a name-first name containing the separator rejects', () => {
  // Pinned deliberately rather than fixed. Neither of the first two fields is a
  // roll, so the line is reported verbatim and the instructor can see why.
  // Roll-first pastes are immune: only the first separator is honoured there.
  const r = parseRosterPaste('Menon, Asha,G25111')
  assert.equal(r.entries.length, 0)
  assert.equal(r.invalid.length, 1)
  assert.equal(r.invalid[0].raw, 'Menon, Asha,G25111', 'reported verbatim so it is fixable')
})

test('parseRosterPaste: name-first 110-row paste keeps full yield', () => {
  // The yield half of the detection change. Precision-only tests are how an
  // over-rejecting parser ships.
  const lines: string[] = []
  for (let i = 1; i <= 110; i++) {
    const n = String(i).padStart(3, '0')
    const spellings = [`G25${n}`, `g25${n}`, `G-25${n}`, ` G25${n} `]
    lines.push('Student ' + n + '\t' + spellings[i % spellings.length])
  }
  const r = parseRosterPaste(lines.join('\r\n') + '\r\n')
  assert.equal(r.entries.length, 110, 'a name-first cohort must not be silently lost')
  assert.equal(r.invalid.length, 0)
  assert.ok(r.entries.every(e => /^G25\d{3}$/.test(e.roll)))
  assert.ok(r.entries.every(e => /^Student \d{3}$/.test(e.name ?? '')), 'names land in the name field')
})

test('parseRosterPaste: a header row lands in invalid, not in the roster', () => {
  const r = parseRosterPaste('Roll No,Name\nG25111,Asha\nG25112,Bala')
  assert.deepEqual(r.entries.map(e => e.roll), ['G25111', 'G25112'])
  assert.equal(r.invalid.length, 1)
  assert.equal(r.invalid[0].line, 1, 'line numbers are 1-based as the instructor sees them')
  assert.equal(r.invalid[0].raw, 'Roll No,Name', 'the rejected line is reported verbatim')
  assert.equal(r.invalid[0].reason, 'no-digit')
})

test('parseRosterPaste: duplicates are reported once and added once', () => {
  const r = parseRosterPaste('G25111\nG25112\ng-25111\nG25111')
  assert.deepEqual(r.entries.map(e => e.roll), ['G25111', 'G25112'])
  assert.deepEqual(r.duplicatesInPaste, ['G25111'])
  assert.equal(r.invalid.length, 0, 'a duplicate is not an error, it is a note')
})

test('parseRosterPaste: rejections carry a usable reason and the raw line', () => {
  const r = parseRosterPaste([
    'G25111',
    'ab',                       // too short after normalising
    '9'.repeat(ROLL_MAX_LENGTH + 5), // too long
    '---',                      // normalises to empty
    'G25112',
  ].join('\n'))

  assert.deepEqual(r.entries.map(e => e.roll), ['G25111', 'G25112'])
  const byReason = Object.fromEntries(r.invalid.map(i => [i.reason, i]))
  assert.ok(byReason['too-short'], 'short values are reported')
  assert.ok(byReason['too-long'], 'long values are reported')
  assert.ok(byReason['empty'], 'punctuation-only values are reported')
  for (const bad of r.invalid) {
    assert.equal(typeof bad.raw, 'string')
    assert.ok(bad.line >= 1)
  }
})

test('parseRosterPaste: realistic 110-row paste keeps full yield', () => {
  // The yield check that matters: a whole cohort, in mixed spellings, must
  // survive. If this ever drops below 110, students are being silently lost.
  const lines: string[] = []
  for (let i = 1; i <= 110; i++) {
    const n = String(i).padStart(3, '0')
    const spellings = [`G25${n}`, `g25${n}`, `G-25${n}`, ` G25${n} `]
    lines.push(spellings[i % spellings.length] + '\tStudent ' + n)
  }
  const r = parseRosterPaste(lines.join('\r\n') + '\r\n')
  assert.equal(r.entries.length, 110, 'every student in the cohort must be accepted')
  assert.equal(r.invalid.length, 0)
  assert.equal(r.duplicatesInPaste.length, 0)
  assert.ok(r.entries.every(e => /^G25\d{3}$/.test(e.roll)), 'all normalise to canonical form')
})

test('parseRosterPaste: empty and whitespace-only input is not an error', () => {
  for (const input of ['', '\n', '   \n\t\n']) {
    const r = parseRosterPaste(input)
    assert.equal(r.entries.length, 0)
    assert.equal(r.invalid.length, 0)
  }
})

test('the roster paste and signup share one normaliser', () => {
  // The failure this guards against: the two paths diverging so that a roster
  // key can never be matched by anything a student types. Both call sites must
  // agree for every acceptance fixture above.
  const typedByStudent = ' g-25111 '
  const pastedByInstructor = 'G25111\tAsha'
  const parsed = parseRosterPaste(pastedByInstructor)
  assert.equal(parsed.entries[0].roll, normaliseRollNumber(typedByStudent))
})

test('exported bounds are sane', () => {
  assert.ok(ROLL_MIN_LENGTH >= 1 && ROLL_MIN_LENGTH < ROLL_MAX_LENGTH)
  assert.ok(ROLL_MAX_LENGTH <= 64)
})
