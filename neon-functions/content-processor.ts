import { Hono } from 'hono'
import { Pool } from 'pg'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { GoogleAIFileManager } from '@google/generative-ai/server'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { randomBytes, createHash } from 'crypto'
// esbuild bundles this function from its entry file, following relative imports anywhere on
// disk and inlining them into the uploaded bundle (docs/deployment -- Neon Functions bundling
// notes) -- so importing a plain .mjs module from outside neon-functions/ works at deploy time
// the same way it works locally. Shared with scripts/generate-questions.mjs rather than
// duplicated, so the source-leak pattern list cannot drift between the two pipelines.
import { validateQuestions } from '../scripts/lib/questions-validate.mjs'
// Same cross-boundary-import mechanism as questions-validate.mjs above -- esbuild follows these
// relative imports and inlines them at deploy time. Increment 5 of the "one upload -> all six game
// tiles" plan: POST /boards reuses the pure crossword/Connections authoring modules the CLI scripts
// already exercise, rather than reimplementing placement/proposal logic in this file.
import {
  buildPlacementPlan, autoResolveCollisions, assignOrdinals, mintClues, boardRowsFor,
} from '../scripts/lib/crossword-author.mjs'
// Pooled (subject-wide) board composition -- docs/architecture/pooled-crossword-boards.md work
// package 5. Pure/no-DB module, already built and unit-tested (tests/crossword-pool.test.ts).
import { partitionIntoBoards, selectedDeckSourceCap, shouldRetainLiveBoards, RETENTION_FLOOR, classifyLiveBoards } from '../scripts/lib/crossword-pool.mjs'
import {
  buildProposalPrompt, PROPOSAL_SCHEMA, validateProposedGroup, computeDraftGroupId,
} from '../scripts/lib/connections-propose.mjs'
// createClient only -- NOT loadEnv. loadEnv() reads .env.local off disk via a CLI-relative path;
// this function's environment comes entirely from neon.ts's declared env block (GEMINI_API_KEY,
// GEMINI_MODEL, CONTENTPROCESSOR_TOKEN) plus the platform-injected DATABASE_URL/AWS_* vars. No
// module under scripts/lib/ may call loadEnv() at import time -- only CLI entrypoints do -- and
// createClient itself only ever reads process.env directly, never touches fs.
import { createClient } from '../scripts/lib/llm-client.mjs'

// The one shape a `page` value must have to reach the DB or the validator: a positive integer
// that fits Postgres `int4`. Gemini is prompted for a page number but nothing enforces its type,
// so it can come back as a numeric string, a non-numeric string, a float, zero, negative, or
// absurdly large -- `Number.isInteger` alone admits 0/negatives and lets an out-of-range value
// (e.g. 1e12) reach the `page int` column, where Postgres throws 22003 and rolls back the whole
// batch. Returns `undefined` for anything not usable so the caller can drop the key/fall back to
// NULL rather than pass a bad value through.
function normalizePage(value: unknown): number | undefined {
  let n: number
  if (typeof value === 'number') {
    n = value
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    n = Number(value.trim())
  } else {
    return undefined
  }
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : undefined
}

// Initialize services at module scope
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 })
const s3Client = new S3Client({
  region: process.env.AWS_REGION || 'us-east-2',
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
})

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!)
const fileManager = new GoogleAIFileManager(process.env.GEMINI_API_KEY!)

const app = new Hono()

app.post('/process', async (c) => {
  // This used to compare against SESSION_SECRET -- the same secret that signs
  // student session cookies. That meant the cookie-signing key was transmitted to
  // this service on every upload, so anything that logged a request header here
  // leaked the ability to forge any student's or instructor's session. It also
  // welded two rotation schedules together: changing the pipeline's credential
  // logged out every student, and vice versa.
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  const auth = c.req.header('authorization')
  // Fail closed when unconfigured, rather than accepting `Bearer `.
  if (expected.length === 0 || auth !== `Bearer ${expected}`) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { sourceId } = await c.req.json<{ sourceId: string }>()
  
  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)

  // The app already verified the PDF object with HeadObject before calling
  // this endpoint. Upload registers a reusable deck; question generation is
  // started only by an instructor-selected immutable release manifest.
  const ready = await pool.query(
    `update sources set status = 'ready' where id = $1 and status = 'processing' returning id`,
    [sourceId]
  )
  if ((ready.rowCount ?? 0) !== 1) return c.json({ error: 'source is not awaiting upload confirmation' }, 409)
  return c.json({ success: true, message: 'Deck is ready for selection' })
})

// A release is created by the authenticated application transaction. This endpoint owns only the
// compute-side claim: one current lease per course, a run-bound lease token, and generation from
// the release's immutable manifest. It never accepts source ids from this request.
app.post('/releases/generate', async (c) => {
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  if (expected.length === 0 || c.req.header('authorization') !== `Bearer ${expected}`) {
    return c.json({ error: 'Unauthorized' }, 401)
  }
  const payload = await c.req.json<{ courseId?: string | number; releaseId?: string; runId?: string }>()
  const courseId = String(payload.courseId ?? '')
  const { releaseId, runId } = payload
  if (!/^[1-9]\d*$/.test(courseId) || !releaseId || !runId) {
    return c.json({ error: 'valid courseId, releaseId, and runId are required' }, 400)
  }

  const claim = await claimReleaseGeneration(courseId, releaseId, runId)
  if (!claim.ok) return c.json({ error: claim.error }, claim.status)

  try {
    await runReleaseGeneration(claim.context)
  } catch (err) {
    console.error(`Release generation failed for ${claim.context.releaseId}:`, err)
    await failReleaseGeneration(claim.context, String((err as Error)?.message ?? err))
    return c.json({ success: false, releaseId, runId, error: 'Release generation failed' }, 500)
  }
  return c.json({ success: true, releaseId, runId, message: 'Release generation finished' })
})

// --- POST /boards: increment 5's second route -- builds the crossword board and Connections draft
// groups for a source. Same Bearer auth as /process. Self-triggered by processSource below after
// its content transaction commits, and independently callable (the UI's "Rebuild games" action,
// increment 6) since a dropped request/cold start/scale-to-zero mid-run has no other retry path in
// a repo with no queue, no cron, and no waitUntil.
app.post('/boards', async (c) => {
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  const auth = c.req.header('authorization')
  if (expected.length === 0 || auth !== `Bearer ${expected}`) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { sourceId, stage } = await c.req.json<{ sourceId: string; stage?: 'crossword' | 'connections' | 'both' }>()
  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)
  const resolvedStage: 'crossword' | 'connections' | 'both' = stage ?? 'both'
  if (!['crossword', 'connections', 'both'].includes(resolvedStage)) {
    return c.json({ error: 'stage must be "crossword", "connections", or "both"' }, 400)
  }

  // The lock. games_lease_id is a fresh random token this worker holds -- every subsequent write in
  // buildBoards carries `and games_lease_id = $leaseId`, so a stalled worker that finishes late after
  // the 15-minute staleness window let a newer run claim the row cannot clobber that newer run's
  // status. games_built_at is stamped on entry to 'building' (not only on success), because the
  // UI's 10-minute stall detection (lib/instructor/upload-status.ts's deriveGamesState) measures
  // elapsed time from it.
  const leaseId = randomBytes(16).toString('hex')
  const claim = await pool.query(
    `update sources
        set games_status = 'building', games_built_at = now(), games_lease_id = $2
      where id = $1
        and (games_status is distinct from 'building'
             or games_built_at is null
             or games_built_at < now() - interval '15 minutes')`,
    [sourceId, leaseId]
  )
  // LOW (:140): pg types rowCount as `number | null` -- `=== 0` is false when it's null, which
  // would fall through into starting a build without the lock ever actually being held.
  if ((claim.rowCount ?? 0) === 0) {
    return c.json({ error: 'Board building already in progress for this source' }, 409)
  }

  // Un-awaited, same fire-and-forget shape as /process above.
  buildBoards(sourceId, leaseId, resolvedStage).catch(async (err) => {
    console.error('Background board building failed for source:', sourceId, err)
    try {
      await pool.query(
        `update sources set games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $3::text)
          where id = $1 and games_lease_id = $2`,
        [sourceId, leaseId, String((err as Error)?.message ?? err)]
      )
    } catch (dbErr) {
      console.error('Failed to record board-building failure:', dbErr)
    }
  })

  return c.json({ success: true, message: 'Board building started in background' })
})

type ReleaseGenerationContext = {
  courseId: string
  releaseId: string
  runId: string
  leaseToken: string
  selectedSourceIds: string[]
}

const RELEASE_LEASE_SECONDS = 20 * 60

async function claimReleaseGeneration(courseId: string, releaseId: string, runId: string): Promise<
  { ok: true; context: ReleaseGenerationContext } | { ok: false; status: 404 | 409; error: string }
