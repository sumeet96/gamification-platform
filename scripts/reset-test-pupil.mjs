// Purge the reserved test pupils (T808C<courseId>) and return their roster rows
// to unclaimed.
//
// Run:  node --env-file=.env.local scripts/reset-test-pupil.mjs                (dry run, all courses)
//       node --env-file=.env.local scripts/reset-test-pupil.mjs --apply        (commits, all courses)
//       node --env-file=.env.local scripts/reset-test-pupil.mjs --course 8     (dry run, one course)
//       node --env-file=.env.local scripts/reset-test-pupil.mjs --course 8 --apply
//
// WHY THIS EXISTS
//
// Test pupils are the accounts all end-to-end student testing runs through
// (lib/identity/test-pupil.ts). Two things follow, and this script is both:
//
//   1. Everything testing generates has to be removable, or the research
//      dataset accumulates play sessions that were never a participant. The
//      pilot database already carries 133 such events from three unmarked dummy
//      students (HANDOFF.md §33); a reserved roll number exists so that never
//      happens by accident again.
//
//   2. students_roll_number_upper_idx is global, so one test account per course
//      can exist at a time. Testing signup again is impossible until the
//      existing account is gone and its roster row is unclaimed. That is what
//      this restores.
//
// THIS DELETES EVENT ROWS -- AND DIVERGES FROM reset-course-data.mjs
//
// scripts/reset-course-data.mjs deliberately ANONYMISES events (nulls
// student_id and course_id in lockstep) rather than deleting them, because
// those rows are the only record of real prior end-to-end runs.
//
// This script deletes, and the difference is the point. An anonymised test row
// is indistinguishable from the 13 null-student_id rows already in the table --
// it is precisely the garbage a reserved roll number exists to keep out. These
// rows are known-synthetic by construction: they were produced by a roll number
// no human was ever issued.
//
// Blast radius is bounded by construction: every delete is keyed on student ids
// resolved from the reserved pattern, never on a course, a date range, or
// anything an operator types. --course narrows that set further; it can never
// widen it. AGENTS.md's "retired, never deleted" rule is about content_items,
// whose ids events point AT; nothing points at an events row.

import pkg from 'pg'
import {
  TEST_PUPIL_LIKE,
  TEST_PUPIL_ROLL_PATTERN,
  isTestPupilRoll,
  testPupilRoll,
} from '../lib/identity/test-pupil.ts'

const { Pool } = pkg

const APPLY = process.argv.includes('--apply')

const courseFlag = process.argv.indexOf('--course')
const ONLY_COURSE = courseFlag !== -1 ? process.argv[courseFlag + 1] : null
if (courseFlag !== -1 && !/^[0-9]+$/.test(String(ONLY_COURSE))) {
  console.error('--course needs a numeric course id, e.g. --course 8')
  process.exit(1)
}

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Run with: node --env-file=.env.local scripts/reset-test-pupil.mjs')
  process.exit(1)
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const client = await pool.connect()

