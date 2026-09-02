// The authorisation step behind runSweep (app/instructor/courses/[id]/sweep-actions.ts): session ->
// instructor -> owns this course. Pulled out of that 'use server' action file, same reason
// lib/instructor/reprocess-claim.ts pulled its claim/release queries out -- sweep-actions.ts
// imports next/headers and lib/db/client, which `node --test` (plain, no bundler) cannot resolve,
// so nothing inside it could ever be executed by a test, only grepped as source text. An
// adversarial review rejected that as "a lint rule with test syntax": reformatting the SQL fails
// it while the code stays correct, and swapping in an auth stub that returns truthy for a student
// session leaves every assertion passing.
//
// This module imports nothing but the Neon type and SessionPayload's shape (lib/auth/session.ts
// is itself framework-agnostic, no next/headers), so it loads fine under the plain test runner and
// can be driven with a fake `sql` and a constructed session -- see tests/sweep-actions.test.ts.
//
// Takes the raw session, not an already-resolved instructor, on purpose: lib/auth/current-instructor
// .ts's getCurrentInstructor() collapses "no session" and "a student session" into the same `null`,
// which is correct for its own callers but throws away exactly the distinction this module needs to
// expose for testing (a student session must be refused for being a student, not merely because
// nothing happened to be logged in). The "starts with i_" check below is getCurrentInstructor's own
// logic, duplicated rather than imported for that reason.
import type { NeonQueryFunction } from '@neondatabase/serverless'
// Relative, not '@/lib/auth/session': that alias only resolves through the Next/webpack build --
// plain `node --test` (this module's whole reason for existing) has no resolver for it.
import type { SessionPayload } from '../auth/session'

type Sql = NeonQueryFunction<false, false>

export type SweepAuthResult =
  | { authorized: true; instructorId: string }
  | { authorized: false; error: 'Unauthorized' | 'Forbidden' }

export async function authorizeSweep(
  sql: Sql,
  session: SessionPayload | null,
  courseId: number
): Promise<SweepAuthResult> {
  if (!session || !session.id.startsWith('i_')) {
    return { authorized: false, error: 'Unauthorized' }
  }

  const rows = (await sql`
    select id from courses where id = ${courseId} and instructor_id = ${session.id}
  `) as Array<{ id: number | string }>
  if (rows.length === 0) return { authorized: false, error: 'Forbidden' }

  return { authorized: true, instructorId: session.id }
}
