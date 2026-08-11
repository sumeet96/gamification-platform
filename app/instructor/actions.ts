'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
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
    await sql`
      insert into courses (instructor_id, name, join_code)
      values (${instructor.id}, ${name}, ${joinCode})
    `
  } catch (err: any) {
    if (err.code === '23505') {
      return { error: 'That join code is already in use by another course.' }
    }
    return { error: 'Failed to create course.' }
  }

  revalidatePath('/instructor')
  return { success: true }
}