> {
  const dbClient = await pool.connect()
  const leaseToken = randomBytes(16).toString('hex')
  try {
    await dbClient.query('BEGIN')
    const release = await dbClient.query(
      `select id, course_id, status, selected_source_ids
         from content_releases where id = $1 and course_id = $2 for update`,
      [releaseId, courseId]
    )
    if (release.rows.length === 0) {
      await dbClient.query('ROLLBACK')
      return { ok: false, status: 404, error: 'release does not belong to this course' }
    }
    if (!['candidate', 'generating'].includes(release.rows[0].status)) {
      await dbClient.query('ROLLBACK')
      return { ok: false, status: 409, error: `release is ${release.rows[0].status}, not candidate` }
    }
    const selectedSourceIds = release.rows[0].selected_source_ids as string[]
    if (!Array.isArray(selectedSourceIds) || selectedSourceIds.length === 0) {
      await dbClient.query('ROLLBACK')
      return { ok: false, status: 409, error: 'release has no immutable selected-source manifest' }
    }
    const run = await dbClient.query(
      `update content_generation_runs
          set status = 'running', lease_token = $4, started_at = coalesce(started_at, now()),
              heartbeat_at = now(), lease_expires_at = now() + ($5::int * interval '1 second')
        where id = $1 and release_id = $2 and course_id = $3 and status = 'queued'
        returning id`,
      [runId, releaseId, courseId, leaseToken, RELEASE_LEASE_SECONDS]
    )
    if ((run.rowCount ?? 0) === 0) {
      await dbClient.query('ROLLBACK')
      return { ok: false, status: 409, error: 'generation run is not queued for this release' }
    }
    const courseLease = await dbClient.query(
      `insert into course_generation_leases
         (course_id, generation_run_id, lease_token, acquired_at, heartbeat_at, expires_at)
       values ($1, $2, $3, now(), now(), now() + ($4::int * interval '1 second'))
       on conflict (course_id) do update
         set generation_run_id = excluded.generation_run_id, lease_token = excluded.lease_token,
             acquired_at = now(), heartbeat_at = now(), expires_at = excluded.expires_at,
             released_at = null
       where course_generation_leases.released_at is not null
          or course_generation_leases.expires_at < now()
       returning course_id`,
      [courseId, runId, leaseToken, RELEASE_LEASE_SECONDS]
    )
    if ((courseLease.rowCount ?? 0) === 0) {
      await dbClient.query('ROLLBACK')
      return { ok: false, status: 409, error: 'another content release is generating for this course' }
    }
    await dbClient.query(
      `update content_releases set status = 'generating', generation_started_at = coalesce(generation_started_at, now())
        where id = $1 and course_id = $2`,
      [releaseId, courseId]
    )
    await dbClient.query(
      `update content_release_game_status set status = 'generating', updated_at = now()
        where release_id = $1 and status = 'pending'`,
      [releaseId]
    )
    await dbClient.query('COMMIT')
    return { ok: true, context: { courseId, releaseId, runId, leaseToken, selectedSourceIds } }
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }
}

async function releaseLeaseStillHeld(dbClient: import('pg').PoolClient, context: ReleaseGenerationContext): Promise<boolean> {
  const result = await dbClient.query(
    `select 1 from course_generation_leases l
      join content_generation_runs r on r.id = l.generation_run_id and r.course_id = l.course_id
     where l.course_id = $1 and l.generation_run_id = $2 and l.lease_token = $3
       and l.released_at is null and l.expires_at >= now()
       and r.release_id = $4 and r.lease_token = $3 and r.status = 'running'
       for update of l`,
    [context.courseId, context.runId, context.leaseToken, context.releaseId]
  )
  return (result.rowCount ?? 0) === 1
}

async function heartbeatReleaseLease(context: ReleaseGenerationContext): Promise<boolean> {
  const result = await pool.query(
     `with refreshed_run as (
       update content_generation_runs set heartbeat_at = now(), lease_expires_at = now() + ($4::int * interval '1 second')
        where id = $1 and course_id = $2 and lease_token = $3 and status = 'running'
          and lease_expires_at >= now()
        returning id
     )
     update course_generation_leases set heartbeat_at = now(), expires_at = now() + ($4::int * interval '1 second')
      where course_id = $2 and generation_run_id = $1 and lease_token = $3 and released_at is null
        and expires_at >= now()
        and exists (select 1 from refreshed_run)
      returning course_id`,
    [context.runId, context.courseId, context.leaseToken, RELEASE_LEASE_SECONDS]
  )
  return (result.rowCount ?? 0) === 1
}

/**
 * Renew the course-level release lease before a potentially slow generation stage.  The final
 * ownership check still happens inside each writing transaction: this only prevents an active
 * worker from losing its 20-minute lease while Gemini is processing a large source document.
 */
async function heartbeatReleaseStage(context: ReleaseGenerationContext | undefined, stage: string) {
  if (context && !(await heartbeatReleaseLease(context))) {
    throw new Error(`release generation lease was superseded before ${stage}`)
  }
}

/** Compose only this release's newly generated terms. Candidate boards remain
 * unservable until every member is reviewed and the release is published. */
async function buildSelectedCrosswordStage(context: ReleaseGenerationContext): Promise<StageReport> {
  const cap = selectedDeckSourceCap(context.selectedSourceIds.length)
  if (cap === null) return { ok: false, report: { status: 'blocked', reason: 'select at least two decks' } }
  const { rows } = await pool.query(
    `select ci.id, ci.term, ci.clue, ci.page, ci.subject, ci.source_id
       from content_items ci join sources s on s.id = ci.source_id
      where ci.content_release_id = $1 and ci.source_id = any($2)
        and s.course_id = $3 and ci.kind = 'term_definition'
        and ci.retired_at is null and ci.page is not null
        and ci.term is not null and trim(ci.term) <> ''
        and ci.clue is not null and trim(ci.clue) <> ''
      order by ci.id`,
    [context.releaseId, context.selectedSourceIds, context.courseId]
  )
  const candidates = rows.map((row: any) => ({ contentItemId: row.id, term: row.term, sourceId: row.source_id }))
  const { boards, refusals } = partitionIntoBoards(candidates, {
    seed: seedFromSubject(context.releaseId), selectedSourceCount: context.selectedSourceIds.length,
  })
  if (boards.length === 0) return { ok: false, report: { status: 'pending-pool', candidateCount: rows.length, refusals } }

  const rowsById = new Map<string, any>(rows.map((row: any) => [row.id, row]))
  const sourceById = new Map<string, string>(rows.map((row: any) => [row.id, row.source_id]))
  const subject = String(rows[0].subject)
  const client = createClient('gemini', { model: process.env.GEMINI_MODEL })
  const prepared: Array<{ board: any; entries: any[]; kept: number }> = []
  const skipped: Array<{ index: number; reason: string }> = []
  for (let index = 0; index < boards.length; index++) {
    if (!(await heartbeatReleaseLease(context))) throw new Error('release lease expired during crossword composition')
    const boardRows = boards[index].map((candidate: any) => rowsById.get(candidate.contentItemId))
    let plan: any
    try {
      plan = buildPlacementPlan({ rows: boardRows, log: () => {} })
      autoResolveCollisions(plan, { log: () => {} })
      assignOrdinals(plan.resolvedEntries)
      await mintClues({
        entries: plan.resolvedEntries, rowsById, rowFragsById: plan.rowFragsById,
        generateJSON: (args: any) => client.generateJSON(args),
        reviewedEntryByItemId: new Map(), log: () => {},
      })
    } catch (error) {
      skipped.push({ index, reason: String((error as Error)?.message ?? error) })
      continue
    }
    const kept = plan.resolvedEntries.filter((entry: any) => entry.clueStatus === 'ok')
    const bySource = new Map<string, number>()
    for (const entry of kept) {
      const source = sourceById.get(entry.contentItemId)!
      bySource.set(source, (bySource.get(source) ?? 0) + 1)
    }
    if (kept.length < 6 || bySource.size < 2 || [...bySource.values()].some((count) => count > cap)) {
      skipped.push({ index, reason: `final board has ${kept.length} entries from ${bySource.size} deck(s); cap is ${cap} per deck` })
      continue
    }
    const { board, entries } = boardRowsFor({
      sourceId: null, subject, scope: 'subject', width: plan.width,
      height: plan.height, resolvedEntries: kept,
    })
    prepared.push({ board, entries, kept: kept.length })
  }
  if (prepared.length === 0) return { ok: false, report: { status: 'blocked', candidateCount: rows.length, skipped, refusals } }

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    if (!(await releaseLeaseStillHeld(dbClient, context))) {
      await dbClient.query('ROLLBACK')
      throw new Error('release lease was superseded before crossword commit')
    }
    for (const { board, entries } of prepared) {
      await dbClient.query(
        `insert into crossword_boards
          (id, subject, source_id, width, height, scope, course_id, content_release_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [board.id, board.subject, board.sourceId, board.width, board.height, board.scope,
          context.courseId, context.releaseId]
      )
      for (const entry of entries) {
        await dbClient.query(
          `insert into crossword_entries
            (board_id, content_item_id, fragment, x, y, direction, ordinal, clue)
           values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [board.id, entry.contentItemId, entry.fragment, entry.x, entry.y,
            entry.direction, entry.ordinal, entry.clue]
        )
      }
    }
    await dbClient.query('COMMIT')
  } catch (error) {
    await dbClient.query('ROLLBACK')
    throw error
  } finally {
    dbClient.release()
  }
  return { ok: true, report: { status: 'candidate-boards', boardCount: prepared.length,
    entryCounts: prepared.map((item) => item.kept), skipped, refusals } }
}

