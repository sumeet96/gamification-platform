import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const source = readFileSync(path.join(process.cwd(), 'app/instructor/courses/[id]/roster/roster-actions.ts'), 'utf8')

test('bulk section fill checks instructor ownership and never overwrites a section', () => {
  const start = source.indexOf('export async function assignMissingRosterSections')
  const end = source.indexOf('export async function addRosterEntries')
  const action = source.slice(start, end)
  assert.match(action, /getCurrentInstructor\(\)/)
  assert.match(action, /instructor_id = \$\{instructor\.id\}/)
  assert.match(action, /cr\.section is null or trim\(cr\.section\) = ''/)
})

test('bulk section fill refuses to move a claimed live timer-arm enrollment', () => {
  const start = source.indexOf('export async function assignMissingRosterSections')
  const end = source.indexOf('export async function addRosterEntries')
  const action = source.slice(start, end)
  assert.match(action, /cr\.claimed_by is null or exists/)
  assert.match(action, /en\.student_id = cr\.claimed_by/)
  assert.match(action, /en\.experimental_arm not in \('time-tight', 'time-off'\)/)
})
