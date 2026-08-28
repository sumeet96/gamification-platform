// Purge the reserved test pupil T-808 and return its roster rows to unclaimed.
//
// Run:  node --env-file=.env.local scripts/reset-test-pupil.mjs           (dry run)
//       node --env-file=.env.local scripts/reset-test-pupil.mjs --apply   (commits)
//
// WHY THIS EXISTS
//
// T-808 is the one account all end-to-end student testing runs through
// (lib/identity/test-pupil.ts). Two things follow, and this script is both:
//
//   1. Everything testing generates has to be removable, or the "research
//      dataset" accumulates play sessions that were never a participant. The
//      pilot database already carries 133 such events from three unmarked dummy
//      students (HANDOFF.md §33); the point of a reserved roll number is that
//      this never happens again by accident.
//
//   2. students_roll_number_upper_idx is GLOBAL and partial, so exactly one
//      T-808 student can exist database-wide. Testing signup a second time is
//      impossible until the first account is gone and the roster row is
//      unclaimed again. That is what this restores.
//
// THIS ONE DELETES EVENT ROWS -- AND DIVERGES FROM reset-course-data.mjs
//
// scripts/reset-course-data.mjs deliberately ANONYMISES events (nulls
// student_id and course_id in lockstep) rather than deleting them, because
// those rows are the only record of real prior end-to-end runs and the event
// log is the deliverable.
//
// This script deletes instead, and the difference is the point. An anonymised
// T-808 row is indistinguishable from the 13 null-student_id rows already
// sitting in the table -- it is precisely the garbage a reserved roll number
// exists to keep out. These rows are known-synthetic by construction: they were
// produced by a roll number that no human was ever issued.
//
// The blast radius is bounded by construction: every delete below is keyed on
// the single student id resolved from upper(roll_number) = 'T808', never on a
// course, a date range, or anything an operator types. If no such student
// exists the script reports that and changes nothing.
//
// AGENTS.md's "retired, never deleted" rule is about content_items, whose ids
// events point AT; nothing points at an events row, so deleting one dangles
// nothing.

import pkg from 'pg'
import { TEST_PUPIL_ROLL } from '../lib/identity/test-pupil.ts'

const { Pool } = pkg

const APPLY = process.argv.includes('--apply')

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Run with: node --env-file=.env.local scripts/reset-test-pupil.mjs')
  process.exit(1)
}

const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const client = await pool.connect()

try {
  console.log(APPLY ? '=== APPLY (will COMMIT) ===' : '=== DRY RUN (will ROLLBACK) ===')
  console.log(`reserved roll number: ${TEST_PUPIL_ROLL}`)

  // Resolved ONCE, up front. Every statement below keys on this id.
  const found = await client.query(
    `select id, email, name, created_at from students where upper(roll_number) = $1`,
    [TEST_PUPIL_ROLL]
  )

  if (found.rows.length > 1) {
    // Cannot happen while students_roll_number_upper_idx exists. If it somehow
    // does, stop rather than guess which one to purge.
    console.error(`REFUSING: ${found.rows.length} students hold roll number ${TEST_PUPIL_ROLL}.`)
    console.error('The global unique index should make this impossible. Investigate before deleting anything.')
    process.exit(1)
  }

  const student = found.rows[0] ?? null

  if (student) {
    console.log(`student: ${student.id}  <${student.email}>  "${student.name}"  created ${student.created_at.toISOString()}`)
  } else {
    console.log(`student: none -- no account currently holds ${TEST_PUPIL_ROLL}`)
  }

  const rosterRows = await client.query(
    `select course_id, claimed_by from course_roster where roll_number = $1 order by course_id`,
    [TEST_PUPIL_ROLL]
  )
  const claimed = rosterRows.rows.filter((r) => r.claimed_by !== null)
  console.log(`roster rows: ${rosterRows.rows.length} (${claimed.length} claimed)`)
  if (rosterRows.rows.length === 0) {
    console.log(`  NOTE: no roster row exists. Apply db/037_add_test_pupil_roster.sql first,`)
    console.log(`        or signup will refuse ${TEST_PUPIL_ROLL} as "not on the class list".`)
  }

  await client.query('begin')

  let deletedEvents = 0
  let deletedEnrollments = 0
  let deletedStudents = 0

  if (student) {
    // Order is forced by the FKs, all NO ACTION:
    //   events.student_id -> students(id)
    //   course_enrollments.student_id -> students(id)
    //   course_roster(claimed_by, roll_number) -> students(id, roll_number)
    // The roster FK is DEFERRABLE INITIALLY DEFERRED, so it would survive until
    // commit either way -- clearing it explicitly first is done so the intent is
    // visible in this file rather than resting on a deferral.
    const ev = await client.query(`delete from events where student_id = $1`, [student.id])
    deletedEvents = ev.rowCount

    const en = await client.query(`delete from course_enrollments where student_id = $1`, [student.id])
    deletedEnrollments = en.rowCount

    // Both columns together: course_roster_claim_pair_check enforces
    // (claimed_by is null) = (claimed_at is null), so nulling one alone is the
    // exact shape it forbids.
    await client.query(
      `update course_roster set claimed_by = null, claimed_at = null where claimed_by = $1`,
      [student.id]
    )

    const st = await client.query(`delete from students where id = $1`, [student.id])
    deletedStudents = st.rowCount
  } else {
    // No account, but a roster row can still be stranded as claimed if a
    // previous purge was interrupted between the student delete and the reset.
    const stranded = await client.query(
      `update course_roster set claimed_by = null, claimed_at = null
        where roll_number = $1 and claimed_by is not null`,
      [TEST_PUPIL_ROLL]
    )
    if (stranded.rowCount > 0) console.log(`released ${stranded.rowCount} stranded roster claim(s)`)
  }

  console.log('')
  console.log(`events deleted:      ${deletedEvents}`)
  console.log(`enrollments deleted: ${deletedEnrollments}`)
  console.log(`students deleted:    ${deletedStudents}`)
  console.log(`roster rows released to unclaimed: ${claimed.length}`)

  // Belt and braces: nothing outside T-808 may have been touched.
  const survivors = await client.query(
    `select count(*)::int as n from students where upper(roll_number) = $1`,
    [TEST_PUPIL_ROLL]
  )
  if (APPLY && survivors.rows[0].n !== 0) {
    throw new Error(`post-condition failed: ${survivors.rows[0].n} T-808 student(s) still present`)
  }

  if (APPLY) {
    await client.query('commit')
    console.log('\nCOMMITTED. Signup is testable again with roll number T-808.')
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
