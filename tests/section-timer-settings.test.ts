import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const source = readFileSync(path.join(process.cwd(), 'app/instructor/courses/[id]/roster/roster-actions.ts'), 'utf8')
const synchronization = readFileSync(path.join(process.cwd(), 'lib/instructor/section-timer.ts'), 'utf8')

test('updateSectionTimerSetting checks instructor authentication and course ownership', () => {
  const start = source.indexOf('export async function updateSectionTimerSetting')
  assert.ok(start !== -1, 'Expected updateSectionTimerSetting export')
  const action = source.slice(start)

  assert.match(action, /getCurrentInstructor\(\)/, 'Must authenticate instructor')
  assert.match(action, /instructor_id = \$\{instructor\.id\}/, 'Must verify course ownership')
})

test('updateSectionTimerSetting enforces strict timer_arm validation', () => {
  const start = source.indexOf('export async function updateSectionTimerSetting')
  const action = source.slice(start)

  assert.match(action, /timerArm !== 'time-tight' && timerArm !== 'time-off'/, 'Must validate timer arm')
  assert.match(action, /!section/, 'Must validate section is non-empty')
})

test('updateSectionTimerSetting upserts course_section_settings and synchronizes enrolled students', () => {
  const start = source.indexOf('export async function updateSectionTimerSetting')
  const action = source.slice(start)

  assert.match(action, /await synchronizeSectionTimer\(sql, courseId, section, timerArm/)
  assert.match(synchronization, /insert into course_section_treatment_history/, 'Must record treatment history ledger (F8)')
  assert.match(synchronization, /insert into course_section_settings/, 'Must upsert course_section_settings')
  assert.match(synchronization, /update course_enrollments ce[\s\S]+set experimental_arm = \$\{timerArm\}[\s\S]+cr\.section = \$\{section\}/,
    'Must update course_enrollments for all students enrolled in that section')
})

test('updateSectionTimerSetting revalidates both course and roster pages', () => {
  const start = source.indexOf('export async function updateSectionTimerSetting')
  const action = source.slice(start)

  assert.match(action, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}`\)/)
  assert.match(action, /revalidatePath\(`\/instructor\/courses\/\$\{courseId\}\/roster`\)/)
})
