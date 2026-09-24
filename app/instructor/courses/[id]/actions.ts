'use server'

import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import { revalidatePath } from 'next/cache'
import { randomBytes } from 'crypto'
import { isValidRejectionReason, DEFAULT_REJECTION_REASON, type RejectionReason } from '@/lib/instructor/rejection-reason'

export async function retireItem(itemId: string, reason: string, courseId: number, releaseId: string) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }
  if (!releaseId) return { success: false, error: 'A candidate release is required' }

  // Must use a reason that exists in the DB constraint for retired_reason.
  // e.g. 'superseded', 'under-determined', 'chart-title-term', 'trivia'

  // Scoped by both sources.uploaded_by and sources.course_id (db/027), same
  // join as the pending queue in page.tsx -- without it, any instructor could
  // retire any other instructor's (or another course's) item by id alone.
  try {
    await sql`
      update content_items ci
      set retired_at = now(), retired_reason = ${reason}
      from sources s, content_releases r, courses c
      where ci.source_id = s.id
        and ci.id = ${itemId}
        and ci.content_release_id = ${releaseId}
        and r.id = ci.content_release_id
        and s.uploaded_by = ${instructor.id}
        and s.course_id = ${courseId}
        and r.course_id = ${courseId}
        and c.id = r.course_id
        and r.status in ('candidate', 'generating', 'review', 'ready')
        and c.instructor_id = ${instructor.id}
        and c.active_content_release_id is distinct from r.id
    `
    // We don't revalidatePath here because it would reset the whole list state,
    // we handle the UI state in the client component.
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to retire item' }
  }
}

export async function submitReviews(
  approvedIds: string[],
  rejectedIds: string[],
  courseId: number,
  releaseId: string,
  rejectionReason?: string
) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }
  if (!releaseId) return { success: false, error: 'A candidate release is required' }

  // Bulk rejection used to hardcode retired_reason = 'superseded' for every
  // item, regardless of why it was actually rejected -- db/009 added that
  // column specifically so the paper's methods section could report the
  // distribution of rejection causes (`group by retired_reason`), and a
  // blanket value destroys that. Every row rejected before this fix landed
  // is permanently mislabelled -- retired_reason is not rewritten
  // retroactively here, only going forward.
  //
  // Absent reason (existing callers) falls back to DEFAULT_REJECTION_REASON,
  // not the old hardcoded 'superseded' -- see that constant's comment. A
  // supplied reason is validated against the allowlist (lib/instructor/
  // rejection-reason.ts, a deliberate SUBSET of what content_items'
  // CHECK constraint permits) and refused, not silently coerced, if it
  // isn't in it -- an unvalidated string must never reach the UPDATE.
  let reason: RejectionReason = DEFAULT_REJECTION_REASON
  if (rejectedIds.length > 0 && rejectionReason !== undefined) {
    if (!isValidRejectionReason(rejectionReason)) {
      return { success: false, error: 'Invalid rejection reason' }
    }
    reason = rejectionReason
  }

  // Both branches below are scoped by sources.uploaded_by AND sources.course_id
  // (db/027) -- the same join the pending queue in page.tsx uses to build the
  // ids these ever get called with. Without this, `id = any(...)` alone would
  // let any instructor approve/reject any item by id, regardless of who
  // uploaded its source or which course it belongs to.
  try {
    // Process approvals
    if (approvedIds.length > 0) {
      await sql`
        update content_items ci
        set reviewed_at = now()
        from sources s, content_releases r, courses c
        where ci.source_id = s.id
          and ci.id = any(${approvedIds})
          and ci.content_release_id = ${releaseId}
          and r.id = ci.content_release_id
          and s.uploaded_by = ${instructor.id}
          and s.course_id = ${courseId}
          and r.course_id = ${courseId}
          and c.id = r.course_id
          and r.status in ('candidate', 'generating', 'review', 'ready')
          and c.instructor_id = ${instructor.id}
          and c.active_content_release_id is distinct from r.id
      `
    }

    // Process rejections
    if (rejectedIds.length > 0) {
      await sql`
        update content_items ci
        set reviewed_at = now(), retired_at = now(), retired_reason = ${reason}
        from sources s, content_releases r, courses c
        where ci.source_id = s.id
          and ci.id = any(${rejectedIds})
          and ci.content_release_id = ${releaseId}
          and r.id = ci.content_release_id
          and s.uploaded_by = ${instructor.id}
          and s.course_id = ${courseId}
          and r.course_id = ${courseId}
          and c.id = r.course_id
          and r.status in ('candidate', 'generating', 'review', 'ready')
          and c.instructor_id = ${instructor.id}
          and c.active_content_release_id is distinct from r.id
      `
    }

    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to submit reviews' }
  }
}

