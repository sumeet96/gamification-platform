// Server-only helper for Server Components and Route Handlers. Never import this
// (or anything under lib/auth/) into a 'use client' file — node:crypto and
// next/headers both break the client bundle.

import { cookies } from 'next/headers'
import { readSession, SESSION_COOKIE } from './session'
import { getSql } from '@/lib/db/client'
import { normalizeArm, type ExperimentalArm } from '@/lib/game/experimental-arm'

export async function getCurrentStudent(): Promise<{ id: string } | null> {
  const jar = await cookies()
  const session = readSession(jar.get(SESSION_COOKIE)?.value)
  return session ? { id: session.id } : null
}

/** The signed-in student's randomised experimental arm, read straight from
 *  course_enrollments.experimental_arm (db/022_add_instructors_and_courses.sql)
 *  -- never a cookie claim, never a request body. The arm lives on the
 *  enrollment row, not on `students` (there is no such column there; the
 *  table maps a student to a course AND their assigned lever together), so
 *  this joins through student id the same way app/dashboard/page.tsx's course
 *  lookup does.
 *
 *  `order by enrolled_at asc` is load-bearing, not cosmetic: `limit 1` with no
 *  ordering returns an arbitrary row, so a student enrolled in two courses
 *  would get a NON-DETERMINISTIC arm between calls -- fine today with one
 *  course per student, silently wrong the moment that stops being true, and
 *  the kind of thing that corrupts a dataset without ever failing.
 *
 *  Assigned once at signup (lib/game/experimental-arm.server.ts) and never
 *  re-drawn; this is the only server-authoritative read path for it, so every
 *  caller that needs a student's arm goes through here instead of trusting
 *  anything the client claims. Returns null on no session, no DB, no
 *  enrollment row, a query error, or an unrecognised value -- callers must
 *  treat null as "not assigned", never silently default to a lever.
 *
 *  The query is wrapped because callers depend on this returning rather than
 *  throwing: app/api/crossword/board/route.ts awaits it inside a handler whose
 *  own contract is that it "fails open to the base window, never blocks
 *  serving the board". An unguarded throw here would break that promise and
 *  take the whole board fetch down on a transient Neon error. */
export async function getCurrentStudentArm(): Promise<ExperimentalArm | null> {
  const current = await getCurrentStudent()
  if (!current) return null

  const sql = getSql()
  if (!sql) return null

  try {
    const rows = (await sql`
      select experimental_arm from course_enrollments
      where student_id = ${current.id}
      order by enrolled_at asc
      limit 1
    `) as Array<{ experimental_arm: string }>

    return normalizeArm(rows[0]?.experimental_arm)
  } catch (err) {
    // Loud, not silent: a lookup failure means this round is logged as
    // unassigned, which is a data-quality event an analyst needs to know about.
    console.error('getCurrentStudentArm: enrollment lookup failed, treating as unassigned', err)
    return null
  }
}
