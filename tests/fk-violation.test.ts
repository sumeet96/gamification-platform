// Covers lib/db/fk-violation.ts's isEventsStudentFkViolation -- the shared
// predicate that replaced a bare `err.code === '23503'` check at every
// events-insert FK-retry call site once events gained a second foreign key
// (course_id -> courses(id), db/031-in-flight) alongside the pre-existing
// student_id -> students(id) one. A bare 23503 check can no longer tell the
// two apart; this predicate must return true ONLY for a genuine
// events_student_id_fkey violation, never for a courses FK violation or any
// other error, or every retry-with-null-student_id call site built on top of
// it would silently misfile a real student's row as anonymous.
//
// Mirrors tests/answer-commit.test.ts's fkViolation/coursesFkViolation
// fixtures and its courses-FK-violation test case.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NeonDbError } from '@neondatabase/serverless'
import { isEventsStudentFkViolation, EVENTS_STUDENT_FK_CONSTRAINT } from '../lib/db/fk-violation.ts'

function studentFkViolation(): NeonDbError {
  const err = new NeonDbError('insert or update on table "events" violates foreign key constraint "events_student_id_fkey"')
  err.code = '23503'
  err.constraint = 'events_student_id_fkey'
  return err
}

function coursesFkViolation(): NeonDbError {
  const err = new NeonDbError('insert or update on table "events" violates foreign key constraint "events_course_id_fkey"')
  err.code = '23503'
  err.constraint = 'events_course_id_fkey'
  return err
}

test('EVENTS_STUDENT_FK_CONSTRAINT is the exact constraint name matched', () => {
  assert.equal(EVENTS_STUDENT_FK_CONSTRAINT, 'events_student_id_fkey')
})

test('isEventsStudentFkViolation: true for a genuine events_student_id_fkey violation', () => {
  assert.equal(isEventsStudentFkViolation(studentFkViolation()), true)
})

test('isEventsStudentFkViolation: false for a courses FK violation (23503, different constraint)', () => {
  assert.equal(isEventsStudentFkViolation(coursesFkViolation()), false)
})

test('isEventsStudentFkViolation: false for a 23503 with no constraint name at all', () => {
  const err = new NeonDbError('insert or update on table "events" violates foreign key constraint')
  err.code = '23503'
  assert.equal(isEventsStudentFkViolation(err), false)
})

test('isEventsStudentFkViolation: false for an unrelated Postgres error code', () => {
  const err = new NeonDbError('syntax error or access rule violation')
  err.code = '42601'
  err.constraint = 'events_student_id_fkey'
  assert.equal(isEventsStudentFkViolation(err), false)
})

test('isEventsStudentFkViolation: false for a plain (non-NeonDbError) throw', () => {
  assert.equal(isEventsStudentFkViolation(new Error('network blip')), false)
})
