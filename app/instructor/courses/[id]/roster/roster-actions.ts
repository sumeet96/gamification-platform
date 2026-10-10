'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { parseRosterPaste, type RosterRejection } from '@/lib/identity/roll-number'
import { revalidatePath } from 'next/cache'

export interface AddRosterState {
  success: boolean
  error?: string
  /** Rows the insert actually returned. */
  added?: number
  /** Entries submitted that already existed (conflict target hit, no row returned). */
  alreadyPresent?: number
  /** Normalised rolls that repeated within the paste itself, deduped before insert. */
  duplicatesInPaste?: string[]
  /** Every unreadable line, verbatim, so none is silently dropped. */
  invalid?: RosterRejection[]
}

export interface RemoveRosterState {
  success: boolean
  error?: string
}

export interface AssignSectionState {
  success: boolean
  assigned?: number
  skipped?: number
  skippedRolls?: string[]
  error?: string
}

/** Fill a missing section on unclaimed rows and legacy-arm dummy claims.
 * A live timer-arm enrollment cannot move strata after its one-shot draw. */
export async function assignMissingRosterSections(
  prevState: AssignSectionState | null,
  formData: FormData
): Promise<AssignSectionState> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }
  const courseId = Number(formData.get('courseId'))
  if (!Number.isSafeInteger(courseId) || courseId <= 0) return { success: false, error: 'Invalid course' }
  const section = String(formData.get('section') ?? '').trim()
  if (!section || section.length > 64) return { success: false, error: 'Enter a section name (up to 64 characters).' }
  const pasted = String(formData.get('paste') ?? '')
  const { entries, invalid, duplicatesInPaste } = parseRosterPaste(pasted)
  if (entries.length === 0 || entries.length > 250 || invalid.length > 0 || duplicatesInPaste.length > 0
    || entries.some((entry) => entry.name !== null)) {
    return { success: false, error: 'Paste 1–250 distinct roll numbers, one per line, with no names or headers.' }
  }
  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }
  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden' }
  const rolls = entries.map((entry) => entry.roll)
  try {
    const updated = await sql`
      update course_roster cr set section = ${section}
      where cr.course_id = ${courseId} and cr.roll_number = any(${rolls}::text[])
        and (cr.section is null or trim(cr.section) = '')
        and (cr.claimed_by is null or exists (
          select 1 from course_enrollments en
          where en.course_id = cr.course_id and en.student_id = cr.claimed_by
            and en.experimental_arm not in ('time-tight', 'time-off')
        ))
      returning cr.roll_number
    `
    revalidatePath(`/instructor/courses/${courseId}/roster`)
    const assigned = new Set(updated.map((row) => String(row.roll_number)))
    const skippedRolls = rolls.filter((roll) => !assigned.has(roll))
    return { success: true, assigned: updated.length, skipped: skippedRolls.length, skippedRolls }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to assign sections.' }
  }
}

/**
 * Paste a roster into `course_roster`. `on conflict ... do nothing` is load-bearing: a
 * re-paste after adding a few names must never overwrite `claimed_by`/`full_name` on a
 * row a student has already claimed. See lib/identity/roll-number.ts for the parser.
 */