// Sends an already-approved item back to the pending queue -- clears
// reviewed_at so it re-enters the `reviewed_at is null` queue in page.tsx.
// Safe even for items students have already answered: this changes what is
// servable going forward, not what already happened. `events` rows keep
// pointing at this item id and are unaffected either way -- unlike an edit,
// which changes what a question MEANS (and so goes through the retire-and-
// replace path in updateContentItem below), un-approving doesn't touch
// wording at all, so there's nothing to protect past events from.
//
// `retired_at is null` in the WHERE keeps this from resurrecting a retired
// item -- a retired item must stay retired regardless of its reviewed_at.
// Scoped by sources.uploaded_by AND sources.course_id (db/027), same join as
// every other write in this file.
export async function unapproveItems(itemIds: string[], courseId: number, releaseId: string) {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }
  if (!releaseId) return { success: false, error: 'A candidate release is required' }

  if (itemIds.length === 0) return { success: true }

  try {
    await sql`
      update content_items ci
      set reviewed_at = null
      from sources s, content_releases r, courses c
      where ci.source_id = s.id
        and ci.id = any(${itemIds})
        and ci.content_release_id = ${releaseId}
        and r.id = ci.content_release_id
        and ci.retired_at is null
        and s.uploaded_by = ${instructor.id}
        and s.course_id = ${courseId}
        and r.course_id = ${courseId}
        and c.id = r.course_id
        and r.status in ('candidate', 'generating', 'review', 'ready')
        and c.instructor_id = ${instructor.id}
        and c.active_content_release_id is distinct from r.id
    `

    revalidatePath(`/instructor/courses/${courseId}`)
    return { success: true }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to send items back to pending' }
  }
}

export type ContentItemEditFields = {
  stem?: string
  options?: string[]
  answer?: number
  term?: string
  clue?: string
}

export type ContentItemEditResult =
  | {
      success: true
      item: { id: string; kind: 'mcq' | 'term_definition'; stem?: string; options?: string[]; answer?: number; term?: string; clue?: string }
    }
  | { success: false; error: string }