try {
  console.log(APPLY ? '=== APPLY (will COMMIT) ===' : '=== DRY RUN (will ROLLBACK) ===')
  console.log(ONLY_COURSE ? `scope: course ${ONLY_COURSE} only (${testPupilRoll(ONLY_COURSE)})` : 'scope: every course')

  // Resolved ONCE, up front, from the reserved pattern. Every statement below
  // keys on these ids.
  //
  // The LIKE is the broad net -- SQL cannot express "digits only" -- so every
  // row it returns is re-checked against TEST_PUPIL_ROLL_PATTERN in JS before
  // anything is deleted. A real student whose roll merely started with the
  // prefix would be filtered out here rather than purged.
  const candidates = await client.query(
    `select id, email, name, roll_number, created_at
       from students
      where upper(roll_number) like $1
      order by roll_number`,
    [TEST_PUPIL_LIKE]
  )

  const rejected = candidates.rows.filter((r) => !isTestPupilRoll(String(r.roll_number).toUpperCase()))
  for (const r of rejected) {
    console.log(`SKIPPING ${r.roll_number} (${r.id}) -- matches the prefix but not ${TEST_PUPIL_ROLL_PATTERN}`)
  }

  let students = candidates.rows.filter((r) => isTestPupilRoll(String(r.roll_number).toUpperCase()))
  if (ONLY_COURSE) {
    const wanted = testPupilRoll(ONLY_COURSE)
    students = students.filter((r) => String(r.roll_number).toUpperCase() === wanted)
  }

  if (students.length === 0) {
    console.log('students: none -- no test account currently exists in scope')
  } else {
    for (const s of students) {
      console.log(`student: ${s.roll_number}  ${s.id}  <${s.email}>  "${s.name}"  created ${s.created_at.toISOString()}`)
    }
  }

  const rosterRows = await client.query(
    ONLY_COURSE
      ? `select course_id, roll_number, claimed_by from course_roster
          where upper(roll_number) = $1 order by course_id`
      : `select course_id, roll_number, claimed_by from course_roster
          where upper(roll_number) like $1 order by course_id`,
    [ONLY_COURSE ? testPupilRoll(ONLY_COURSE) : TEST_PUPIL_LIKE]
  )
  const claimed = rosterRows.rows.filter((r) => r.claimed_by !== null)
  console.log(`roster rows in scope: ${rosterRows.rows.length} (${claimed.length} claimed)`)
  if (rosterRows.rows.length === 0) {
    console.log('  NOTE: no reserved roster row exists in scope. Apply db/038_test_pupil_per_course.sql,')
    console.log('        or signup will refuse the roll number as "not on the class list".')
  }

  await client.query('begin')

  let deletedEvents = 0
  let deletedEnrollments = 0
  let deletedStudents = 0
  let released = 0

  for (const student of students) {
    // Order is forced by the FKs, all NO ACTION:
    //   events.student_id            -> students(id)
    //   course_enrollments.student_id -> students(id)
    //   course_roster(claimed_by, roll_number) -> students(id, roll_number)
    // The roster FK is DEFERRABLE INITIALLY DEFERRED so it would survive until
    // commit either way; clearing it explicitly keeps the intent visible in
    // this file rather than resting on the deferral.
    const ev = await client.query(`delete from events where student_id = $1`, [student.id])
    deletedEvents += ev.rowCount

    const en = await client.query(`delete from course_enrollments where student_id = $1`, [student.id])
    deletedEnrollments += en.rowCount

    // Both columns together: course_roster_claim_pair_check enforces
    // (claimed_by is null) = (claimed_at is null), so nulling one alone is the
    // exact shape it forbids.
    const rel = await client.query(
      `update course_roster set claimed_by = null, claimed_at = null where claimed_by = $1`,
      [student.id]
    )
    released += rel.rowCount

    const st = await client.query(`delete from students where id = $1`, [student.id])
    deletedStudents += st.rowCount
  }

  if (students.length === 0) {
    // No account, but a roster row can still be stranded as claimed if a
    // previous purge was interrupted between the student delete and the reset.
    const stranded = await client.query(
      ONLY_COURSE
        ? `update course_roster set claimed_by = null, claimed_at = null
            where upper(roll_number) = $1 and claimed_by is not null`
        : `update course_roster set claimed_by = null, claimed_at = null
            where upper(roll_number) like $1 and claimed_by is not null`,
      [ONLY_COURSE ? testPupilRoll(ONLY_COURSE) : TEST_PUPIL_LIKE]
    )
    released += stranded.rowCount
    if (stranded.rowCount > 0) console.log(`released ${stranded.rowCount} stranded roster claim(s)`)
  }

  console.log('')
  console.log(`events deleted:      ${deletedEvents}`)
  console.log(`enrollments deleted: ${deletedEnrollments}`)
  console.log(`students deleted:    ${deletedStudents}`)
  console.log(`roster claims released: ${released}`)

  // Post-condition: nothing in scope may survive.
  const survivors = await client.query(
    ONLY_COURSE
      ? `select count(*)::int as n from students where upper(roll_number) = $1`
      : `select count(*)::int as n from students where upper(roll_number) like $1`,
    [ONLY_COURSE ? testPupilRoll(ONLY_COURSE) : TEST_PUPIL_LIKE]
  )
  // rejected rows legitimately survive -- they were never in scope.
  if (APPLY && survivors.rows[0].n !== rejected.length) {
    throw new Error(`post-condition failed: ${survivors.rows[0].n} test student(s) still present`)
  }

  if (APPLY) {
    await client.query('commit')
    console.log('\nCOMMITTED. Signup is testable again with the reserved roll number(s).')
  } else {
    await client.query('rollback')
    console.log('\nROLLED BACK (dry run). Re-run with --apply to commit.')
  }
} catch (err) {
  await client.query('rollback').catch(() => {})
  console.error('\nFAILED, rolled back:', err.message)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