export async function addRosterEntries(
  prevState: AddRosterState | null,
  formData: FormData
): Promise<AddRosterState> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const courseId = parseInt(String(formData.get('courseId') ?? ''), 10)
  // Safe-integer, not just isNaN -- an out-of-range value would reach Postgres
  // as a bigint overflow rather than being refused here.
  if (!Number.isSafeInteger(courseId)) return { success: false, error: 'Invalid course' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  // Ownership check, copied from upload-actions.ts:18-20 (returns an error object here
  // instead of throwing -- that file's throwing style is rejected for this phase).
  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden: You do not own this course.' }

  const text = String(formData.get('paste') ?? '')
  if (text.trim() === '') return { success: false, error: 'Paste is empty.' }
  const section = String(formData.get('section') ?? '').trim()
  if (!section || section.length > 64) return { success: false, error: 'Enter a section name (up to 64 characters).' }

  const { entries, invalid, duplicatesInPaste } = parseRosterPaste(text)
  if (entries.some((entry) => !entry.name?.trim())) {
    return { success: false, error: 'Every student needs a roster name before leaderboard use. Add a name on each line.' }
  }

  // Nothing parsed to a plausible roll number -- report the receipt without hitting the DB.
  if (entries.length === 0) {
    return { success: true, added: 0, alreadyPresent: 0, duplicatesInPaste, invalid }
  }

  const rolls = entries.map((e) => e.roll)
  const names = entries.map((e) => e.name)

  try {
    const inserted = await sql`
      insert into course_roster (course_id, roll_number, full_name, section, added_by)
      select ${courseId}, r.roll, r.name, ${section}, ${instructor.id}
      from unnest(${rolls}::text[], ${names}::text[]) as r(roll, name)
      on conflict (course_id, roll_number) do nothing
      returning roll_number
    `
    revalidatePath(`/instructor/courses/${courseId}/roster`)
    return {
      success: true,
      added: inserted.length,
      alreadyPresent: entries.length - inserted.length,
      duplicatesInPaste,
      invalid,
    }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to add roster entries.' }
  }
}

/**
 * Remove one unclaimed roster row. The `claimed_by is null` guard lives in the DELETE
 * itself, not a prior read, so there is no window where a claim lands between the check
 * and the write. Zero rows returned means the row is claimed (or already gone) -- either
 * way we refuse, since a claimed row must never be removed out from under a student.
 */
export async function removeRosterEntry(
  prevState: RemoveRosterState | null,
  formData: FormData
): Promise<RemoveRosterState> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const courseId = parseInt(String(formData.get('courseId') ?? ''), 10)
  const rollNumber = String(formData.get('rollNumber') ?? '')
  if (!Number.isSafeInteger(courseId) || rollNumber === '') {
    return { success: false, error: 'Invalid request.' }
  }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden: You do not own this course.' }

  try {
    const deleted = await sql`
      delete from course_roster
      where course_id = ${courseId} and roll_number = ${rollNumber} and claimed_by is null
      returning roll_number
    `
    if (deleted.length === 0) {
      // The DELETE is still the only decision that matters -- this read exists
      // solely to word the refusal correctly. A stale tab submitting a roll that
      // was already removed must not be told a student claimed it, or the
      // instructor goes looking for a student who does not exist.
      const [row] = await sql`
        select 1 from course_roster where course_id = ${courseId} and roll_number = ${rollNumber}
      `
      return {
        success: false,
        error: row
          ? 'This entry has already been claimed by a student and so cannot be removed.'
          : 'That roll number is no longer on the roster.',
      }
    }
    revalidatePath(`/instructor/courses/${courseId}/roster`)
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to remove roster entry.' }
  }
}

export interface SectionTimerState {
  success: boolean
  error?: string
}

export async function updateSectionTimerSetting(
  prevState: SectionTimerState | null,
  formData: FormData
): Promise<SectionTimerState> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const courseId = parseInt(String(formData.get('courseId') ?? ''), 10)
  const section = String(formData.get('section') ?? '').trim()
  const timerArm = String(formData.get('timerArm') ?? '').trim()

  if (!Number.isSafeInteger(courseId) || !section || (timerArm !== 'time-tight' && timerArm !== 'time-off')) {
    return { success: false, error: 'Invalid section timer setting request.' }
  }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }

  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden: You do not own this course.' }

  try {
    await sql`
      insert into course_section_settings (course_id, section, timer_arm, updated_at)
      values (${courseId}, ${section}, ${timerArm}, now())
      on conflict (course_id, section) do update
      set timer_arm = excluded.timer_arm,
          updated_at = now()
    `

    // Propagate the arm change to all enrolled students in this section
    await sql`
      update course_enrollments ce
      set experimental_arm = ${timerArm}
      from course_roster cr
      where cr.course_id = ce.course_id
        and cr.claimed_by = ce.student_id
        and ce.course_id = ${courseId}
        and cr.section = ${section}
    `

    revalidatePath(`/instructor/courses/${courseId}`)
    revalidatePath(`/instructor/courses/${courseId}/roster`)
    return { success: true }
  } catch (err) {
    console.error('Failed to update section timer setting', err)
    return { success: false, error: 'Failed to update section timer setting.' }
  }
}

