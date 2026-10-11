import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const migration058 = readFileSync(path.join(process.cwd(), 'db/058_section_treatment_history.sql'), 'utf8')
const sectionTimerTs = readFileSync(path.join(process.cwd(), 'lib/instructor/section-timer.ts'), 'utf8')
const rosterActionsTs = readFileSync(path.join(process.cwd(), 'app/instructor/courses/[id]/roster/roster-actions.ts'), 'utf8')

test('migration 058 defines append-only course_section_treatment_history table and triggers', () => {
  assert.match(migration058, /create table if not exists course_section_treatment_history/, 'Must create table')
  assert.match(migration058, /timer_arm\s+text\s+not null check \(timer_arm in \('time-tight', 'time-off'\)\)/, 'Must check timer_arm')
  assert.match(migration058, /effective_from\s+timestamptz\s+not null default now\(\)/, 'Must have effective_from')
  assert.match(migration058, /session_label\s+text/, 'Must support session_label')
  assert.match(migration058, /active_content_release_id\s+text/, 'Must support release id tracking')
  assert.match(migration058, /reject_treatment_history_mutation/, 'Must have immutability guard trigger')
  assert.match(migration058, /before update or delete on course_section_treatment_history/, 'Trigger must block UPDATE and DELETE')
})

test('synchronizeSectionTimer appends to course_section_treatment_history atomically', () => {
  assert.match(sectionTimerTs, /insert into course_section_treatment_history/, 'Must insert into history')
  assert.match(sectionTimerTs, /changed_by, session_label,[\s\S]+active_content_release_id, effective_from/, 'Must capture audit columns')
  assert.match(sectionTimerTs, /from courses c where c\.id = \$\{courseId\}/, 'Must bind to course release')
  assert.match(sectionTimerTs, /sql\.transaction\(\[/, 'Must execute within transaction')
})

test('roster-actions passes instructorId and sessionLabel to synchronizeSectionTimer', () => {
  assert.match(rosterActionsTs, /formData\.get\('sessionLabel'\)/, 'Must extract sessionLabel from form data')
  assert.match(rosterActionsTs, /instructorId:\s*instructor\.id/, 'Must pass instructor.id')
  assert.match(rosterActionsTs, /sessionLabel/, 'Must pass sessionLabel')
})
