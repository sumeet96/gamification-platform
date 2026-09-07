import { getSql } from '@/lib/db/client'
import { getCurrentStudent, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { QUESTIONS, type Question } from '@/lib/game/questions'
import { selectItems } from '@/lib/games/item-select'
import { quizGameId } from '@/lib/game/engine'
import { issueBoardToken, readBoardToken } from '@/lib/auth/board-token'
import {
  resolveQuizTokenAnchor,
  insertQuizServeMarker,
  computeServeBucket,
  ITEM_TOKEN_TTL_SECONDS,
} from '@/lib/games/quiz-token-anchor'
import { withConnectionRetry } from '@/lib/games/db-error-classification'
import { classifyCourseResolution } from '@/lib/games/course-resolution-response'

// Infrastructure failure (DB unreachable, a required index not live yet) is not a content
// outcome and must never be reported with the 409 "not enough mcq items" / "round exhausted"
// wording those are reserved for -- see lib/games/db-error-classification.ts's header for the
// live incident (7 Sep 2026) this fixes. `retryable: true` tells the client this is worth a
// retry affordance rather than the end-of-pool message.
function serviceUnavailable() {
  return Response.json({ ok: false, error: 'service unavailable', retryable: true }, { status: 503 })
}

const MIN_CALIBRATED_FOR_DIFFICULTY = 20
const NEAR_DEAD_THRESHOLD_SECONDS = 60

let nonceIndexConfirmed = false
async function nonceIndexExists(sql: NonNullable<ReturnType<typeof getSql>>): Promise<boolean> {
  if (nonceIndexConfirmed) return true
  try {
    const rows = (await sql`
      select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
      where c.relname = 'events_answer_nonce_uidx' and i.indisvalid and i.indisready
    `) as Array<unknown>
    if (rows.length > 0) {
      nonceIndexConfirmed = true
      return true
    }
    return false
  } catch (err) {
    console.error('questions: nonce-index preflight query failed', err)
    return false
  }
}

let serveBucketIndexConfirmed = false
async function serveBucketIndexExists(sql: NonNullable<ReturnType<typeof getSql>>): Promise<boolean> {
  if (serveBucketIndexConfirmed) return true
  try {
    const rows = (await sql`
      select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
      where c.relname = 'events_serve_bucket_uidx' and i.indisvalid and i.indisready
    `) as Array<unknown>
    if (rows.length > 0) {
      serveBucketIndexConfirmed = true
      return true
    }
    return false
  } catch (err) {
    console.error('questions: serve-bucket-index preflight query failed', err)
    return false
  }
}

// GET /api/questions -- serves MCQs for the quiz.
//
// Supports two modes:
// 1. Per-question item serving with signed token anchors (when `session_id` & `round` are provided).
// 2. Full-pool bulk serving (legacy/backward compatibility when query params are omitted).
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const sessionId = searchParams.get('session_id')
  const roundParam = searchParams.get('round')

  const sql = getSql()

  // ---- Bulk Pool Serving (Fallback / Legacy) --------------------------------
  if (!sessionId || roundParam === null) {
    if (sql) {
      // resolveCurrentStudentCourseId (not the collapsed getCurrentStudentCourseId) so a
      // resolution failure -- e.g. this same Neon connection blip landing on the FIRST DB call
      // of the request, on a warm instance where the index preflights below short-circuit
      // without a round-trip -- reports infrastructure, not "not enough mcq items". Confirmed
      // live 7 Sep 2026 on the per-question path below; same shape here.
      const courseResult = await resolveCurrentStudentCourseId()
      if (!courseResult.ok) {
        if (classifyCourseResolution(courseResult).status === 'infra') {
          console.error('questions: course resolution failed, refusing to serve any items')
          return serviceUnavailable()
        }
        console.warn('questions: could not resolve a course for this student, refusing to serve any items', {
          reason: courseResult.reason,
        })
        return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
      }
      const courseId = courseResult.courseId

      try {
        const rows = (await withConnectionRetry(() => sql`
          select ci.id, ci.stem, ci.options, ci.difficulty, ci.topic
          from content_items ci
          join sources s on s.id = ci.source_id
          where ci.kind = 'mcq' and s.course_id = ${courseId} and ci.retired_at is null and ci.reviewed_at is not null
          order by random()
          limit 200
        `)) as Array<{
          id: string
          stem: string
          options: string[]
          difficulty: number | null
          topic: string | null
        }>
        if (rows.length > 0) {
          const questions: Question[] = rows.map((r) => ({
            id: r.id,
            difficulty: r.difficulty as Question['difficulty'],
            stem: r.stem,
            options: r.options,
            topic: r.topic,
          }))
          return Response.json({ source: 'db', questions })
        }
        // Genuine content outcome: the query ran fine and found nothing approved for this course.
        console.warn('questions: no approved mcq items for course, refusing to serve the seed bank', { courseId })
        return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
      } catch (err) {
        // The query itself threw -- infrastructure (connection failure, after retry, or a
        // genuine DB/SQL error), never a content outcome. See serviceUnavailable() above.
        console.error('questions: content_items query failed', err)
        return serviceUnavailable()
      }
    }
    return Response.json({ source: 'seed', questions: QUESTIONS })
  }

  // ---- Per-Question Serving with Single-Use Token Anchors ------------------
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  if (!/^\d+$/.test(roundParam)) {
    return Response.json({ ok: false, error: 'missing round' }, { status: 400 })
  }
  const round = Number(roundParam)

  const difficultyParam = searchParams.get('difficulty')
  const targetDifficulty =
    difficultyParam !== null && /^[1-5]$/.test(difficultyParam) ? Number(difficultyParam) : null

  const modeParam = searchParams.get('mode')
  const mode = modeParam === 'rapid' ? 'rapid' : 'normal'
  const gameType = quizGameId(mode)

  if (!sql) {
    // Seed fallback path in dev
    const seedQ = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)]
    const token = issueBoardToken([seedQ.id], student.id, false, undefined, gameType)
    return Response.json({
      ok: true,
      itemId: seedQ.id,
      stem: seedQ.stem,
      options: seedQ.options,
      difficulty: seedQ.difficulty,
      topic: seedQ.topic,
      difficultyHonored: false,
      token,
    })
  }

  // A missing/not-yet-ready index is a deployment/migration state, not a content shortage --
  // and nonceIndexExists/serveBucketIndexExists already fold "the preflight query threw" into
  // the same `false` (fail-closed). Either way this is infrastructure, so it gets 503.
  if (!(await nonceIndexExists(sql))) {
    console.error('questions: events_answer_nonce_uidx is not live yet, refusing to issue a token')
    return serviceUnavailable()
  }
  if (!(await serveBucketIndexExists(sql))) {
    console.error('questions: events_serve_bucket_uidx is not live yet, refusing to issue a token')
    return serviceUnavailable()
  }

  // resolveCurrentStudentCourseId (not the collapsed getCurrentStudentCourseId), because on a
  // warm instance nonceIndexConfirmed/serveBucketIndexConfirmed are already true and this is
  // the FIRST Neon call on the request -- collapsing its error case into the same null the
  // "genuinely unenrolled" case produces was the same defect this whole change exists to
  // remove, still reachable through this call. Confirmed live 7 Sep 2026.
  const courseResult = await resolveCurrentStudentCourseId()
  if (!courseResult.ok) {
    if (classifyCourseResolution(courseResult).status === 'infra') {
      console.error('questions: course resolution failed, refusing to serve any item', { student_id: student.id })
      return serviceUnavailable()
    }
    console.warn('questions: could not resolve a course for this student, refusing to serve any item', {
      student_id: student.id,
      reason: courseResult.reason,
    })
    return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
  }
  const courseId = courseResult.courseId

  let allRows: Array<{ id: string; stem: string; options: string[]; difficulty: number | null; topic: string | null }>
  try {
    const rows = (await withConnectionRetry(() => sql`
      select ci.id, ci.stem, ci.options, ci.difficulty, ci.topic
      from content_items ci
      join sources s on s.id = ci.source_id
      where ci.kind = 'mcq'
        and s.course_id = ${courseId}
        and ci.stem is not null and trim(ci.stem) <> ''
        and jsonb_array_length(ci.options) >= 2
        and ci.retired_at is null
        and ci.reviewed_at is not null
    `)) as Array<{ id: string; stem: string; options: unknown; difficulty: number | null; topic: string | null }>
    allRows = rows.map((r) => ({
      id: r.id,
      stem: r.stem,
      options: Array.isArray(r.options) ? (r.options as string[]) : [],
      difficulty: r.difficulty,
      topic: r.topic,
    }))
  } catch (err) {
    // The query threw -- infrastructure (a connection failure that survived retry, or a genuine
    // DB/SQL error), never a content outcome. Confirmed live 7 Sep 2026: this exact catch turned
    // a transient Neon DNS failure into a false "no more questions" while 52 approved items sat
    // in the pool. See lib/games/db-error-classification.ts.
    console.error('questions: content_items query failed', err)
    return serviceUnavailable()
  }
  if (allRows.length === 0) {
    // Genuine content outcome: the query ran fine, nothing eligible exists for this course.
    console.warn('questions: no eligible mcq items exist')
    return Response.json({ ok: false, error: 'not enough mcq items' }, { status: 409 })
  }

  let lastSeen: Map<string, number>
  try {
    const served = (await withConnectionRetry(() => sql`
      select content_item_id, max(created_at) as last_seen
      from events
      where event_type = 'question_answered'
        and game_type in ('quiz-normal', 'quiz-rapid')
        and student_id = ${student.id}
        and content_item_id is not null
      group by content_item_id
    `)) as Array<{ content_item_id: string; last_seen: string | Date }>
    lastSeen = new Map(served.map((r) => [r.content_item_id, new Date(r.last_seen).getTime()]))
  } catch (err) {
    // Deliberately fail-closed (Rule 2) -- but fail-closed on an infrastructure failure still
    // means infrastructure, not "not enough mcq items". The retry above already covers the
    // transient case; this is what's left after it's exhausted, or a non-connection error.
    console.error('questions: last-served lookup failed, refusing to serve (Rule 2 is fail-closed)', err)
    return serviceUnavailable()
  }

  let answeredThisRound = new Set<string>()
  try {
    // Retried like the reads above: a connection blip landing only here (everything before it
    // already succeeded) would otherwise fail OPEN with an empty set, letting an
    // already-answered item be re-served inside the same round -- a duplicate in the event log.
    // The retry narrows that window; the existing fail-open behaviour is unchanged once it's
    // exhausted (this lookup was never fail-closed, and that isn't being changed here).
    const answered = (await withConnectionRetry(() => sql`
      select distinct content_item_id
      from events
      where event_type = 'question_answered'
        and game_type in ('quiz-normal', 'quiz-rapid')
        and session_id = ${sessionId}
        and round = ${round}
        and content_item_id is not null
    `)) as Array<{ content_item_id: string }>
    answeredThisRound = new Set(answered.map((r) => r.content_item_id))
  } catch (err) {
    console.error('questions: this-round answered lookup failed', err)
  }

  const poolForRound = allRows.filter((r) => !answeredThisRound.has(r.id))
  if (poolForRound.length === 0) {
    console.warn('questions: this round has exhausted the eligible pool', {
      session_id: sessionId,
      round,
      poolSize: allRows.length,
    })
    return Response.json({ ok: false, error: 'round exhausted' }, { status: 409 })
  }

  const serveBucket = computeServeBucket()
  const nowSeconds = () => Math.floor(Date.now() / 1000)

  let markerState = new Map<string, { nonce: string; createdAtIat: number; redeemed: boolean }>()
  try {
    // Retried for the same reason as the this-round lookup above: this one fails open too (the
    // per-candidate resolution fallback below covers a miss), and narrowing the blip window
    // here means fewer requests fall through to that slower per-candidate path.
    const markerRows = (await withConnectionRetry(() => sql`
      select s.content_item_id as content_item_id, s.question_id as nonce,
        extract(epoch from s.created_at) as created_at_iat,
        exists (
          select 1 from events r
          where r.event_type = 'question_answered' and r.answer_nonce = s.question_id
        ) as redeemed
      from events s
      where s.event_type = 'board_token_issued' and s.game_type = ${gameType}
        and s.student_id = ${student.id} and s.serve_bucket = ${serveBucket}
        and s.content_item_id = any(${poolForRound.map((r) => r.id)})
    `)) as Array<{
      content_item_id: string
      nonce: string | null
      created_at_iat: string | number
      redeemed: boolean
    }>
    markerState = new Map(
      markerRows
        .filter((r) => r.nonce !== null)
        .map((r) => [
          r.content_item_id,
          { nonce: r.nonce as string, createdAtIat: Math.floor(Number(r.created_at_iat)), redeemed: r.redeemed },
        ])
    )
  } catch (err) {
    console.error('questions: batched marker-state lookup failed, falling back to per-candidate resolution', err)
  }

  let pool = poolForRound
  let chosen: (typeof poolForRound)[number] | null = null
  let difficultyHonored = false
  let token: string | null = null

  for (;;) {
    const selection = selectItems(pool, lastSeen, targetDifficulty, 1, Math.random, MIN_CALIBRATED_FOR_DIFFICULTY)
    if (!selection) {
      console.warn('questions: no servable item remains for this bucket', {
        session_id: sessionId,
        round,
        poolSize: pool.length,
      })
      return Response.json({ ok: false, error: 'round exhausted' }, { status: 409 })
    }
    const candidate = selection.rows[0]

    const existingMarker = markerState.get(candidate.id)
    if (existingMarker) {
      if (existingMarker.redeemed) {
        pool = pool.filter((r) => r.id !== candidate.id)
        continue
      }
      const remainingLifeSeconds = existingMarker.createdAtIat + ITEM_TOKEN_TTL_SECONDS - nowSeconds()
      if (remainingLifeSeconds < NEAR_DEAD_THRESHOLD_SECONDS) {
        pool = pool.filter((r) => r.id !== candidate.id)
        continue
      }
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = issueBoardToken([candidate.id], student.id, difficultyHonored, undefined, gameType, existingMarker.createdAtIat)
      break
    }

    const candidateToken = issueBoardToken([candidate.id], student.id, selection.difficultyHonored, undefined, gameType)
    const candidateNonce = readBoardToken(candidateToken)?.nonce
    if (!candidateNonce) {
      console.error('questions: freshly issued token failed to decode, refusing to serve it')
      return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
    }

    const outcome = await insertQuizServeMarker(sql, {
      sessionId,
      studentId: student.id,
      courseId,
      itemId: candidate.id,
      gameType,
      nonce: candidateNonce,
      serveBucket,
    })

    if (outcome === 'error') {
      return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
    }

    if (outcome === 'inserted') {
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = candidateToken
      break
    }

    const winningAnchor = await resolveQuizTokenAnchor(sql, {
      studentId: student.id,
      itemId: candidate.id,
      gameType,
      ttlSeconds: ITEM_TOKEN_TTL_SECONDS,
    })
    if (winningAnchor) {
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = issueBoardToken([candidate.id], student.id, difficultyHonored, undefined, gameType, winningAnchor.createdAtIat)
      break
    }

    pool = pool.filter((r) => r.id !== candidate.id)
  }

  if (!chosen || !token) {
    console.error('questions: selection loop exited without choosing an item')
    return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
  }

  return Response.json({
    ok: true,
    itemId: chosen.id,
    stem: chosen.stem,
    options: chosen.options,
    difficulty: chosen.difficulty,
    topic: chosen.topic,
    difficultyHonored,
    token,
  })
}
