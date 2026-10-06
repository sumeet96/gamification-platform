import { getSql } from '@/lib/db/client'
import { resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { QUESTIONS } from '@/lib/game/questions'
import { gameUnavailable, getCourseGameAvailability } from '@/lib/content/game-availability'
import { serviceUnavailable } from '@/lib/http/service-unavailable'

// GET /api/questions/count -- how many MCQs this student's course can actually serve.
//
// Exists because app/game-setup/page.tsx advertised the NOMINAL round size
// (`roundLength(mode)` -- 20 normal / 10 rapid, lib/game/engine.ts) while the round
// itself runs `Math.min(roundLength(mode), pool.length)` (app/quiz/page.tsx, and see
// its comment there). With 14 approved MCQs the setup screen promised 20 questions
// and the round delivered 14. The round length was never the bug -- it is correctly
// enforced client-side; only the promise was wrong.
//
// RETURNS A NUMBER AND NOTHING ELSE. No stems, no options, no ids, and above all no
// `answer` -- the answer key must never reach the browser (AGENTS.md). This route
// exists precisely so the setup screen can size a round WITHOUT serving content:
// app/game-setup/page.tsx is a Client Component and cannot query the database
// directly.
//
// THE FILTERS BELOW MUST STAY IDENTICAL TO app/api/questions/route.ts's. If they
// drift, the setup screen starts promising a number the serving route will not
// deliver, which is the exact bug this route was added to fix. The shared predicate is:
//
//     ci.kind = 'mcq'
//     and s.course_id = <course resolved server-side>
//     and ci.retired_at is null        -- db/009, soft-withdrawn items
//     and ci.reviewed_at is not null   -- approval gating, DECISIONS.md 17 Aug 2026
//     and the JSON options / server-only answer range satisfy the quiz serve
//         payload contract
//
// Course scoping joins content_items.source_id -> sources.course_id rather than
// trusting content_items.subject, for the same reason the serving route does: an
// item's own subject column can diverge from its source's course, and
// `sources.subject` is never a course key (AGENTS.md).
export async function GET() {
  const sql = getSql()
  if (!sql) {
    // Mirrors the serving route's seed-bank fallback so the setup screen and the
    // round agree in local dev with no database configured.
    return Response.json({ ok: true, count: QUESTIONS.length, source: 'seed' })
  }

  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    // Fail closed, exactly as the serving route does. A student whose course cannot
    // be resolved will be refused questions, so the honest count is zero -- not the
    // unscoped pool size, which would promise another course's content.
    if (course.reason === 'error') return serviceUnavailable()
    console.warn('questions/count: could not resolve a course for this student, refusing a new quiz start')
    return gameUnavailable()
  }
  const courseId = course.courseId

  try {
    const availability = await getCourseGameAvailability(sql, courseId)
    if (!availability) return serviceUnavailable()
    if (!availability.games.quiz.available) return gameUnavailable()

    const rows = (await sql`
      select count(*)::int as n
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
    `) as Array<{ n: number }>
    return Response.json({ ok: true, count: rows[0]?.n ?? 0, source: 'db' })
  } catch (err) {
    // Loud, never a bare catch: a silent failure here makes the setup screen fall
    // back to the nominal number, which is the wrong-promise bug returning quietly.
    console.error('questions/count: count query failed', err)
    return serviceUnavailable()
  }
}