// Fixes wording in a generated item. `fields` is whatever the instructor typed --
// never trusted for shape or bounds. Which fields are required and how `answer`
// is bounds-checked is decided from `existing.kind`, read fresh from the DB, not
// from anything the client claims the item's kind is.
//
// The one rule that matters here: events.content_item_id records which exact
// question a student answered. If this item already has rows in `events`,
// mutating its stem/options/answer in place would retroactively change what
// every one of those events means. So an events-bearing item is never updated
// in place -- it is retired (same convention as retireItem above, but with its
// own 'corrected' reason -- see below) and a corrected replacement row is
// inserted, carrying over every calibration/provenance column so the edit
// doesn't degrade analysis.
//
// Both the "is it events-bearing" check and the two-step retire-then-insert
// used to be separate round-trips (a plain SELECT, then a plain UPDATE, then a
// plain INSERT) -- and `sql` (lib/db/client.ts) is `neon(url)`, where each
// tagged template is its own transaction, so none of that was atomic. A
// transient failure between retire and insert could leave the item retired
// with no live replacement. Both paths below are now single statements, same
// idiom as the signup claim CTE in app/api/auth/signup/route.ts: the in-place
// UPDATE's own WHERE excludes events-bearing rows (the guard IS the write, so
// there is no gap between checking and writing), and the retire-and-replace
// path is one WITH ... INSERT ... SELECT ... FROM statement, so a failed
// insert rolls back the retire with it.
export async function updateContentItem(
  itemId: string,
  courseId: number,
  releaseId: string,
  fields: ContentItemEditFields
): Promise<ContentItemEditResult> {
  const instructor = await getCurrentInstructor()
  if (!instructor) return { success: false, error: 'Unauthorized' }

  const sql = getSql()
  if (!sql) return { success: false, error: 'DB not configured' }
  if (!releaseId) return { success: false, error: 'A candidate release is required' }

  // Ownership check, same pattern as upload-actions.ts:19-20 -- never trust a
  // client-supplied item id alone.
  const [course] = await sql`select id from courses where id = ${courseId} and instructor_id = ${instructor.id}`
  if (!course) return { success: false, error: 'Forbidden: You do not own this course.' }

  // Ownership check on the item itself, not just the course -- courseId and
  // itemId are independently client-supplied, so an instructor who owns
  // *a* course could otherwise pair it with someone else's itemId and rewrite
  // a question they don't own. Item ownership is derivable via
  // content_items.source_id -> sources.uploaded_by, same shape as the
  // ?source= filter's ownership check in page.tsx -- and now also checks
  // sources.course_id (db/027), so owning a course and owning an item's
  // source is not enough on its own; both must agree with THIS courseId.
  // Folded into this lookup so a non-owned item reads as "not found" -- same
  // generic message either way, since item ids are opaque and shouldn't
  // confirm existence to a non-owner. The rest of the row's columns are
  // re-read fresh inside the retire-and-replace CTE below rather than carried
  // from here, so there's no separate stale copy to keep in sync.
  const [existing] = await sql`
    select ci.id, ci.kind
    from content_items ci
    join sources s on s.id = ci.source_id
    join content_releases r on r.id = ci.content_release_id
    join courses c on c.id = r.course_id
    where ci.id = ${itemId}
      and ci.content_release_id = ${releaseId}
      and s.uploaded_by = ${instructor.id}
      and s.course_id = ${courseId}
      and r.course_id = ${courseId}
      and r.status in ('candidate', 'generating', 'review', 'ready')
      and c.instructor_id = ${instructor.id}
      and c.active_content_release_id is distinct from r.id
  `
  if (!existing) {
    // scripts/generate-questions.mjs and generate-terms.mjs insert `sources`
    // with no `uploaded_by` (nullable) -- the CLI content pipeline never sets
    // it. The ownership join above can then never match, so every such item
    // reads as "not found" even though it exists and the queue still shows an
    // Edit control on it. Diagnose AFTER the decision (this read has no
    // authority -- the ownership-filtered lookup above already decided) so
    // that specific, honest case gets its own message instead of the generic
    // one. This still does not tell a non-owner an item exists: an item that
    // belongs to another instructor's owned source is indistinguishable from
    // a genuinely absent id here, on purpose.
    const [diag] = await sql`
      select s.uploaded_by
      from content_items ci
      join sources s on s.id = ci.source_id
      where ci.id = ${itemId}
    `
    if (diag && diag.uploaded_by === null) {
      return {
        success: false,
        error: 'This item has no owning instructor on record (it came from the CLI content pipeline) and cannot be edited here.',
      }
    }
    return { success: false, error: 'Item not found' }
  }

  try {
    let stem: string | undefined
    let options: string[] | undefined
    let answer: number | undefined
    let term: string | undefined
    let clue: string | undefined

    if (existing.kind === 'mcq') {
      if (
        typeof fields.stem !== 'string' ||
        !Array.isArray(fields.options) ||
        !fields.options.every((o) => typeof o === 'string') ||
        typeof fields.answer !== 'number'
      ) {
        return { success: false, error: 'Missing required MCQ fields' }
      }
      stem = fields.stem.trim()
      if (!stem) return { success: false, error: 'Stem cannot be empty' }
      options = fields.options.map((o) => o.trim())
      if (options.length < 2 || options.length > 6) {
        return { success: false, error: 'Must have between 2 and 6 options' }
      }
      if (options.some((o) => !o)) return { success: false, error: 'Options cannot be empty' }
      if (!Number.isInteger(fields.answer) || fields.answer < 0 || fields.answer >= options.length) {
        return { success: false, error: 'Answer must be a valid option index' }
      }
      answer = fields.answer
    } else {
      if (typeof fields.term !== 'string' || typeof fields.clue !== 'string') {
        return { success: false, error: 'Missing required term fields' }
      }
      term = fields.term.trim()
      clue = fields.clue.trim()
      if (!term) return { success: false, error: 'Term cannot be empty' }
      if (!clue) return { success: false, error: 'Clue cannot be empty' }
    }

    // In-place path: the guard is part of the write itself. Zero rows back
    // means events appeared for this item (by the time this statement ran,
    // not by the time some earlier read ran) -- fall through to retire-and-
    // replace. An item with events can therefore never be rewritten in
    // place, no matter how the timing lands.
    if (existing.kind === 'mcq') {
      const updated = await sql`
        update content_items ci
        set stem = ${stem}, options = ${JSON.stringify(options)}::jsonb, answer = ${answer}
        from sources s, content_releases r, courses c
        where ci.source_id = s.id
          and ci.id = ${itemId}
          and ci.content_release_id = ${releaseId}
          and r.id = ci.content_release_id
          and s.uploaded_by = ${instructor.id}
          and s.course_id = ${courseId}
          and r.course_id = ${courseId}
          and c.id = r.course_id
          and r.status in ('candidate', 'generating', 'review', 'ready')
          and c.instructor_id = ${instructor.id}
          and c.active_content_release_id is distinct from r.id
          and not exists (select 1 from events where content_item_id = ${itemId})
        returning ci.id
      `
      if (updated.length === 1) {
        revalidatePath(`/instructor/courses/${courseId}`)
        return { success: true, item: { id: itemId, kind: existing.kind, stem, options, answer } }
      }
    } else {
      const updated = await sql`
        update content_items ci
        set term = ${term}, clue = ${clue}
        from sources s, content_releases r, courses c
        where ci.source_id = s.id
          and ci.id = ${itemId}
          and ci.content_release_id = ${releaseId}
          and r.id = ci.content_release_id
          and s.uploaded_by = ${instructor.id}
          and s.course_id = ${courseId}
          and r.course_id = ${courseId}
          and c.id = r.course_id
          and r.status in ('candidate', 'generating', 'review', 'ready')
          and c.instructor_id = ${instructor.id}
          and c.active_content_release_id is distinct from r.id
          and not exists (select 1 from events where content_item_id = ${itemId})
        returning ci.id
      `
      if (updated.length === 1) {
        revalidatePath(`/instructor/courses/${courseId}`)
        return { success: true, item: { id: itemId, kind: existing.kind, term, clue } }
      }
    }

    // Retire-and-replace: one statement. The retire and the replacement
    // insert either both commit or both roll back -- there is no window where
    // the old row is retired and no live row exists in its place. 'corrected'
    // is its own retired_reason, distinct from submitReviews' rejection
    // reasons (DEFAULT_REJECTION_REASON 'under-determined', or whatever the
    // instructor picked from the allowlist), so analysis can tell "instructor
    // rejected this" from "instructor corrected and replaced this" (db/026). Every calibration/
    // provenance column that isn't identity (id), lifecycle (retired_at,
    // retired_reason, reviewed_at, created_at), or one of the fields this
    // edit is changing, is carried forward -- simulated_p/simulated_n/
    // simulator_model/simulator_method/source_excerpt/difficulty (simulated
    // calibration): a wording correction must not silently uncalibrate an
    // already-calibrated item, and scripts/calibrate-difficulty.mjs skips any
    // item with no source_excerpt, so losing that column here would make the
    // replacement permanently uncalibratable, not just temporarily.
    //
    // `empirical_p` and `p_responses` are deliberately NOT carried forward,
    // and this is the one exception to "carry everything". schema.sql:214
    // calls empirical_p "observed facility, backed by p_responses ... the
    // ONLY difficulty that exists in this system". Every event stays attached
    // to the OLD item id, so a replacement that copied them would assert
    // p_responses = N while owning zero responses -- and that facility was
    // measured against the wording we just changed, which is the whole reason
    // the item was corrected. They reset to their column defaults (null, 0)
    // and the replacement earns its own facility from its own responses.
    const newId = 'itm_' + randomBytes(8).toString('hex')

    const inserted =
      existing.kind === 'mcq'
        ? await sql`
            with retired as (
              update content_items ci
              set retired_at = now(), retired_reason = 'corrected'
              from sources s, content_releases r, courses c
              where ci.source_id = s.id
                and ci.id = ${itemId}
                and ci.content_release_id = ${releaseId}
                and r.id = ci.content_release_id
                and s.uploaded_by = ${instructor.id}
                and s.course_id = ${courseId}
                and r.course_id = ${courseId}
                and c.id = r.course_id
                and r.status in ('candidate', 'generating', 'review', 'ready')
                and c.instructor_id = ${instructor.id}
                and c.active_content_release_id is distinct from r.id
              returning ci.source_id, ci.content_release_id, ci.subject, ci.topic, ci.page, ci.cognitive_level, ci.recipe,
                        ci.generator_model, ci.source_excerpt, ci.difficulty, ci.simulated_p, ci.simulated_n,
                        ci.simulator_model, ci.simulator_method
            )
            insert into content_items
              (id, source_id, content_release_id, subject, topic, page, kind, cognitive_level, recipe,
               generator_model, source_excerpt, difficulty, simulated_p, simulated_n, simulator_model, simulator_method,
               stem, options, answer)
            select ${newId}, source_id, content_release_id, subject, topic, page, 'mcq', cognitive_level, recipe,
                   generator_model, source_excerpt, difficulty, simulated_p, simulated_n, simulator_model, simulator_method,
                   ${stem}, ${JSON.stringify(options)}::jsonb, ${answer}
            from retired
            returning id
          `
        : await sql`
            with retired as (
              update content_items ci
              set retired_at = now(), retired_reason = 'corrected'
              from sources s, content_releases r, courses c
              where ci.source_id = s.id
                and ci.id = ${itemId}
                and ci.content_release_id = ${releaseId}
                and r.id = ci.content_release_id
                and s.uploaded_by = ${instructor.id}
                and s.course_id = ${courseId}
                and r.course_id = ${courseId}
                and c.id = r.course_id
                and r.status in ('candidate', 'generating', 'review', 'ready')
                and c.instructor_id = ${instructor.id}
                and c.active_content_release_id is distinct from r.id
              returning ci.source_id, ci.content_release_id, ci.subject, ci.topic, ci.page, ci.cognitive_level, ci.recipe,
                        ci.generator_model, ci.source_excerpt, ci.difficulty, ci.simulated_p, ci.simulated_n,
                        ci.simulator_model, ci.simulator_method, ci.example_sentence, ci.variants, ci.distractors
            )
            insert into content_items
              (id, source_id, content_release_id, subject, topic, page, kind, cognitive_level, recipe,
               generator_model, source_excerpt, difficulty, simulated_p, simulated_n, simulator_model, simulator_method,
               term, clue, example_sentence, variants, distractors)
            select ${newId}, source_id, content_release_id, subject, topic, page, 'term_definition', cognitive_level, recipe,
                   generator_model, source_excerpt, difficulty, simulated_p, simulated_n, simulator_model, simulator_method,
                   ${term}, ${clue}, example_sentence, variants, distractors
            from retired
            returning id
          `

    if (inserted.length !== 1) {
      // The retired CTE matched zero rows (itemId no longer exists), so the
      // INSERT's SELECT ... FROM retired had nothing to select and inserted
      // nothing either -- nothing was retired and nothing was replaced.
      return { success: false, error: 'Failed to update item' }
    }

    revalidatePath(`/instructor/courses/${courseId}`)
    return {
      success: true,
      item: { id: newId, kind: existing.kind, stem, options, answer, term, clue },
    }
  } catch (err) {
    console.error(err)
    return { success: false, error: 'Failed to update item' }
  }
}

