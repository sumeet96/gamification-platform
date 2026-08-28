'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { testPupilName, testPupilRoll } from '@/lib/identity/test-pupil'
import { revalidatePath } from 'next/cache'

export async function createCourse(prevState: any, formData: FormData) {
  const instructor = await getCurrentInstructor()
  if (!instructor) {
    return { error: 'Unauthorized' }
  }

  const name = formData.get('name') as string
  let joinCode = formData.get('joinCode') as string

  if (!name || !joinCode) {
    return { error: 'Please fill out all fields.' }
  }

  joinCode = joinCode.toUpperCase().trim()
  
  const sql = getSql()
  if (!sql) {
    return { error: 'Database not configured.' }
  }

  try {
    const [created] = await sql`
      insert into courses (instructor_id, name, join_code)
      values (${instructor.id}, ${name}, ${joinCode})
      returning id
    `

    // Seed this course's reserved test pupil onto its roster. db/038 does this
    // for courses that already existed; this covers every course made after it.
    // The roll number embeds the course id because roll numbers are globally
    // unique -- one shared value could only ever be claimed on one course. See
    // lib/identity/test-pupil.ts. Without it, a fresh course cannot be tested end-to-end without
    // hand-inserting a throwaway roster row -- which is how the pilot database
    // ended up with three unmarked dummy students.
    //
    // Deliberately NOT inside the same statement as the course insert, and
    // deliberately swallowing its own failure: a course that exists without its
    // test row is a minor inconvenience to me, whereas an instructor whose
    // course creation fails because of a testing convenience is a real problem
    // during the pilot. The row can always be added later by re-running db/037.
    try {
      await sql`
        insert into course_roster (course_id, roll_number, full_name, added_by)
        values (${created.id}, ${testPupilRoll(created.id)}, ${testPupilName(created.id)}, null)
        on conflict (course_id, roll_number) do nothing
      `
    } catch {
      // Intentionally ignored -- see above. The course itself is committed.
    }
  } catch (err: any) {
    if (err.code === '23505') {
      return { error: 'That join code is already in use by another course.' }
    }
    return { error: 'Failed to create course.' }
  }

  revalidatePath('/instructor')
  return { success: true }
}