async function runReleaseGeneration(context: ReleaseGenerationContext) {
  for (const sourceId of context.selectedSourceIds) {
    if (!(await heartbeatReleaseLease(context))) throw new Error('release generation lease was superseded')
    await processSource(sourceId, context)
  }
  if (!(await heartbeatReleaseLease(context))) throw new Error('release generation lease was superseded before reporting')

  const crossword = await buildSelectedCrosswordStage(context)
  if (!(await heartbeatReleaseLease(context))) throw new Error('release generation lease was superseded after crossword composition')

  // Connections proposals are candidate artifacts too: their group rows carry the release id, so
  // the later board-authoring step cannot accidentally select a group from another release.
  const connections = await buildConnectionsStage(context.selectedSourceIds[0], null, { release: context })
  if (!connections.ok) throw new Error(`Connections proposal stage failed: ${connections.report.reason ?? connections.report.status}`)

  const { rows: yieldRows } = await pool.query(
    `select kind, count(*)::int as generated_count,
            count(*) filter (where reviewed_at is not null)::int as reviewed_count
       from content_items
      where content_release_id = $1 and source_id = any($2)
      group by kind`,
    [context.releaseId, context.selectedSourceIds]
  )
  const counts = new Map<string, { generated: number; reviewed: number }>(
    yieldRows.map((row: any) => [row.kind, { generated: row.generated_count, reviewed: row.reviewed_count }])
  )
  const mcq = counts.get('mcq') ?? { generated: 0, reviewed: 0 }
  const terms = counts.get('term_definition') ?? { generated: 0, reviewed: 0 }
  const crosswordBoards = crossword.ok ? Number(crossword.report.boardCount ?? 0) : 0
  const connectionGroups = Number(connections.report.passed ?? 0)
  const gameRows = [
    { gameType: 'quiz-normal', count: mcq, status: mcq.generated > 0 ? 'review' : 'blocked', report: null },
    { gameType: 'quiz-rapid', count: mcq, status: mcq.generated > 0 ? 'review' : 'blocked', report: null },
    { gameType: 'choose-word', count: terms, status: terms.generated > 0 ? 'review' : 'blocked', report: null },
    { gameType: 'match', count: terms, status: terms.generated > 0 ? 'review' : 'blocked', report: null },
    { gameType: 'crossword', count: { generated: crosswordBoards, reviewed: terms.reviewed },
      status: crossword.ok ? 'review' : 'blocked', report: crossword.report },
    { gameType: 'connections', count: { generated: connectionGroups, reviewed: terms.reviewed },
      status: connectionGroups > 0 ? 'review' : 'blocked', report: connections.report },
  ] as const

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    if (!(await releaseLeaseStillHeld(dbClient, context))) {
      await dbClient.query('ROLLBACK')
      throw new Error('release generation lease was superseded before completion')
    }
    for (const game of gameRows) {
      await dbClient.query(
        `insert into content_release_game_status
          (release_id, game_type, status, generated_count, reviewed_count, playable_count, report, updated_at)
         values ($1, $2, $3, $4, $5, 0,
           coalesce($6::jsonb, jsonb_build_object('status', case when $4::int > 0 then 'awaiting-review' else 'no-generated-content' end)), now())
         on conflict (release_id, game_type) do update
           set status = excluded.status, generated_count = excluded.generated_count,
               reviewed_count = excluded.reviewed_count, playable_count = excluded.playable_count,
               report = excluded.report, updated_at = excluded.updated_at`,
        [context.releaseId, game.gameType, game.status, game.count.generated, game.count.reviewed,
          game.report == null ? null : JSON.stringify(game.report)]
      )
    }
    const report = {
      selectedSourceIds: context.selectedSourceIds,
      generated: Object.fromEntries(gameRows.map((game) => [game.gameType, game.count.generated])),
      crossword: crossword.report,
      connections: connections.report,
    }
    await dbClient.query(
      `update content_generation_runs set status = 'succeeded', finished_at = now(), report = $3
        where id = $1 and course_id = $2 and lease_token = $4`,
      [context.runId, context.courseId, JSON.stringify(report), context.leaseToken]
    )
    await dbClient.query(
      `update content_releases set status = 'review', generation_finished_at = now(), generation_report = $2
        where id = $1 and course_id = $3`,
      [context.releaseId, JSON.stringify(report), context.courseId]
    )
    await dbClient.query(
      `update course_generation_leases set released_at = now(), heartbeat_at = now()
        where course_id = $1 and generation_run_id = $2 and lease_token = $3 and released_at is null`,
      [context.courseId, context.runId, context.leaseToken]
    )
    await dbClient.query('COMMIT')
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }
}

async function failReleaseGeneration(context: ReleaseGenerationContext, error: string) {
  await pool.query(
    `with failed_run as (
       update content_generation_runs set status = 'failed', finished_at = now(), error_message = $4
        where id = $1 and course_id = $2 and lease_token = $3 and status = 'running'
        returning id
     ), failed_release as (
       update content_releases set status = 'failed', failed_at = now(), failure_reason = $4
        where id = $5 and course_id = $2 and exists (select 1 from failed_run)
        returning id
     ), failed_game_statuses as (
       insert into content_release_game_status
         (release_id, game_type, status, generated_count, reviewed_count, playable_count, report, updated_at)
       select $5, game_type, 'failed', 0, 0, 0, jsonb_build_object('error', $4), now()
       from unnest(array['quiz-normal', 'quiz-rapid', 'match', 'choose-word', 'connections', 'crossword']) as game_type
       where exists (select 1 from failed_release)
       on conflict (release_id, game_type) do update
         set status = 'failed', report = excluded.report, updated_at = excluded.updated_at
       returning game_type
     )
     update course_generation_leases set released_at = now(), heartbeat_at = now()
      where course_id = $2 and generation_run_id = $1 and lease_token = $3 and released_at is null
        and exists (select 1 from failed_release)`,
    [context.runId, context.courseId, context.leaseToken, error, context.releaseId]
  )
}

