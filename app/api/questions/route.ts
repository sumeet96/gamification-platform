import { getSql } from '@/lib/db/client'
import { QUESTIONS, type Question } from '@/lib/game/questions'

// Returns the MCQ pool for the quiz. Reads `content_items` (the normalized content
// layer, db/003_add_content_items.sql) filtered to kind = 'mcq' and reviewed_at is
// not null (approval gating, DECISIONS.md "Serving is gated on approval, 17 Aug
// 2026") -- falls back to the built-in seed bank only when there is no course to
// be wrong about: no subject was requested, or the DB itself isn't configured
// (local dev). See the seed-bank guard below for why a subject-scoped request
// never gets this fallback.
//
// NEVER selects or returns `answer` -- the answer key must never reach the browser,
// not in the row and not in a debug field. Scoring happens server-side in
// app/api/answer/route.ts (package Q1); that route is the only place that reads
// content_items.answer.
//
// Scoped by subject via ?subject=. Unscoped when the param is absent -- there is
// currently exactly one subject in content_items, so "no filter" and "filter to
// that one subject" return the same rows; this avoids hardcoding today's one
// subject name into the route.
//
// `retired_at is null` (db/009_add_item_retirement.sql) excludes soft-withdrawn
// items -- chart-caption rows etc. that are not learnable concepts. The row is
// never deleted (events already reference some of them), it just stops being
// servable.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const subject = searchParams.get('subject')

  const sql = getSql()
  if (sql) {
    try {
      const rows = (subject
        ? await sql`
            select id, stem, options, difficulty, topic
            from content_items
            where kind = 'mcq' and subject = ${subject} and retired_at is null and reviewed_at is not null
            order by random()
            limit 200
          `
        : await sql`
            select id, stem, options, difficulty, topic
            from content_items
            where kind = 'mcq' and retired_at is null and reviewed_at is not null
            order by random()
            limit 200
          `) as Array<{
        id: string
        stem: string
        options: string[]
        difficulty: number | null
        topic: string | null
      }>
      if (rows.length > 0) {
        const questions: Question[] = rows.map((r) => ({
          id: r.id,
          // Whatever content_items has: 1-5 (calibrated) or null (uncalibrated).
          // Never invented, never clamped here -- see pickQuestion in
          // lib/game/questions.ts for how the adaptive lever handles a null.
          difficulty: r.difficulty as Question['difficulty'],
          stem: r.stem,
          options: r.options,
          topic: r.topic,
        }))
        return Response.json({ source: 'db', questions })
      }
      // Zero rows for a subject-scoped request: with approval gating this now
      // means "every mcq for this course is unapproved or retired," not "the
      // table is empty." Falling through to the seed bank here would serve
      // generic questions unrelated to the student's course and log events
      // against seed ids that don't exist in content_items -- data corruption,
      // not a UX wart (increment 8, "Approval gating"). Refuse instead, same
      // 409 shape match/board and word/question use for a thin pool. Unscoped
      // (no subject) still falls through below -- that path has no course to
      // be wrong about.
      if (subject) {
        console.warn('questions: no approved mcq items for subject, refusing to serve the seed bank', { subject })
        return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
      }
    } catch (err) {
      // A failure here silently changes what content students receive (DB rows
      // vs. the 20-item seed bank), so it must be loud, not a bare `catch {}` --
      // that previously masked db/006 not being applied, transient Neon errors,
      // and a genuinely empty table all the same way (package Q1 rework).
      console.error('questions: content_items query failed', err)
      // Same reasoning as the zero-rows branch above: a subject-scoped request
      // must never fall back to the seed bank, query failure or not.
      if (subject) {
        return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
      }
    }
  }
  return Response.json({ source: 'seed', questions: QUESTIONS })
}
