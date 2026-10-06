type Sql = (
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<unknown[]>

// The bucket limits how often the same item can be re-served after a commit.
// It is not the student's answer deadline: time-off students may legitimately
// keep a question open. A second partial unique index in db/045 permits only
// one live marker across buckets, so the longer TTL cannot be used for banking.
export const QUIZ_SERVE_TTL_SECONDS = 24 * 60 * 60
export const QUIZ_SERVE_BUCKET_MS = 5 * 60 * 1000

export function computeQuizServeBucket(nowMs = Date.now()): string {
  return new Date(Math.floor(nowMs / QUIZ_SERVE_BUCKET_MS) * QUIZ_SERVE_BUCKET_MS)
    .toISOString()
    .slice(0, 16)
}

export type IssueQuizServeAnchorResult =
  | { outcome: 'issued'; nonce: string; timeLimit: number | null }
  | { outcome: 'ineligible' | 'recently-served' | 'error' }

export interface PendingQuizServeAnchor {
  nonce: string
  itemId: string
  gameType: 'quiz-normal' | 'quiz-rapid'
  timeLimit: number | null
  remainingTimeSeconds: number | null
  expired: boolean
  question: {
    id: string
    stem: string
    options: string[]
    difficulty: 1 | 2 | 3 | 4 | 5 | null
    topic: string | null
  }
}

/** Recover the one open quiz item for this enrollment, including items from a
 * formerly active but still-published release. Never return the answer key. */
export async function loadPendingQuizServeAnchor(
  sql: Sql,
  studentId: string,
  courseId: string,
): Promise<{ outcome: 'found'; anchor: PendingQuizServeAnchor } | { outcome: 'none' | 'error' }> {
  try {
    const rows = (await sql`
      select a.nonce, a.content_item_id, a.game_type, a.time_limit,
        case when a.deadline_at is null then null
          else greatest(0, ceil(extract(epoch from (a.deadline_at - clock_timestamp())))::int)
        end as remaining_time_seconds,
        (a.expires_at <= clock_timestamp()) as expired,
        ci.stem, ci.options, ci.difficulty, ci.topic
      from quiz_serve_anchors a
      join content_releases r on r.id = a.content_release_id
        and r.course_id = a.course_id and r.published_at is not null
      join content_items ci on ci.id = a.content_item_id
        and ci.content_release_id = a.content_release_id
      where a.student_id = ${studentId} and a.course_id = ${courseId}::bigint
        and a.consumed_event_id is null and a.invalidated_at is null
      order by a.served_at, a.nonce
      limit 1
    `) as Array<{
      nonce: string; content_item_id: string; game_type: string
      time_limit: number | null; remaining_time_seconds: number | null; expired: boolean
      stem: string; options: unknown; difficulty: number | null; topic: string | null
    }>
    const row = rows[0]
    if (!row) return { outcome: 'none' }
    if ((row.game_type !== 'quiz-normal' && row.game_type !== 'quiz-rapid')
      || !Array.isArray(row.options) || !row.options.every((value) => typeof value === 'string')) {
      return { outcome: 'error' }
    }
    return { outcome: 'found', anchor: {
      nonce: row.nonce, itemId: row.content_item_id, gameType: row.game_type,
      timeLimit: row.time_limit, remainingTimeSeconds: row.remaining_time_seconds,
      expired: row.expired,
      question: { id: row.content_item_id, stem: row.stem, options: row.options,
        difficulty: row.difficulty as 1 | 2 | 3 | 4 | 5 | null, topic: row.topic },
    } }
  } catch (error) {
    console.error('quiz serve anchor: pending lookup failed', error)
    return { outcome: 'error' }
  }
}

/**
 * Validate the requested item against the student's current active release and
 * mint at most one marker per student/course/item/five-minute bucket. The
 * request's item and game are only requests; the inserted row is the authority
 * used by answer scoring.
 */
export async function issueQuizServeAnchor(
  sql: Sql,
  params: {
    nonce: string
    studentId: string
    courseId: string
    itemId: string
    gameType: 'quiz-normal' | 'quiz-rapid'
    serveBucket: string
    sessionId: string
    round: number | null
    lever: 'adaptive' | 'time' | 'none'
    timeLimit: number | null
  }
): Promise<IssueQuizServeAnchorResult> {
  try {
    const rows = (await sql`
      with invalidated as (
        update quiz_serve_anchors
        set invalidated_at = now()
        where student_id = ${params.studentId}
          and course_id = ${params.courseId}::bigint
          and content_item_id = ${params.itemId}
          and consumed_event_id is null
          and invalidated_at is null
          and expires_at <= now()
      ), eligible as materialized (
        select ci.id,
               ci.content_release_id,
               ci.answer,
               case when jsonb_typeof(ci.options) = 'array'
                 then jsonb_array_length(ci.options)
                 else null end as option_count,
               ci.difficulty
        from courses c
        join content_releases cr
          on cr.id = c.active_content_release_id
         and cr.course_id = c.id
         and cr.published_at is not null
        join content_items ci
          on ci.content_release_id = cr.id
        join sources s
          on s.id = ci.source_id
         and s.course_id = c.id
        where c.id = ${params.courseId}::bigint
          and ci.id = ${params.itemId}
          and ci.kind = 'mcq'
          and ci.reviewed_at is not null
          and ci.retired_at is null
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
      ), inserted as (
        insert into quiz_serve_anchors (
          nonce, student_id, course_id, content_item_id, game_type,
          content_release_id, answer_index, option_count, difficulty_level,
          serve_bucket, session_id, client_round, lever, time_limit,
          deadline_at, expires_at
        )
        select ${params.nonce}, ${params.studentId}, ${params.courseId}::bigint,
               e.id, ${params.gameType}, e.content_release_id, e.answer,
               e.option_count, e.difficulty, ${params.serveBucket},
               ${params.sessionId}, ${params.round}, ${params.lever},
               ${params.timeLimit},
               case when ${params.timeLimit}::int is null then null
                    else now() + make_interval(secs => ${params.timeLimit}) end,
               now() + make_interval(secs => ${QUIZ_SERVE_TTL_SECONDS})
        from eligible e
        on conflict do nothing
        returning nonce, time_limit
      )
      select exists(select 1 from eligible) as eligible,
             (select nonce from inserted) as nonce,
             (select time_limit from inserted) as time_limit
    `) as Array<{ eligible: boolean; nonce: string | null; time_limit: number | null }>

    const row = rows[0]
    if (typeof row?.nonce === 'string') {
      const timeLimit = row.time_limit
      return { outcome: 'issued', nonce: row.nonce, timeLimit: typeof timeLimit === 'number' ? timeLimit : null }
    }
    if (row?.eligible === true) return { outcome: 'recently-served' }
    return { outcome: 'ineligible' }
  } catch (error) {
    console.error('quiz serve anchor: issuance failed', error)
    return { outcome: 'error' }
  }
}

export interface QuizServeAnchor {
  itemId: string
  gameType: 'quiz-normal' | 'quiz-rapid'
  courseId: string
  contentReleaseId: string
  previouslyAnswered?: boolean
}

export type ResolveQuizServeAnchorResult =
  | { outcome: 'found'; anchor: QuizServeAnchor }
  | { outcome: 'not-found' }
  | { outcome: 'error' }

export async function resolveQuizServeAnchor(
  sql: Sql,
  params: { nonce: string; studentId: string; courseId?: string }
): Promise<ResolveQuizServeAnchorResult> {
  try {
    const rows = (await sql`
      with anchor as (
        select a.content_item_id, a.game_type, a.course_id, a.content_release_id
        from quiz_serve_anchors a
        join content_releases cr
          on cr.id = a.content_release_id
         and cr.course_id = a.course_id
         and cr.published_at is not null
        join content_items ci
          on ci.id = a.content_item_id
         and ci.content_release_id = cr.id
        where a.nonce = ${params.nonce}
          and a.student_id = ${params.studentId}
          and (${params.courseId ?? null}::bigint is null or a.course_id = ${params.courseId}::bigint)
        limit 1
      ),
      prior as (
        select 1 as solved
        from events e
        join anchor a on a.content_item_id = e.content_item_id
        where e.student_id = ${params.studentId}
          and (e.game_type in ('quiz-normal', 'quiz-rapid', 'quiz'))
          and e.event_type = 'question_answered'
          and e.is_correct = true
        limit 1
      )
      select 
        (select content_item_id from anchor) as content_item_id,
        (select game_type from anchor) as game_type,
        (select course_id from anchor) as course_id,
        (select content_release_id from anchor) as content_release_id,
        exists(select 1 from prior) as previously_answered
    `) as Array<{
      content_item_id: string | null
      game_type: string | null
      course_id: number | string | null
      content_release_id: string | null
      previously_answered: boolean
    }>
    const row = rows[0]
    if (!row || !row.content_item_id || !row.game_type || !row.course_id || !row.content_release_id
        || (row.game_type !== 'quiz-normal' && row.game_type !== 'quiz-rapid')) {
      return { outcome: 'not-found' }
    }
    return {
      outcome: 'found',
      anchor: {
        itemId: row.content_item_id,
        gameType: row.game_type,
        courseId: String(row.course_id),
        contentReleaseId: row.content_release_id,
        previouslyAnswered: Boolean(row.previously_answered),
      },
    }
  } catch (error) {
    console.error('quiz serve anchor: lookup failed', error)
    return { outcome: 'error' }
  }
}

export type CommitQuizAnswerOutcome =
  | 'inserted'
  | 'replay'
  | 'expired'
  | 'invalid'
  | 'invalid-selection'

export interface CommitQuizAnswerResult {
  outcome: CommitQuizAnswerOutcome
  correct: boolean | null
  correctIndex: number | null
  pointsDelta: number | null
  netAfter: number | null
}

/** One PostgreSQL function call owns the marker row lock, DB answer lookup,
 * event insert, and marker consumption. A committed retry reads the linked
 * event and returns the same scoring facts instead of inserting again. */
export async function commitQuizAnswer(
  sql: Sql,
  params: {
    nonce: string
    studentId: string
    courseId: string
    selected: number | null
    correctPoints: number
    wrongPoints: number
  }
): Promise<CommitQuizAnswerResult | null> {
  try {
    const rows = (await sql`
      select outcome, is_correct, correct_index, points_delta, net_after
      from commit_quiz_answer(
        ${params.nonce},
        ${params.studentId},
        ${params.courseId}::bigint,
        ${params.selected},
        ${params.correctPoints},
        ${params.wrongPoints}
      )
    `) as Array<{
      outcome: CommitQuizAnswerOutcome
      is_correct: boolean | null
      correct_index: number | null
      points_delta: number | null
      net_after: number | null
    }>
    const row = rows[0]
    if (!row) return null
    return {
      outcome: row.outcome,
      correct: row.is_correct,
      correctIndex: row.correct_index,
      pointsDelta: row.points_delta,
      netAfter: row.net_after,
    }
  } catch (error) {
    console.error('quiz serve anchor: atomic answer commit failed', error)
    return null
  }
}
