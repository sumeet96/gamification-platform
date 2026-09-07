// lib/games/course-resolution-response.ts -- app/api/questions/route.ts calls
// classifyCourseResolution on resolveCurrentStudentCourseId's result at both its bulk-pool and
// per-question call sites, so this is executed coverage of the exact decision a second review
// (7 Sep 2026) found was still wrong: the route was calling the collapsed
// getCurrentStudentCourseId(), which folds a resolution failure (DB unreachable) into the same
// null a genuinely unenrolled student produces -- reporting 409 "not enough mcq items" for an
// infrastructure failure, on what is often the FIRST Neon call of the request on a warm instance
// (the index preflights above it short-circuit without a DB round-trip once confirmed once).
//
// This replaces tests/questions-route-error-classification.test.ts, which only regexed a window
// of route.ts's source text after a log literal -- it could not observe which function the route
// called or what its branches actually decided, and it did not catch this bug despite its header
// claiming every catch in the route was covered.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyCourseResolution, type CourseResolution } from '../lib/games/course-resolution-response.ts'

test('classifyCourseResolution: ok result passes the courseId through unchanged', () => {
  const result: CourseResolution = { ok: true, courseId: 'course_123' }
  assert.deepEqual(classifyCourseResolution(result), { status: 'ok', courseId: 'course_123' })
})

test("classifyCourseResolution: reason 'error' is infrastructure, not a content outcome", () => {
  const result: CourseResolution = { ok: false, reason: 'error' }
  assert.deepEqual(classifyCourseResolution(result), { status: 'infra' })
})

test("classifyCourseResolution: reason 'no-enrollment' is a genuine no-course outcome", () => {
  const result: CourseResolution = { ok: false, reason: 'no-enrollment' }
  assert.deepEqual(classifyCourseResolution(result), { status: 'no-course' })
})

test("classifyCourseResolution: reason 'no-session' is a genuine no-course outcome, not infra", () => {
  const result: CourseResolution = { ok: false, reason: 'no-session' }
  assert.deepEqual(classifyCourseResolution(result), { status: 'no-course' })
})
