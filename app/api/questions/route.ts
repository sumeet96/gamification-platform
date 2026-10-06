import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { QUESTIONS, type Question } from '@/lib/game/questions'
import { serviceUnavailable } from '@/lib/http/service-unavailable'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'
import { loadPendingQuizServeAnchor } from '@/lib/quiz-serve-anchor'
import { hasServeSafeQuizCandidate } from '@/lib/content/quiz-candidate-validation'

// Returns the MCQ pool for the quiz. Reads `content_items` (the normalized content
// layer, db/003_add_content_items.sql) filtered to kind = 'mcq' and reviewed_at is
// not null (approval gating, DECISIONS.md "Serving is gated on approval, 17 Aug
// 2026") -- falls back to the built-in seed bank only when the DB itself isn't
// configured (local dev, no course to be wrong about at all).
//
// NEVER selects or returns `answer` -- the answer key must never reach the browser,
// not in the row and not in a debug field. Scoring happens server-side in
// app/api/answer/route.ts (package Q1); that route is the only place that reads
// content_items.answer.
//
// Course scoping (20 Aug 2026, re-pointed to course_id): this used to accept
// an optional `?subject=` query param and served UNSCOPED whenever it was absent
// -- fine while exactly one subject existed in content_items ("no filter" and
// "filter to that one subject" returned the same rows, per this file's old
// comment), a cross-course data leak the moment a second course exists. The
// course is now ALWAYS resolved server-side from the student's own enrollment
// (lib/auth/current-student.ts's resolveCurrentStudentCourseId) -- a client-
// supplied subject is not trusted even as a hint, so the query param is gone
// entirely, not just deprioritised. Scoping joins content_items.source_id ->
// sources.course_id rather than trusting content_items.subject directly:
// scripts/import-terms.mjs takes --source-id and --subject independently, so
// an item's own subject column can diverge from its source's course.
//
// `retired_at is null` (db/009_add_item_retirement.sql) excludes soft-withdrawn
// items -- chart-caption rows etc. that are not learnable concepts. The row is
// never deleted (events already reference some of them), it just stops being
// servable.
export async function GET() {
  const sql = getSql()
  if (sql) {
    const course = await resolveCurrentStudentCourseId()
    if (!course.ok) {
      if (course.reason === 'error') return serviceUnavailable()
      if (course.reason === 'no-session') {
        return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
      }
      // Fail closed, never open -- serving the unscoped pool here is exactly
      // the cross-course leak this change exists to close. A genuinely
      // unenrolled student has no course-scoped pool to serve.
      console.warn('questions: could not resolve a course for this student, refusing to serve any items')
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    }
    const courseId = course.courseId
    const student = await getCurrentStudent()
    if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

    try {
      // Quiz asks for this pool before it asks /serve for a marker. Preserve
      // one active old-release anchor here so a pointer swap cannot prevent
      // the later recovery-first /serve call from reaching it.
      const pending = await loadPendingQuizServeAnchor(sql, student.id, courseId)
      if (pending.outcome === 'error') return serviceUnavailable()
      if (pending.outcome === 'found') {
        // Include an elapsed anchor too. /serve owns the atomic timeout close;
        // hiding it here when this release is now blocked would strand the
        // required forced-wrong event behind the new-start availability gate.
        return Response.json({ source: 'db', questions: [pending.anchor.question], resumed: true })
      }

      const availability = await getCourseGameAvailability(sql, courseId)
      if (!availability) return serviceUnavailable()
      if (!availability.games.quiz.available) return gameUnavailable()

      const rows = (await sql`
        select ci.id, ci.stem, ci.options, ci.difficulty, ci.topic
        from content_items ci
        join sources s on s.id = ci.source_id
        join courses c on c.id = s.course_id
        where ci.kind = 'mcq' and s.course_id = ${courseId}
          and ci.content_release_id = c.active_content_release_id
          and ci.retired_at is null and ci.reviewed_at is not null
          and btrim(ci.id) <> ''
          and ci.stem is not null and btrim(ci.stem) <> ''
          and case when jsonb_typeof(ci.options) = 'array' then
            jsonb_array_length(ci.options) >= 2
            and ci.answer >= 0
            and ci.answer < jsonb_array_length(ci.options)
            and (
              select count(*) = jsonb_array_length(ci.options)
                and count(*) filter (
                  where jsonb_typeof(option_value.value) = 'string'
                    and btrim(option_value.value #>> '{}') <> ''
                ) = jsonb_array_length(ci.options)
                and count(distinct option_value.value #>> '{}') = jsonb_array_length(ci.options)
              from jsonb_array_elements(case when jsonb_typeof(ci.options) = 'array'
                then ci.options else '[]'::jsonb end) as option_value(value)
            )
          else false end
        order by random()
        limit 200
      `) as Array<{
        id: string
        stem: string
        options: unknown
        difficulty: number | null
        topic: string | null
      }>
      const questions: Question[] = rows.flatMap((r) => hasServeSafeQuizCandidate(r.id, r.stem, r.options) ? [{
          id: r.id,
          // Whatever content_items has: 1-5 (calibrated) or null (uncalibrated).
          // Never invented, never clamped here -- see pickQuestion in
          // lib/game/questions.ts for how the adaptive lever handles a null.
          difficulty: r.difficulty as Question['difficulty'],
          stem: r.stem,
          options: r.options,
          topic: r.topic,
        }] : [])
      if (questions.length > 0) {
        return Response.json({ source: 'db', questions })
      }
      // Zero rows for this student's course: with approval gating this now
      // means "every mcq for this course is unapproved or retired," not "the
      // table is empty." Falling through to the seed bank here would serve
      // generic questions unrelated to the student's course and log events
      // against seed ids that don't exist in content_items -- data corruption,
      // not a UX wart (increment 8, "Approval gating"). Refuse instead, same
      // 409 shape match/board and word/question use for a thin pool.
      console.warn('questions: no approved mcq items for course, refusing to serve the seed bank', { courseId })
      return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
    } catch (err) {
      // A failure here silently changes what content students receive (DB rows
      // vs. the 20-item seed bank), so it must be loud, not a bare `catch {}` --
      // that previously masked db/006 not being applied, transient Neon errors,
      // and a genuinely empty table all the same way (package Q1 rework).
      console.error('questions: content_items query failed', err)
      // Same fail-closed posture as the zero-rows branch above, but a query
      // failure is retryable and is not evidence that content is absent.
      return serviceUnavailable()
    }
  }
  return Response.json({ source: 'seed', questions: QUESTIONS })
}
