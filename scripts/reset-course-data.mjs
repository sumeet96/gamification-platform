// Pre-pilot reset of instructor/course data.
//
// Run:  node --env-file=.env.local scripts/reset-course-data.mjs           (dry run)
//       node --env-file=.env.local scripts/reset-course-data.mjs --apply   (commits)
//
// WHAT IT DOES, AND WHAT IT DELIBERATELY DOES NOT
//
// Retires (never deletes) every active content_item with reason
// 'pre-pilot-reset' -- the reason value db/023 added for exactly this. Content
// items are retired rather than deleted because events.content_item_id points
// at them; deleting the rows would leave dangling pointers and make the event
// log unanalysable. This is the AGENTS.md rule "content items are retired,
// never deleted", and it is why this script has no DELETE against content_items.
//
// Deletes the roster: course_enrollments, then courses, then instructors, in
// that order because every FK is NO ACTION and will otherwise refuse.
//
// Leaves alone, on purpose:
//   - students and event ROWS. Asked for explicitly: the existing test student
//     and the event history are the only record of prior end-to-end runs. Note
//     the enrollment rows DO go, so surviving students are left unenrolled.
//
//     CAVEAT since db/031 (21 Aug 2026): events are no longer left untouched.
//     events.course_id FKs to courses with NO ACTION, so `delete from courses`
//     is refused while any event still points at a course. Before the deletes,
//     this script therefore ANONYMISES those rows -- student_id and course_id
//     are nulled together, in lockstep. Both, never one: db/032's CHECK is
//     `student_id is null or course_id is not null`, so nulling course_id alone
//     on a student-attributed row is precisely the shape it forbids. No event
//     row is deleted and the count is unchanged; what is lost is the link from
//     a surviving student to their prior events. That was chosen deliberately
//     over deleting the rows.
//   - sources. There is no retirement mechanism for them (status is only
//     pending/processing/ready/failed) and retained content_items FK into
//     them, so they cannot be deleted without breaking the retire decision.
//     Their uploaded_by will dangle once instructors are gone -- there is no
//     FK on that column, so this is inert, but it is a real loss of provenance.
//   - board tables. All four were empty at the time this was written.

import pkg from 'pg'
const { Pool } = pkg

const APPLY = process.argv.includes('--apply')
const pool = new Pool({ connectionString: process.env.DATABASE_URL })

const counts = async (client) => {
  const one = async (sql) => (await client.query(sql)).rows[0].n
  return {
    instructors: await one('select count(*)::int as n from instructors'),
    courses: await one('select count(*)::int as n from courses'),
    enrollments: await one('select count(*)::int as n from course_enrollments'),
    active_items: await one('select count(*)::int as n from content_items where retired_at is null'),
    retired_items: await one('select count(*)::int as n from content_items where retired_at is not null'),
    sources: await one('select count(*)::int as n from sources'),
    students: await one('select count(*)::int as n from students'),
    events: await one('select count(*)::int as n from events'),
  }
}

const client = await pool.connect()
try {
  console.log(APPLY ? '=== APPLY (will COMMIT) ===' : '=== DRY RUN (will ROLLBACK) ===')
  const before = await counts(client)
  console.log('before:', JSON.stringify(before))

  await client.query('begin')

  const retired = await client.query(
    `update content_items
        set retired_at = now(), retired_reason = 'pre-pilot-reset'
      where retired_at is null`
  )
  // db/031: nulls student_id and course_id TOGETHER. Never one without the
  // other -- db/032's CHECK forbids student_id NOT NULL + course_id NULL.
  const anon = await client.query(
    `update events
        set student_id = null, course_id = null
      where course_id is not null`
  )
  const enr = await client.query('delete from course_enrollments')
  const crs = await client.query('delete from courses')
  const ins = await client.query('delete from instructors')

  console.log('content_items retired :', retired.rowCount)
  console.log('events anonymised     :', anon.rowCount)
  console.log('enrollments deleted   :', enr.rowCount)
  console.log('courses deleted       :', crs.rowCount)
  console.log('instructors deleted   :', ins.rowCount)

  const after = await counts(client)
  console.log('after: ', JSON.stringify(after))

  if (after.events !== before.events || after.students !== before.students) {
    throw new Error('guard: events or students changed; this script must never touch them')
  }
  const stragglers = (
    await client.query(
      `select count(*)::int as n from events
        where course_id is not null
           or (student_id is not null and course_id is null)`
    )
  ).rows[0].n
  if (stragglers !== 0) {
    throw new Error(
      `guard: ${stragglers} event row(s) still reference a course, or hold the ` +
        'db/032-forbidden shape student_id NOT NULL + course_id NULL'
    )
  }
  if (after.sources !== before.sources) {
    throw new Error('guard: sources changed; this script must never touch them')
  }
  if (after.active_items !== 0) {
    throw new Error('guard: active content items remain after the retire pass')
  }

  await client.query(APPLY ? 'commit' : 'rollback')
  console.log(APPLY ? 'COMMITTED' : 'ROLLED BACK (dry run) -- re-run with --apply to commit')
} catch (e) {
  await client.query('rollback')
  console.error('FAILED, rolled back:', e.message)
  process.exitCode = 1
} finally {
  client.release()
  await pool.end()
}