async function processSource(sourceId: string, release?: ReleaseGenerationContext) {
  console.log(`Starting processing for source: ${sourceId}`)

  // 1. Fetch source details from DB
  const { rows } = await pool.query(
    `SELECT subject, filename, status, course_id FROM sources WHERE id = $1`,
    [sourceId]
  )
  if (rows.length === 0) {
    throw new Error(`Source ${sourceId} not found`)
  }
  const source = rows[0]
  if (!release && source.status !== 'processing') {
    throw new Error(`Source ${sourceId} is not in processing state`)
  }
  if (release && (String(source.course_id) !== release.courseId || !release.selectedSourceIds.includes(sourceId))) {
    throw new Error(`Source ${sourceId} is outside release ${release.releaseId}'s immutable manifest`)
  }

  const objectKey = `${source.subject}/${sourceId}.pdf`

  // 2. Download from S3 to /tmp using a presigned URL to avoid stream hanging
  console.log(`Downloading ${objectKey} from S3...`)
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const getUrl = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: 'lectures', Key: objectKey }), { expiresIn: 300 })
  
  const s3Res = await fetch(getUrl)
  if (!s3Res.ok) throw new Error(`Failed to fetch from S3: ${s3Res.status} ${s3Res.statusText}`)
  
  const arrBuffer = await s3Res.arrayBuffer()
  console.log(`Downloaded ${arrBuffer.byteLength} bytes.`)

  // 3. Upload to Google AI File Manager
  console.log(`Uploading to Google AI File Manager...`)
  const tmpFilePath = join(tmpdir(), `${sourceId}-${randomBytes(4).toString('hex')}.pdf`)
  await writeFile(tmpFilePath, Buffer.from(arrBuffer))
  
  const uploadResult = await fileManager.uploadFile(tmpFilePath, {
    mimeType: 'application/pdf',
    displayName: source.filename,
  })
  
  const fileUri = uploadResult.file.uri
  console.log(`Uploaded to Gemini as ${fileUri}`)

  let fileState = await fileManager.getFile(uploadResult.file.name)
  while (fileState.state === 'PROCESSING') {
    await new Promise(r => setTimeout(r, 3000))
    fileState = await fileManager.getFile(uploadResult.file.name)
  }

  if (fileState.state === 'FAILED') {
    throw new Error('Gemini failed to process the PDF')
  }

  await heartbeatReleaseStage(release, 'MCQ generation')

  // 4. Generate MCQs
  // Model id is pinned here rather than read from env because this function is
  // deployed separately from the app and does not share its environment.
  // VERIFY THIS ID IN GOOGLE AI STUDIO before relying on a batch: product names
  // and API ids differ, a wrong id fails at request time, and upload-actions.ts
  // deliberately swallows the trigger error -- so a bad id looks like an upload
  // that succeeded and then sat in 'processing' forever.
  const model = genAI.getGenerativeModel({ model: 'gemini-3.7-flash' })
  
  const mcqPrompt = `
    Analyze this presentation and generate 5 multiple choice questions.
    Each question must stand alone: the student answering it will not have the deck in front of
    them, so never refer to the slide, deck, document, presentation, chart, or figure it came from.
    For each question, also report:
    - "page": the single page/slide number the question is drawn from.
    - "source_excerpt": the words on that page, transcribed verbatim, including words inside images.
    These two fields are stored as metadata only, for grounding later pipeline stages -- they are
    never shown to the student, so they must NOT change how you write the question text.
    Output as JSON array matching this schema:
    [
      {
        "topic": "The general topic",
        "difficulty": 3,
        "prompt": "The question text",
        "options": ["Option A", "Option B", "Option C", "Option D"],
        "answer": 0,
        "why_this_difficulty": "Why this is a 3",
        "page": 4,
        "source_excerpt": "The words on that page, transcribed verbatim"
      }
    ]
  `

  console.log(`Calling Gemini for MCQs...`)
  const mcqResponse = await model.generateContent({
    contents: [{
      role: 'user',
      parts: [
        { fileData: { fileUri, mimeType: 'application/pdf' } },
        { text: mcqPrompt }
      ]
    }],
    generationConfig: { responseMimeType: 'application/json' }
  })

  let questions: any[] = []
  try {
    questions = JSON.parse(mcqResponse.response.text())
  } catch(e) {
    console.error('Failed to parse Gemini MCQ JSON')
  }

  await heartbeatReleaseStage(release, 'glossary generation')

  // 5. Generate Concepts Glossary (Stage 1)
  const glossaryPrompt = `You are building a CONCEPT GLOSSARY from a university lecture slide deck.
A concept is something with a definition that stands on its own — independent of any particular number, company, country, or year — that a student could be asked about in a context this deck never showed. A good disqualifying test: if stating the definition requires naming a specific company, country, or year, it is a DATA POINT, not a concept.

Explicitly EXCLUDE: chart titles, exhibit captions, data points, company names, country names, and section headings.
Do not list two concepts that are near-synonyms or that would share a definition.

For each concept you DO list, give:
- "term": the concept's name, at most 5 words, taken from or clearly named in the material.
- "gloss": one line stating what it means, on its own.

Output as JSON array matching this schema:
[
  { "term": "string", "gloss": "string" }
]
`
  
  console.log(`Calling Gemini for Glossary...`)
  const glossaryResponse = await model.generateContent({
    contents: [{
      role: 'user',
      parts: [
        { fileData: { fileUri, mimeType: 'application/pdf' } },
        { text: glossaryPrompt }
      ]
    }],
    generationConfig: { responseMimeType: 'application/json' }
  })

  let concepts: any[] = []
  try {
    concepts = JSON.parse(glossaryResponse.response.text())
  } catch(e) {
    console.error('Failed to parse Gemini Glossary JSON')
  }

  await heartbeatReleaseStage(release, 'term-item generation')

  // 6. Generate Term Items (Stage 2)
  let terms: any[] = []
  if (concepts.length > 0) {
    const conceptList = concepts.map((c, i) => `${i + 1}. "${c.term}" — ${c.gloss}`).join('\n')
    const itemPrompt = `You previously helped build a concept glossary for this deck. Now write a full study item for EACH of the following concept(s):

${conceptList}

Each item must stand alone: the student answering it will not have the deck in front of them, so
the term, clue, and example_sentence must never refer to the slide, deck, document, presentation,
chart, or figure it came from.

Each item you write feeds FOUR different games at once: a crossword clue, a match-the-following pairing, a fill-in-the-blanks sentence, and a Wordle hint. For each concept:
- "term": copy verbatim from the list above.
- "clue": a definition or description of the term. It must NOT contain the term itself, or any obvious variant of it.
- "example_sentence": a sentence from or faithful to the source material that CONTAINS the term verbatim.
- "variants": other acceptable answers for the term — abbreviations, plurals, common alternate spellings. Empty array if none.
- "distractors": exactly 3 wrong-answer options. Each must be plausible but WRONG — a near miss, never a synonym of the term. Where the term has a natural head noun, SHARE it across the distractor set rather than avoiding it. Never reuse the term itself as a distractor.
- "cognitive_level": "recall", "apply", "discriminate", "deduce", or "transfer".
- "page": the single page/slide number this concept and item are drawn from.
- "source_excerpt": the words on that page, transcribed verbatim, including words inside images.

The page and source_excerpt fields above are metadata only, for grounding later pipeline stages —
they are never shown to the student, so they must NOT change how you write the term, clue, or
example_sentence.

Output as JSON array matching this schema:
[
  {
    "term": "string",
    "clue": "string",
    "example_sentence": "string",
    "variants": ["string"],
    "distractors": ["string", "string", "string"],
    "cognitive_level": "string",
    "page": 4,
    "source_excerpt": "string"
  }
]
`
    console.log(`Calling Gemini for Term Items...`)
    const itemsResponse = await model.generateContent({
      contents: [{
        role: 'user',
        parts: [
          { fileData: { fileUri, mimeType: 'application/pdf' } },
          { text: itemPrompt }
        ]
      }],
      generationConfig: { responseMimeType: 'application/json' }
    })

    try {
      terms = JSON.parse(itemsResponse.response.text())
    } catch(e) {
      console.error('Failed to parse Gemini Terms JSON')
    }
  }

  // 6a. Normalise `page` BEFORE validateQuestions sees it. questions-validate.mjs's provenance
  // check runs as soon as a `page` key exists at all, regardless of whether the value it holds is
  // usable -- so a numeric string ("4"), a non-numeric string ("Slide 4"), a float, zero, negative,
  // or an out-of-range number would otherwise reject the whole item. Coercing a usable numeric
  // string to a number and deleting anything else means the validator only ever sees a valid page
  // or no page at all -- the one shape it tolerates -- so a malformed page degrades the item to
  // NULL provenance instead of dropping it from the batch.
  for (const q of questions) {
    if (q && typeof q === 'object' && 'page' in q) {
      const normalized = normalizePage((q as any).page)
      if (normalized === undefined) delete (q as any).page
      else (q as any).page = normalized
    }
  }

  // 6b. Validate MCQs before they ever reach the DB. `passed` is shuffled and reindexed by
  // validateQuestions, so it is the array actually inserted below -- `questions` itself is not.
  // Rejects are logged with rule + quote rather than silently dropped, so a yield collapse from
  // a future prompt change is visible in the function's logs rather than discovered later as a
  // gap in the bank.
  // Cast needed because questions-validate.mjs's JSDoc types `passed` as `object[]` -- accurate
  // but too loose for property access here. This file already treats generated content as `any`
  // throughout (questions/terms/concepts above), so this matches the existing style.
  const { passed: validQuestions, rejected } = validateQuestions(questions) as {
    passed: any[]
    rejected: { index: number; rule: string; quote: string }[]
  }
  if (rejected.length > 0) {
    console.warn(`Rejected ${rejected.length} of ${questions.length} MCQs before insert:`)
    for (const r of rejected) console.warn(`  [${r.index}] ${r.rule}: ${r.quote}`)
  }

  // 7. Insert into Database (content_items)
  console.log(`Inserting ${validQuestions.length} MCQs and ${terms.length} Terms into DB...`)

  await heartbeatReleaseStage(release, 'source-content commit')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // A worker can be superseded after the last stage heartbeat and before this source batch
    // begins. Check ownership through this transaction before inserting any candidate rows, so a
    // stale worker cannot mix material into a release claimed by its replacement.
    if (release && !(await releaseLeaseStillHeld(client, release))) {
      throw new Error('release generation lease was superseded before source content commit')
    }

    // Provenance (page, source_excerpt) is what lets the crossword clue minter ground a clue in
    // source text and the difficulty calibrator run at all -- both skip items with no
    // source_excerpt (docs/architecture/generator-spec.md). The model is prompted for both above,
    // but this path has no structured-output schema enforcing the shape (unlike
    // scripts/generate-questions.mjs's generateJSON), so a missing or malformed value falls back to
    // NULL rather than fail the item. That fallback is not unconditional, though: `page` is
    // re-normalised here (on top of the pre-validation pass above) with the same range check --
    // `Number.isInteger` alone would admit 0/negatives and let a value too large for `page int`
    // reach Postgres, which throws 22003 and rolls back this entire batch (MCQs and terms both) via
    // the catch below. A single malformed item degrades to NULL provenance; it does not take the
    // batch down.
    for (const q of validQuestions) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      const page = normalizePage(q.page) ?? null
      const sourceExcerpt = typeof q.source_excerpt === 'string' && q.source_excerpt.trim() ? q.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, stem, options, answer, page, source_excerpt, content_release_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
        [contentId, sourceId, source.subject, 'mcq', q.prompt, JSON.stringify(q.options), q.answer.toString(), page, sourceExcerpt, release?.releaseId ?? null]
      )
    }

    for (const t of terms) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      const page = normalizePage(t.page) ?? null
      const sourceExcerpt = typeof t.source_excerpt === 'string' && t.source_excerpt.trim() ? t.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, term, clue, example_sentence, variants, distractors, cognitive_level, page, source_excerpt, content_release_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())`,
        [contentId, sourceId, source.subject, 'term_definition', t.term, t.clue, t.example_sentence, JSON.stringify(t.variants || []), JSON.stringify(t.distractors || []), t.cognitive_level, page, sourceExcerpt, release?.releaseId ?? null]
      )
    }

    // 8. Update source status
    if (!release) {
      await client.query(
        `UPDATE sources SET status = 'ready' WHERE id = $1`,
        [sourceId]
      )
    }
    
    await client.query('COMMIT')
    console.log(`Source ${sourceId} processing complete!`)
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }

  // Deliberately no /boards self-trigger. Uploads add candidates to the course library; only
  // POST /releases/generate, bound to a fresh immutable selected-source manifest, may build a
  // release's game material.
}

// ============================================================================================
// POST /boards implementation -- increment 5 ("Orchestration" / "Crossword" / "Connections" in
// docs/../i-want-all-the-quizzical-quill.md). buildBoards is exported so a throwaway dry-run
// script can import it directly to prove this module's import graph resolves and bundles without
// needing a deployed function -- see spike-data/ for that script.
// ============================================================================================

type StageReport = { ok: boolean; report: Record<string, unknown> }

/**
 * Runs whichever stage(s) `stage` selects, then writes the combined outcome to
 * sources.games_status/games_built_at/games_report -- guarded by `and games_lease_id = $leaseId`
 * so a superseded lease's write affects zero rows instead of clobbering a newer run.
 *
 * `leaseId` may be null in `dryRun` mode (see below), in which case NO status write happens at
 * all -- dry mode proves the read/compute path works without ever touching sources' games_* columns.
 */
export async function buildBoards(
  sourceId: string,
  leaseId: string | null,
  stage: 'crossword' | 'connections' | 'both',
  opts: { dryRun?: boolean } = {}
): Promise<{ gamesStatus: string; report: Record<string, unknown> }> {
  const dryRun = opts.dryRun ?? false
  console.log(`Starting board building for source: ${sourceId} (stage=${stage}${dryRun ? ', DRY RUN' : ''})`)

  const results: { crossword?: StageReport; connections?: StageReport } = {}

  if (stage === 'crossword' || stage === 'both') {
    try {
      results.crossword = await buildCrosswordStage(sourceId, leaseId, { dryRun })
    } catch (err) {
      results.crossword = { ok: false, report: { status: 'failed', error: String((err as Error)?.message ?? err) } }
    }
  }
  if (stage === 'connections' || stage === 'both') {
    try {
      results.connections = await buildConnectionsStage(sourceId, leaseId, { dryRun })
    } catch (err) {
      results.connections = { ok: false, report: { status: 'failed', error: String((err as Error)?.message ?? err) } }
    }
  }

  // MED (:501-503): 'ready' must mean the crossword board committed -- Connections only ever
  // proposes DRAFT groups (buildConnectionsStage below); turning them into a playable board is a
  // separate human selection step the review queue performs, so a successful Connections stage must
  // never be sufficient for 'ready' on its own. A `stage: 'connections'` run in particular used to
  // report 'ready' whenever its one attempted stage succeeded, even though the crossword (the only
  // stage that can make the tile playable) was never touched this run -- that is the exact bug the
  // review flagged: a healthy-looking run while the Connections tile still 409s for students.
  // Everything else (crossword-only runs, and `both` runs where crossword fails) keeps its prior
  // ready/partial/failed mapping unchanged.
  const crosswordAttempted = stage === 'crossword' || stage === 'both'
  const connectionsAttempted = stage === 'connections' || stage === 'both'
  const crosswordCommitted = results.crossword?.ok === true
  const connectionsOk = results.connections?.ok === true
  // FIX 3: a crossword stage reporting 'pending-pool' (not enough distinct decks yet -- see the
  // 'pending-pool' branch above) refused cleanly; it did not fail, and it must not be treated as an
  // attempted-and-failed crossword stage for this derivation. Folded into the same branch as
  // `!crosswordAttempted` below so a pending pool never forces 'partial'/'failed' on its own -- the
  // aggregate falls back to whatever Connections did, exactly as if crossword had not run at all.
  const crosswordPendingPool = results.crossword?.report?.status === 'pending-pool'
  const gamesStatus: 'ready' | 'partial' | 'failed' =
    !crosswordAttempted || crosswordPendingPool
      ? (connectionsOk ? 'partial' : 'failed')
      : crosswordCommitted && (!connectionsAttempted || connectionsOk)
        ? 'ready'
        : crosswordCommitted || connectionsOk
          ? 'partial'
          : 'failed'

  const report = {
    stage,
    crossword: results.crossword?.report ?? null,
    connections: results.connections?.report ?? null,
  }

  if (!dryRun && leaseId) {
    const write = await pool.query(
      `update sources set games_status = $3, games_built_at = now(), games_report = $4
        where id = $1 and games_lease_id = $2`,
      [sourceId, leaseId, gamesStatus, JSON.stringify(report)]
    )
    // LOW (:519): same rowCount-null hazard as the claim check above.
    if ((write.rowCount ?? 0) === 0) {
      console.warn(`Board building for ${sourceId} finished (${gamesStatus}) but lease ${leaseId} was superseded -- status write skipped.`)
    }
  }

  console.log(`Board building for ${sourceId} complete: ${gamesStatus}`)
  return { gamesStatus, report }
}

/** Kept cells -> owning-entry-ordinals, expanded along each entry's fragment, so a "zero crossings"
 *  count (an entry sharing no cell with any other kept entry) can be reported without re-deriving
 *  placement geometry -- purely a report metric, never used to decide what gets written. */
function countZeroCrossingEntries(entries: { fragment: string; x: number; y: number; direction: string; ordinal: number }[]): number {
  const owners = new Map<string, Set<number>>()
  for (const e of entries) {
    for (let i = 0; i < e.fragment.length; i++) {
      const cx = e.direction === 'H' ? e.x + i : e.x
      const cy = e.direction === 'H' ? e.y : e.y + i
      const key = `${cx},${cy}`
      if (!owners.has(key)) owners.set(key, new Set())
      owners.get(key)!.add(e.ordinal)
    }
  }
  let zeroCrossings = 0
  for (const e of entries) {
    let crosses = false
    for (let i = 0; i < e.fragment.length; i++) {
      const cx = e.direction === 'H' ? e.x + i : e.x
      const cy = e.direction === 'H' ? e.y : e.y + i
      if ((owners.get(`${cx},${cy}`)?.size ?? 0) > 1) { crosses = true; break }
    }
    if (!crosses) zeroCrossings++
  }
  return zeroCrossings
}

/**
 * HIGH 2 fix: the top-level claim in POST /boards guards `sources.games_status` only at the START
 * of a run. A worker doing 28 sequential mint calls under Gemini rate limits can still be mid-run
 * past the 15-minute staleness window that lets a retry take a new lease -- at that point a second
 * worker can claim the row and commit a live board while the first worker is still writing. Without
 * re-checking the lease immediately before a board commit, the slow worker's later commit would
 * retire the fresh worker's board/groups and install its own stale ones, all while games_report
 * (written after buildCrosswordStage/buildConnectionsStage return) describes the fresh worker's run.
 * Called as the first statement inside each commit transaction, right after BEGIN. `leaseId == null`
 * (the `dryRun` caller in spike-data/dry-run-boards.mjs) always passes -- dry mode never reaches a
 * commit path, so there is nothing to protect there.
 */
async function leaseStillHeld(dbClient: import('pg').PoolClient, sourceId: string, leaseId: string | null): Promise<boolean> {
  if (leaseId == null) return true
  const { rowCount } = await dbClient.query(`select 1 from sources where id = $1 and games_lease_id = $2`, [sourceId, leaseId])
  return (rowCount ?? 0) > 0
}

// Deterministic per-subject seed for partitionIntoBoards -- docs/architecture/pooled-crossword-
// boards.md work package 5's "seed must be stable across runs" requirement. sha256 rather than a
// cheap string hash for the same reason computeBoardId (crossword-plan.mjs) uses it: no accidental
// collision analysis needed, and it is already the project's convention for "turn a string into a
// number deterministically". Takes the first 8 hex chars (32 bits) -- partitionIntoBoards' seededRng
// only ever does `s * 1103515245 + 12345` on it, so more bits would buy nothing.
function seedFromSubject(subject: string): number {
  return parseInt(createHash('sha256').update(subject).digest('hex').slice(0, 8), 16)
}

/**
 * Pooled crossword boards -- docs/architecture/pooled-crossword-boards.md, work package 5. The
 * trigger stays per-upload (POST /process fires once per source), but the WORK is subject-wide:
 * candidates are drawn from every approved, page-bearing term_definition row in the triggering
 * source's subject, partitioned into as many boards as scripts/lib/crossword-pool.mjs's caps allow,
 * and each board runs through the SAME placement/collision/clue pipeline buildCrosswordStage always
 * used -- unchanged, just run once per composed board instead of once for the whole function. This
 * mirrors how buildConnectionsStage already proposes from the whole subject rather than one source,
 * and is idempotent the same way: an unchanged candidate pool + the same seed always composes the
 * same boards, which hash to the same ids, so a re-run of an unchanged subject reports 'unchanged'
 * for every board rather than reshuffling anything.
 */
async function buildCrosswordStage(sourceId: string, leaseId: string | null, opts: { dryRun?: boolean } = {}): Promise<StageReport> {
  const dryRun = opts.dryRun ?? false

  // 1. Resolve the subject the triggering source belongs to, and the course that owns it.
  // course_id rides along on the same row db/027 already added it to -- never re-derived from
  // `subject`, which db/027/db/030's own headers document as a lossy, collision-prone key (the
  // sanitised join code, not a real course reference).
  const { rows: sourceRows } = await pool.query(`select subject, course_id from sources where id = $1`, [sourceId])
  if (sourceRows.length === 0) {
    return { ok: false, report: { status: 'failed', reason: `source ${sourceId} not found` } }
  }
  const subject: string = sourceRows[0].subject
  const courseId: string | null = sourceRows[0].course_id
  // A source with no course_id (CLI-authored / pre-pilot content, per db/027's "NULLABLE,
  // DELIBERATELY") has no course to scope a pooled board to. db/030 added crossword_boards.
  // course_id so serving can filter on it -- a board inserted with course_id NULL would silently
  // become invisible to every student the moment that filter ships. Refuse loudly here, before any
  // composition or clue-minting work, rather than let that happen.
  if (courseId == null) {
    return {
      ok: false,
      report: {
        status: 'failed',
        reason: `source ${sourceId} (subject "${subject}") has no course_id -- refusing to build a crossword board with no course to scope it to; inserting with course_id NULL would make it invisible once serving filters on it (db/030)`,
      },
    }
  }

  // 2. Candidates are COURSE-WIDE, not source-scoped, and narrowed to APPROVED items --
  // DECISIONS.md "Pooled boards are authored from APPROVED items only, 18 Aug 2026", which departs
  // from the source-scoped stage above (retired_at is null only, gated at serve time instead) on
  // purpose: a pooled board's blast radius on one bad item is the whole board, not one deck's worth.
  // `page is not null` is also required here, up front, rather than left to mintClues' provenance
  // precheck -- a candidate this query admits should never need that precheck to fire.
  // Scoped via a join to `sources` on course_id, with the same null-course_id fallback to `subject`
  // buildConnectionsStage's candidate query already uses (below) -- never plain `subject = $1`,
  // which upload-actions.ts's join-code sanitisation can collapse across two distinct courses (see
  // db/030's header) and would otherwise let this query pull another course's approved items into a
  // board this run then stamps with THIS course's id.
  const { rows } = await pool.query(
    `select ci.id, ci.term, ci.clue, ci.page, ci.subject, ci.source_id
       from content_items ci
       join sources s on s.id = ci.source_id
      where ci.kind = 'term_definition' and ci.retired_at is null
        and ci.reviewed_at is not null and ci.page is not null
        and (s.course_id = $1 or (s.course_id is null and ci.subject = $2))
      order by ci.id`,
    [courseId, subject]
  )
  if (rows.length === 0) {
    // Same bucket as the FIX 3 refusal below, and reached EARLIER in a course's life than that one
    // is: on the very first upload, content generation has produced terms but the instructor has not
    // approved any yet, so an approval-gated query legitimately returns nothing. Calling that
    // 'failed' would show a broken-looking crossword on day one of the pilot for a pipeline behaving
    // exactly as designed. The distinction that matters to the instructor is "nothing to build from
    // YET" versus "something went wrong", and this is the former.
    return {
      ok: false,
      report: {
        status: 'pending-pool',
        reason: `no approved, page-bearing term_definition rows for subject "${subject}" yet -- approve some terms, and check they carry a page (scripts/backfill-provenance.mjs)`,
      },
    }
  }
  const rowsById = new Map<string, any>(rows.map((r: any) => [r.id, r]))

  // 3. Composition -- pure, deterministic (see seedFromSubject above). Zero boards is an EXPECTED
  // outcome early in a course (crossword-pool.mjs's own header: "refuse, never throw"), not a crash.
  const candidates = rows.map((r: any) => ({ contentItemId: r.id, term: r.term, sourceId: r.source_id }))
  const seed = seedFromSubject(subject)

  // FIX B (docs/architecture/pooled-crossword-boards.md §6.1(b)): rebuilds are INCREMENTAL, not
  // destructive. Board ids derive from their item set, so before this every pool change recomposed
  // everything -- the 18 Aug run retired two perfectly valid boards and minted two replacements. In
  // a live course that means an instructor uploading a deck mid-week replaces every crossword in the
  // course, and any student mid-board loses their place on the next refresh.
  //
  // So: classify what is already live FIRST. A board whose every entry is still live, approved and
  // page-bearing is RETAINED untouched -- same id, not retired, not rewritten -- and only the
  // remaining terms compose additional boards. Retained boards are passed to partitionIntoBoards as
  // `preplacedBoards` so their terms count as already-used, which is what keeps the <=20% repeat rule
  // true across the WHOLE served set rather than only within this run's new boards.
  //
  // Read outside the transaction, like the composition itself; the lease re-check after BEGIN is what
  // guards against a concurrent worker, and the retire statements below re-filter on `retired_at is
  // null` so a board retired underneath us is not double-retired.
  //
  // Scoped on cb.course_id, not cb.subject -- crossword_boards has carried course_id directly since
  // db/030, so this reads it off the board row itself rather than the collision-prone subject
  // string. The `course_id is null` fallback covers a pre-030 board that hasn't been touched (and
  // therefore re-course_id'd) by this function since the backfill.
  const { rows: liveBoardRows } = await pool.query(
    `select cb.id, array_agg(ce.content_item_id) as item_ids, count(ce.*)::int as entry_count
       from crossword_boards cb
       join crossword_entries ce on ce.board_id = cb.id
      where (cb.course_id = $1 or (cb.course_id is null and cb.subject = $2)) and cb.scope = 'subject' and cb.retired_at is null
      group by cb.id`,
    [courseId, subject]
  )
  const candidateIds = new Set<string>(candidates.map((c: any) => c.contentItemId))
  const { retained, invalid } = classifyLiveBoards(liveBoardRows, candidateIds)
  const retainedIds = retained.map((b: any) => b.id)
  const invalidIds = invalid.map((b: any) => b.id)
  const candidateById = new Map<string, any>(candidates.map((c: any) => [c.contentItemId, c]))
  const preplacedBoards = retained.map((b: any) => b.item_ids.map((id: string) => candidateById.get(id)))

  const { boards: composedBoards, refusals } = partitionIntoBoards(candidates, { seed, preplacedBoards })

  // Retaining every live board and composing nothing new is a SUCCESS, not a refusal: the served set
  // is already everything the pool supports. Returning the refusal path here would report
  // 'pending-pool' on a course whose crossword is working perfectly, and re-mint clues for boards
  // that already exist.
  if (composedBoards.length === 0 && retained.length > 0) {
    return {
      ok: true,
      report: {
        status: 'unchanged',
        subject,
        boardsRetained: retained.length,
        retainedBoardIds: retainedIds,
        boardsLive: retained.length,
        reason: refusals[0]?.message ?? 'every live board is still valid and the remaining pool supports no further board',
        refusals,
      },
    }
  }

  if (composedBoards.length === 0) {
    const reason = refusals[0]?.message ?? 'partitionIntoBoards composed zero boards'
    // FIX 3: a named refusal here (typically 'insufficient-distinct-sources', MIN_DISTINCT_SOURCES =
    // 4 in crossword-pool.mjs) is the EXPECTED state for the first weeks of the pilot -- the pool
    // starts at one deck and grows weekly, so "not deep enough yet" is normal, not a crash. Reporting
    // 'failed' here made every early upload look broken (games_status could never be 'ready', and the
    // instructor saw consecutive failed-looking runs with no way to tell "wait for more content" from
    // a real error). 'pending-pool' keeps `reason` as the refusal's human-readable message ("needs 4
    // decks, has 2") and is read by the aggregate status logic below, which must not let a pending
    // pool force 'partial'/'failed' on its own.
    return { ok: false, report: { status: 'pending-pool', reason, refusals } }
  }

  // 5. Run the existing per-board pipeline, unchanged, once per composed board. A board that fails
  // its own placement or clue-mint gate is skipped and recorded -- it must never abort the others.
  const skipped: { boardIndex: number; reason: string; [k: string]: unknown }[] = []
  const prepared: {
    board: any; entries: any[]; composedCandidateIds: string[];
    meta: {
      totalResolved: number; kept: number; excludedByReason: Record<string, number>; zeroCrossingCount: number;
      width: number; height: number; mintSkipped?: boolean;
    };
  }[] = []
  const dryRunPerBoard: { boardIndex: number; sizeComposed: number; resolvedEntries: number; collisions: number; excluded: number }[] = []

  const client = dryRun ? null : createClient('gemini', { model: process.env.GEMINI_MODEL })

  for (let i = 0; i < composedBoards.length; i++) {
    const composed = composedBoards[i]
    const composedCandidateIds = composed.map((c: any) => c.contentItemId)
    const boardRowsInput = composed.map((c: any) => rowsById.get(c.contentItemId))

    // FIX 2: idempotency check BEFORE minting. mintClues is one sequential Gemini call per entry (up
    // to BOARD_SIZE calls per board), and POST /boards is self-triggered after EVERY upload, so a
    // no-op re-run (subject pool unchanged since the last successful build) used to pay the full mint
    // bill before the 'unchanged' fast path (further down, at commit time) ever got a chance to fire
    // -- eight sources rebuilt in one burst on 18 Aug is ~320 wasted model calls at ~9 boards x 20
    // sessions. boardId is item-set-derived, not layout-derived (boardRowsFor/computeBoardId), so the
    // id a previous run WOULD have produced if every entry in this composed board survived
    // clue-minting can be computed straight from the composed candidate set, with no plan and no mint.
    // If a live row already exists at that id, this composed board is byte-identical to one already
    // committed, and minting it again would just reproduce the same clues at Gemini's expense.
    // Honesty check: this only short-circuits the ZERO-ATTRITION case. A board whose previous commit
    // lost entries to mint failures committed under the KEPT set's id, not the full composed set's --
    // a different id -- so it will not match here and will still mint below, same as before this fix.
    // That is fine: the zero-attrition case is the repeated no-op re-trigger this fix targets, not the
    // rarer partial-attrition one.
    if (!dryRun) {
      const { board: prospective } = boardRowsFor({
        sourceId: null, subject, scope: 'subject', width: 0, height: 0, resolvedEntries: composed,
      })
      const { rows: liveMatch } = await pool.query(
        `select cb.width, cb.height, count(ce.*)::int as entry_count
           from crossword_boards cb
           join crossword_entries ce on ce.board_id = cb.id
          where cb.id = $1 and cb.retired_at is null
          group by cb.id`,
        [prospective.id]
      )
      if (liveMatch.length > 0) {
        prepared.push({
          board: { ...prospective, width: liveMatch[0].width, height: liveMatch[0].height },
          entries: [], // unused -- the commit loop's exact-id-match branch never inserts
          composedCandidateIds,
          meta: {
            totalResolved: composed.length, kept: liveMatch[0].entry_count, excludedByReason: {},
            zeroCrossingCount: 0, width: liveMatch[0].width, height: liveMatch[0].height, mintSkipped: true,
          },
        })
        continue
      }
    }

    // Typed `any` -- same posture as this file's other cast-for-property-access on generated
    // questions/terms/concepts (see the source-scoped stage this replaces for the fuller rationale).
    let plan: any
    try {
      plan = buildPlacementPlan({ rows: boardRowsInput, log: () => {} })
    } catch (err) {
      skipped.push({ boardIndex: i, reason: `buildPlacementPlan: ${(err as Error).message}` })
      continue
    }

    // Headless -- there is no human to hand an unresolved collision to, so this ALWAYS auto-resolves
    // (unlike the CLI, where --auto-resolve is opt-in and default off). See DECISIONS.md 17 Aug 2026.
    autoResolveCollisions(plan, { log: () => {} })
    assignOrdinals(plan.resolvedEntries)

    if (dryRun) {
      // Dry mode stops here, deliberately, for every board -- before mintClues (a model call) and
      // before any write, exactly as the source-scoped stage always stopped. spike-data/dry-run-
      // boards.mjs depends on this staying true.
      dryRunPerBoard.push({
        boardIndex: i, sizeComposed: composed.length,
        resolvedEntries: plan.resolvedEntries.length, collisions: plan.collisions.length, excluded: plan.excluded.length,
      })
      continue
    }

    await mintClues({
      entries: plan.resolvedEntries,
      rowsById,
      rowFragsById: plan.rowFragsById,
      generateJSON: (args: any) => client!.generateJSON(args),
      reviewedEntryByItemId: new Map(),
      log: () => {},
    })

    // Relaxed headless commit gate: a not-ok entry is dropped to `excluded` (reason
    // 'clue-mint-failed') and the remainder commits if at least 6 entries survive -- same threshold
    // and same reasoning as the source-scoped stage, just per composed board now.
    const kept: typeof plan.resolvedEntries = []
    for (const e of plan.resolvedEntries) {
      if (e.clueStatus === 'ok') {
        kept.push(e)
      } else {
        plan.excluded.push({
          contentItemId: e.contentItemId, term: e.term, fragment: e.fragment, x: e.x, y: e.y, direction: e.direction,
          reason: 'clue-mint-failed',
          detail: `clueStatus was "${e.clueStatus}" (${e.clueReason}) -- headless run, no human to fix it, so dropped rather than blocking the whole board.`,
        })
      }
    }

    const excludedByReason: Record<string, number> = {}
    for (const ex of plan.excluded) excludedByReason[ex.reason] = (excludedByReason[ex.reason] ?? 0) + 1

    if (kept.length < 6) {
      skipped.push({
        boardIndex: i, reason: `only ${kept.length} entr(y/ies) survived clue-minting, need >= 6`,
        totalResolved: plan.resolvedEntries.length, kept: kept.length, excludedByReason,
      })
      continue
    }

    const zeroCrossingCount = countZeroCrossingEntries(kept)
    const { board, entries: boardEntries } = boardRowsFor({
      sourceId: null, subject, scope: 'subject', width: plan.width, height: plan.height, resolvedEntries: kept,
    })
    prepared.push({
      board, entries: boardEntries, composedCandidateIds,
      meta: { totalResolved: plan.resolvedEntries.length, kept: kept.length, excludedByReason, zeroCrossingCount, width: plan.width, height: plan.height },
    })
  }

  if (dryRun) {
    return {
      ok: dryRunPerBoard.some((b) => b.resolvedEntries >= 6),
      report: { status: 'dry-run', subject, boardCount: composedBoards.length, perBoard: dryRunPerBoard, skipped, refusals },
    }
  }

  if (prepared.length === 0) {
    return {
      ok: false,
      report: {
        status: 'failed', reason: 'every composed board failed its placement/clue-mint gate',
        subject, boardCount: composedBoards.length, skipped, refusals,
      },
    }
  }

  // 6. Commit -- one transaction, the same lease re-check as before, right after BEGIN (leaseStillHeld's
  // own doc comment above explains why this must be re-checked immediately before writing).
  let perBoardCommit: any[] = []
  let retiredSubjectBoardIds: string[] = []
  let retiredSourceScopedBoardIds: string[] = []
  const liveIds = new Set<string>()

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    if (!(await leaseStillHeld(dbClient, sourceId, leaseId))) {
      await dbClient.query('ROLLBACK')
      return { ok: false, report: { status: 'failed', reason: 'lease superseded before commit -- a newer worker claimed this source' } }
    }

    // Currently-live pooled boards for this course, with their entry item-id sets -- used both by
    // the per-board downgrade guard below and, after the loop, to know which siblings the newly
    // composed set supersedes. Same cb.course_id-with-subject-fallback scoping as liveBoardRows
    // above -- re-read inside the transaction rather than reused, same as before this fix, since a
    // concurrent worker could have changed the live set between the pre-transaction read and BEGIN.
    const { rows: liveSubjectBoards } = await dbClient.query(
      `select cb.id, array_agg(ce.content_item_id) as item_ids, count(ce.*)::int as entry_count
         from crossword_boards cb
         join crossword_entries ce on ce.board_id = cb.id
        where (cb.course_id = $1 or (cb.course_id is null and cb.subject = $2)) and cb.scope = 'subject' and cb.retired_at is null
        group by cb.id`,
      [courseId, subject]
    )

    // FIX 1: absolute retention floor, alongside the per-board containment/downgrade guard below.
    // That guard only fires when a newly composed board's full candidate set is a SUPERSET of a live
    // board's exact entries -- true only when the candidate pool is unchanged. On a real upload the
    // pool grows and partitionIntoBoards reshuffles which decks land on which board, so containment
    // is false for essentially every live board even when nothing is wrong: the per-board guard is
    // dead exactly when it is needed (e.g. two live 20-entry boards; an upload adds terms; a Gemini
    // 429 burst during minting leaves the new boards at 7/6/6 kept entries -- each clears the >= 6
    // floor and would otherwise retire two rich boards for three threadbare ones). This is a coarser,
    // subject-wide circuit breaker: compare TOTAL kept entries this run is prepared to commit against
    // TOTAL entries currently live for the subject, deliberately board-count-agnostic (2 boards
    // legitimately becoming 3 must not trip this). shouldRetainLiveBoards/RETENTION_FLOOR are pure
    // and unit-tested directly in tests/crossword-pool.test.ts.
    // Retained boards count toward `incomingTotal`: they ARE part of what this run leaves live, and
    // omitting them would make an incremental rebuild (retain 2, add 1) look like a catastrophic
    // shrink and trip the circuit breaker on a run that grows the served set.
    const retainedTotal = retained.reduce((sum: number, l: any) => sum + l.entry_count, 0)
    const incomingTotal = prepared.reduce((sum, p) => sum + p.meta.kept, 0) + retainedTotal
    const liveTotal = liveSubjectBoards.reduce((sum: number, l: any) => sum + l.entry_count, 0)
    if (shouldRetainLiveBoards(incomingTotal, liveTotal)) {
      await dbClient.query('ROLLBACK')
      return {
        ok: true,
        report: {
          status: 'retained-existing-boards',
          subject,
          reason: `this run's composed boards would total ${incomingTotal} entries across ` +
            `${prepared.length} board(s), versus ${liveTotal} currently live across ` +
            `${liveSubjectBoards.length} board(s) -- below the ${Math.round(RETENTION_FLOOR * 100)}% ` +
            `retention floor, so the live boards were kept unchanged instead of being retired.`,
          incomingTotal, liveTotal, retentionFloor: RETENTION_FLOOR,
          boardsComposed: composedBoards.length, boardsSkipped: skipped, refusals,
        },
      }
    }

    for (let i = 0; i < prepared.length; i++) {
      const { board, entries: boardEntries, composedCandidateIds, meta } = prepared[i]
      const boardId: string = board.id

      // Never update an existing board in place (boardId is item-set-derived, not layout-derived --
      // see the plan's "Board rewrites must not rebind positions in place"). Same as the source-
      // scoped stage: an exact item-set match leaves positions alone.
      const existing = await dbClient.query(`select id, retired_at from crossword_boards where id = $1`, [boardId])
      if (existing.rows.length > 0 && existing.rows[0].retired_at === null) {
        liveIds.add(boardId)
        perBoardCommit.push({ boardIndex: i, boardId, status: 'unchanged', ...meta })
        continue
      }
      if (existing.rows.length > 0 && existing.rows[0].retired_at !== null) {
        // Same item set recomputed to a board that is retired, not live -- un-retire it rather than
        // report 'unchanged' while nothing is actually live (the MED fix the source-scoped stage
        // already carries). Also stamps course_id -- a board that predates this fix (or db/030's own
        // backfill) can come back from retirement still NULL otherwise, which is exactly the state
        // that makes a board invisible once serving filters on course_id.
        await dbClient.query(`update crossword_boards set retired_at = null, retired_reason = null, course_id = $2 where id = $1`, [boardId, courseId])
        liveIds.add(boardId)
        perBoardCommit.push({ boardIndex: i, boardId, status: 'restored', ...meta })
        continue
      }

      // Downgrade guard, adapted from the source-scoped stage's "a transient mint failure can produce
      // fewer entries than a previous run" protection. There is no persisted per-board "slot" id to
      // compare against directly (a subject can carry many live boards, unlike one source/one board),
      // so this matches by CONTENT instead: composition is deterministic for an unchanged candidate
      // pool, so composed board i's full candidate id set is stable across runs -- only clue-mint
      // attrition varies which subset survives to `kept`. A currently-live board whose entire entry
      // set is contained in this board's full composed candidate set is, with high confidence, the
      // same board from an earlier, higher-yield run (the 20%-repeat cap bounds how much two DIFFERENT
      // composed boards can overlap, so a false match here is unlikely, not impossible). If that
      // earlier run kept more entries, keep it live rather than replace it with a thinner board.
      const fullSet = new Set(composedCandidateIds)
      const downgrade = liveSubjectBoards.find((l: any) =>
        l.item_ids.every((id: string) => fullSet.has(id)) && l.entry_count > meta.kept
      )
      if (downgrade) {
        liveIds.add(downgrade.id)
        perBoardCommit.push({
          boardIndex: i, status: 'kept-existing-better',
          existingBoardId: downgrade.id, existingEntryCount: downgrade.entry_count,
          attemptedBoardId: boardId, attemptedEntryCount: meta.kept, ...meta,
        })
        continue
      }

      // course_id is the outer-scope value resolved (and refused-if-null) in step 1 above -- never
      // re-derived from `board.subject`, which is a source-scoped lossy string, not a course
      // reference.
      await dbClient.query(
        `insert into crossword_boards (id, subject, source_id, width, height, scope, course_id) values ($1, $2, $3, $4, $5, $6, $7)`,
        [board.id, board.subject, board.sourceId, board.width, board.height, board.scope, courseId]
      )
      for (const e of boardEntries) {
        await dbClient.query(
          `insert into crossword_entries (board_id, content_item_id, fragment, x, y, direction, ordinal, clue)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [boardId, e.contentItemId, e.fragment, e.x, e.y, e.direction, e.ordinal, e.clue]
        )
      }
      liveIds.add(boardId)
      perBoardCommit.push({ boardIndex: i, boardId, status: 'committed', ...meta })
    }

    // Retire subject-scoped boards the newly composed set no longer includes -- the pooled analog of
    // the old "item set changed -> retire whatever was previously live for this source" step, scoped
    // to (subject, scope='subject') rather than a single source_id since a subject can now carry many
    // live boards at once.
    // Retained boards are part of the final live set and must NEVER appear in the retire sweep below
    // -- that sweep retires every subject board not in `finalIds`, so omitting a retained id here
    // would retire the very boards FIX B exists to preserve.
    for (const id of retainedIds) liveIds.add(id)

    // Boards classified INVALID (an entry has been retired or un-approved since the board was built)
    // are retired explicitly, and as 'member-retired' rather than 'superseded': the board did not
    // lose a contest with a newer one, a member went away underneath it. `retired_reason` is a
    // growable allowlist precisely so the paper's methods section can group by it, so the distinction
    // is worth keeping accurate rather than collapsing everything into 'superseded'.
    if (invalidIds.length > 0) {
      await dbClient.query(
        `update crossword_boards set retired_at = now(), retired_reason = 'member-retired'
          where id = any($1) and retired_at is null`,
        [invalidIds]
      )
    }

    const finalIds = [...liveIds]
    // Course-scoped, not subject-scoped -- this sweep retires every OTHER live 'subject' board for
    // the course, and a bare `subject = $1` here is exactly the bug this fix closes: two distinct
    // courses whose join codes sanitise to the same subject string would retire each other's live
    // boards on every rebuild. Same course_id-with-subject-fallback predicate as liveBoardRows above.
    const { rows: retiredSubjectRows } = await dbClient.query(
      `update crossword_boards set retired_at = now(), retired_reason = 'superseded'
        where (course_id = $1 or (course_id is null and subject = $2)) and scope = 'subject' and retired_at is null and id <> all($3)
        returning id`,
      [courseId, subject, finalIds]
    )
    retiredSubjectBoardIds = retiredSubjectRows.map((r: any) => r.id)

    // Replacement step, ordered deliberately AFTER the above: only once at least one pooled board is
    // actually live for the subject do the legacy per-source boards get retired. Retiring them first,
    // or unconditionally, could dark the crossword entirely if this run somehow ends with zero live
    // pooled boards -- the exact failure this whole package exists to fix.
    if (liveIds.size > 0) {
      // Same course-scoping as the sweep above -- a course-blind `subject = $1` here would retire
      // another course's legacy per-source boards the moment their sanitised subject collides with
      // this one's.
      const { rows: retiredSourceRows } = await dbClient.query(
        `update crossword_boards set retired_at = now(), retired_reason = 'superseded'
          where (course_id = $1 or (course_id is null and subject = $2)) and scope = 'source' and retired_at is null
          returning id`,
        [courseId, subject]
      )
      retiredSourceScopedBoardIds = retiredSourceRows.map((r: any) => r.id)
    }

    await dbClient.query('COMMIT')
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }

  return {
    ok: liveIds.size > 0,
    report: {
      status: liveIds.size > 0 ? 'committed' : 'failed',
      subject,
      boardsComposed: composedBoards.length,
      boardsLive: liveIds.size,
      // FIX B bookkeeping: retained/added/retired are reported separately so an instructor (and the
      // next reader of games_report) can tell "added one board for the new deck, left the other two
      // alone" from "rebuilt everything", which the old report could not express.
      boardsRetained: retained.length,
      retainedBoardIds: retainedIds,
      boardsRetiredInvalid: invalidIds.length,
      retiredInvalidBoardIds: invalidIds,
      perBoard: perBoardCommit,
      boardsSkipped: skipped,
      refusals,
      retiredSubjectBoardIds,
      retiredSourceScopedBoardIds,
    },
  }
}

function classifyRejectionProblem(p: string): string {
  if (/is not a valid index/.test(p)) return 'invalid-index'
  if (/expected exactly 4/.test(p)) return 'not-four-distinct-members'
  if (/whole-word substring/.test(p)) return 'not-mutually-exclusive'
  if (/appears in ".*"'s clue/.test(p)) return 'parent-child-in-clue'
  if (/normalise to the same term key/.test(p)) return 'near-duplicate'
  if (/expected at most 6/.test(p)) return 'label-too-long'
  if (/is itself one of the group's member terms/.test(p)) return 'label-repeats-member'
  if (/has no label/.test(p)) return 'no-label'
  if (/relation_type/.test(p)) return 'bad-relation-type'
  if (/"member_indices" is not an array/.test(p)) return 'malformed-member-indices'
  return 'other'
}

async function buildConnectionsStage(
  sourceId: string,
  leaseId: string | null,
  opts: { dryRun?: boolean; release?: ReleaseGenerationContext } = {}
): Promise<StageReport> {
  const dryRun = opts.dryRun ?? false
  const release = opts.release

  const { rows: sourceRows } = await pool.query(`select subject, course_id from sources where id = $1`, [sourceId])
  if (sourceRows.length === 0) {
    return { ok: false, report: { status: 'failed', reason: `source ${sourceId} not found` } }
  }
  const subject: string = sourceRows[0].subject
  const courseId: string | null = sourceRows[0].course_id
  if (release && (String(courseId) !== release.courseId || !release.selectedSourceIds.includes(sourceId))) {
    return { ok: false, report: { status: 'failed', reason: 'source is outside the immutable release manifest' } }
  }

  // Course-scoped, not source-scoped -- mirrors scripts/propose-connections-groups.mjs:78-101
  // exactly, including the null-course_id fallback to `subject` for CLI-authored rows (db/027).
  const { rows: candidateRows } = release
    ? await pool.query(
        `select ci.id, ci.term, ci.clue
           from content_items ci
           join sources s on s.id = ci.source_id
          where ci.content_release_id = $1
            and ci.source_id = any($2)
            and s.course_id = $3
            and ci.kind = 'term_definition'
            and ci.retired_at is null
            and ci.term is not null and trim(ci.term) <> ''
            and ci.clue is not null and trim(ci.clue) <> ''
            and ci.recipe is distinct from 'connections-tile-v1'
          order by ci.id`,
        [release.releaseId, release.selectedSourceIds, release.courseId]
      )
    : courseId != null
    ? await pool.query(
        `select ci.id, ci.term, ci.clue
           from content_items ci
           join sources s on s.id = ci.source_id
          where ci.kind = 'term_definition'
            and ci.retired_at is null
            and ci.term is not null and trim(ci.term) <> ''
            and ci.clue is not null and trim(ci.clue) <> ''
            and ci.recipe is distinct from 'connections-tile-v1'
            and (s.course_id = $1 or (s.course_id is null and ci.subject = $2))
          order by ci.id`,
        [courseId, subject]
      )
    : await pool.query(
        `select id, term, clue
           from content_items
          where kind = 'term_definition'
            and retired_at is null
            and term is not null and trim(term) <> ''
            and clue is not null and trim(clue) <> ''
            and recipe is distinct from 'connections-tile-v1'
            and subject = $1
          order by id`,
        [subject]
      )

  // Exclude terms that resolve to more than one live row -- mirrors propose-connections-groups.mjs's
  // ambiguous-key exclusion exactly (a tile that can't resolve to exactly one row is unusable).
  const keyCounts = new Map<string, number>()
  for (const r of candidateRows) {
    const key = r.term.trim().toLowerCase()
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
  }
  const ambiguousKeys = new Set([...keyCounts].filter(([, c]) => c > 1).map(([k]) => k))
  const usableRows = candidateRows.filter((r: any) => !ambiguousKeys.has(r.term.trim().toLowerCase()))

  if (usableRows.length < 4) {
    return {
      ok: false,
      report: { status: 'failed', reason: `only ${usableRows.length} usable candidate term(s), need >= 4`, candidateCount: candidateRows.length, ambiguousExcludedCount: candidateRows.length - usableRows.length },
    }
  }

  const terms = usableRows.map((r: any, index: number) => ({ index, term: r.term, clue: r.clue }))
  const termsByIndex = new Map(terms.map((t) => [t.index, t]))
  const idByIndex = new Map(usableRows.map((r: any, index: number) => [index, r.id]))

  if (dryRun) {
    // Dry mode stops here -- proves the DB reads and the pure candidate-screening logic (ambiguity
    // exclusion) work and that the module graph resolves/bundles, without a model call or a write.
    return {
      ok: usableRows.length >= 4,
      report: { status: 'dry-run', subject, candidateCount: candidateRows.length, ambiguousExcludedCount: candidateRows.length - usableRows.length, usableCount: usableRows.length },
    }
  }

  const client = createClient('gemini', { model: process.env.GEMINI_MODEL })
  const prompt = buildProposalPrompt({ subject, terms })
  const { data } = await client.generateJSON({ ref: null, prompt, schema: PROPOSAL_SCHEMA })
  const proposedGroups: any[] = data.groups ?? []

  const surviving: { groupId: string; label: string; sortedContentItemIds: string[] }[] = []
  const rejectedByReason: Record<string, number> = {}
  for (const g of proposedGroups) {
    const problems = validateProposedGroup(g, termsByIndex)
    if (problems.length) {
      for (const p of problems) rejectedByReason[classifyRejectionProblem(p)] = (rejectedByReason[classifyRejectionProblem(p)] ?? 0) + 1
      continue
    }
    const memberContentItemIds = g.member_indices.map((i: number) => idByIndex.get(i))
    const sortedContentItemIds = [...memberContentItemIds].sort()
    surviving.push({ groupId: computeDraftGroupId(subject, sortedContentItemIds), label: g.label, sortedContentItemIds })
  }

  if (surviving.length === 0) {
    return {
      ok: false,
      report: { status: 'no-groups', proposed: proposedGroups.length, passed: 0, rejectedByReason },
    }
  }

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    // HIGH 2: re-check the lease immediately -- see leaseStillHeld's doc comment above
    // buildCrosswordStage. Same race: a slow worker can still be writing after a retry has taken a
    // new lease.
    if (!(release ? await releaseLeaseStillHeld(dbClient, release) : await leaseStillHeld(dbClient, sourceId, leaseId))) {
      await dbClient.query('ROLLBACK')
      return { ok: false, report: { status: 'failed', reason: 'lease superseded before commit -- a newer worker claimed this source' } }
    }
    for (const s of surviving) {
      // MED (:832): members are safe on conflict (the id hashes the sorted member ids), but the
      // label is not -- Connections is course-scoped, so every re-upload re-proposes the same term
      // set and can overwrite the label. If this group is already attached to a board students
      // played, the revealed category text would change under already-logged events. Guard the
      // update so it only ever touches a group that is still a live, unattached draft; a group
      // that's retired or already on a board keeps whatever label it shipped with.
      await dbClient.query(
        `insert into connection_groups (id, subject, label, content_release_id) values ($1, $2, $3, $4)
         on conflict (id) do update set label = excluded.label
           where connection_groups.retired_at is null
             and not exists (
               select 1 from connection_board_groups bg where bg.group_id = connection_groups.id
             )`,
        [s.groupId, subject, s.label, release?.releaseId ?? null]
      )
      for (let ordinal = 0; ordinal < s.sortedContentItemIds.length; ordinal++) {
        await dbClient.query(
          `insert into connection_group_members (group_id, content_item_id, ordinal)
           values ($1, $2, $3)
           on conflict (group_id, ordinal) do update set content_item_id = excluded.content_item_id`,
          [s.groupId, s.sortedContentItemIds[ordinal], ordinal]
        )
      }
    }
    await dbClient.query('COMMIT')
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }

  return {
    ok: true,
    report: {
      // MED (:501-503): `drafted` names explicitly what this stage produces -- DRAFT groups, not a
      // playable board -- so games_report and any UI reading it (getGamesMessage in
      // lib/instructor/upload-status.ts) can say so without implying Connections is ready to play.
      status: 'committed', proposed: proposedGroups.length, passed: surviving.length, drafted: surviving.length,
      rejectedByReason, groupIds: surviving.map((s) => s.groupId),
    },
  }
}

export default app
