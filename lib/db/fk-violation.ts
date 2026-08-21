import { NeonDbError } from '@neondatabase/serverless'

// events carries TWO foreign keys as of db/031 (course_id -> courses(id),
// alongside the pre-existing student_id -> students(id)), so Postgres error
// code 23503 (foreign_key_violation) is no longer unambiguously a
// student_id violation -- a courses FK violation trips the same code. Every
// insert path that retries a failed events write with student_id = null
// (to preserve the row anonymously rather than lose it -- see
// lib/game/answer-commit.ts's insertAnswerAtomic for the original rationale)
// MUST disambiguate by the violated constraint's own name first, or it will
// silently misfile a real student's row as anonymous on a courses FK
// violation instead of surfacing a genuine error.
//
// events_student_id_fkey is Postgres's default name for the inline,
// unnamed, single-column FK on events.student_id (db/schema.sql: `student_id
// text references students(id)`) -- the standard `<table>_<column>_fkey`
// naming convention for an auto-named constraint, not something asserted
// without a name of its own.
export const EVENTS_STUDENT_FK_CONSTRAINT = 'events_student_id_fkey'

/** True only for a genuine events.student_id -> students(id) FK violation.
 *  False for a courses FK violation (events_course_id_fkey), any other
 *  23503, any other Postgres error, or a non-NeonDbError throw -- callers
 *  must treat all of those as a genuine error, never as license to retry
 *  with a null student_id. */
export function isEventsStudentFkViolation(err: unknown): err is NeonDbError {
  return err instanceof NeonDbError && err.code === '23503' && err.constraint === EVENTS_STUDENT_FK_CONSTRAINT
}
