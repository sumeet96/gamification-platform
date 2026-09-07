import { Hono } from 'hono'
import { MCQS_PER_CLUSTER, EXCLUDE_FOLDERS } from '../lib/vault-config.ts'
import { Pool } from 'pg'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { GoogleAIFileManager } from '@google/generative-ai/server'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { randomBytes, createHash, timingSafeEqual } from 'crypto'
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
import { partitionIntoBoards, shouldRetainLiveBoards, RETENTION_FLOOR, classifyLiveBoards } from '../scripts/lib/crossword-pool.mjs'
import {
  buildProposalPrompt, PROPOSAL_SCHEMA, validateProposedGroup, computeDraftGroupId,
} from '../scripts/lib/connections-propose.mjs'
// Classifies why the vault-snapshot branch below produced zero groups (infra failure vs. genuine
// no-groups) and sanitises any error text before it can reach the instructor-facing games_report --
// see the module's header comment for why that sanitisation exists.
import {
  snapshotMissingFailure, draftErrorFailure, noGroupsReport,
} from '../scripts/lib/connections-draft-failure.mjs'
// createClient only -- NOT loadEnv. loadEnv() reads .env.local off disk via a CLI-relative path;
// this function's environment comes entirely from neon.ts's declared env block (GEMINI_API_KEY,
// GEMINI_MODEL, CONTENTPROCESSOR_TOKEN) plus the platform-injected DATABASE_URL/AWS_* vars. No
// module under scripts/lib/ may call loadEnv() at import time -- only CLI entrypoints do -- and
// createClient itself only ever reads process.env directly, never touches fs.
import { createClient } from '../scripts/lib/llm-client.mjs'
import { loadVaultSnapshot, lintVaultGraph } from '../lib/vault-loader.ts'
import { partitionGraphIntoClusters } from '../lib/vault-cluster.ts'
import { buildClusterPrompt, parseClusterOutput } from '../lib/vault-generation.ts'
// normalizePage/insertClusterOutput/generateWithRetry used to be defined here AND, separately,
// in scripts/ingest-vault.ts (plus a third inline copy of the insert logic further down in this
// same file's synchronous per-cluster loop) -- three same-shaped copies with no shared source.
// Now the one definition, imported by both the compute function and the CLI restart path. See
// lib/vault-generation-io.ts's header for why it is not part of lib/vault-generation.ts (pure)
// or lib/batch/ (must stay ignorant of vaults/clusters).
import { normalizePage, insertClusterOutput, generateWithRetry } from '../lib/vault-generation-io.ts'

// Initialize services at module scope
const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
const pool = new Pool({ connectionString, max: 5 });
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

// --- processing heartbeat --------------------------------------------------------------------
// `sources.processing_updated_at` is a liveness lease: deriveJobState (lib/instructor/upload-
// status.ts) reads it stale after 5 minutes and reports 'stalled', which a restart path then
// treats as claimable. Before this, the only writers were the `STAGE:` markers and the vault
// path's per-cluster progress updates -- both real work, both gapped by however long a single
// Gemini call (file upload poll, or three sequential generateContent calls on the PDF path) or
// the last wave of concurrent vault clusters takes. A perfectly healthy run could sit past that
// 5-minute line with nothing ever having gone wrong, and a second run would then be claimed
// against it -- duplicate content_items, duplicate review-queue rows, doubled model spend.
//
// HEARTBEAT_INTERVAL_MS: five beats fit inside the 5-minute stalled threshold with room to
// spare, so one or two missed/slow ticks still keep the row fresh.
const HEARTBEAT_INTERVAL_MS = 60_000

// HEARTBEAT_CEILING: the inverse failure to the one deriveJobState's 5-minute staleness rule
// guards against, and the two pull in opposite directions:
//   - too TIGHT -> a healthy run outlives the ceiling -> the heartbeat stops on its own ->
//     deriveJobState (lib/instructor/upload-status.ts:22) reads the row 'stalled' 5 minutes
//     later, while the run is still going -> the Restart button renders -> a second run gets
//     claimed against the same source (the sync path leaves batch_job_id null, so nothing
//     blocks the claim) -> duplicate content_items, duplicate review-queue rows, doubled model
//     spend. This is exactly the bug the heartbeat exists to prevent, just relocated to a later
//     clock reading.
//   - too LOOSE -> a genuinely hung run (a stuck Gemini call, an infinite loop) never goes
//     stale and can never be reclaimed, ever.
// A single flat constant cannot serve both a 39-cluster corpus and a 500-cluster one: the
// corpus grows; the number a flat constant implicitly assumes does not. The previous 30-minute
// constant was sized against a misreading of RateLimiter's constructor -- it takes
// (maxRpm, maxTpm), and the object's own sliding window is a HARDCODED 60_000ms internal to
// lib/rate-limiter.ts, independent of either argument. `RateLimiter(14, 900000)` below is 14
// requests AND 900,000 tokens per 60 SECONDS, not "14 requests per 15-minute window" -- 900000
// is a token budget, not a window in ms, however suggestive that number looks. Real admission
// throughput is therefore ~14 clusters/MINUTE. computeVaultHeartbeatCeilingMs derives the
// ceiling from the actual planned work at that real throughput, with slack for retries; a floor
// and a hard maximum bound it on both sides regardless of what the formula says.
const VAULT_RATE_LIMIT_RPM = 14           // MUST track the RateLimiter(...) call below.
const VAULT_RATE_LIMIT_WINDOW_MS = 60_000 // RateLimiter's real (hardcoded) window -- see above.
                                            // NOT derived from the constructor's 2nd argument.
const VAULT_PER_ITEM_GENERATION_BUDGET_MS = 90_000
  // generateWithRetry's (lib/vault-generation-io.ts) own worst case for one item once admitted:
  // up to 4 attempts, backoff capped at 30s/attempt (2s, 4s, 8s -- well under 30s each until the
  // cap), plus the generateContent call itself. 90s comfortably covers that even for the item
  // admitted last.
const HEARTBEAT_FLOOR_MS = 45 * 60_000    // Never tighter than this, whatever the corpus size.
                                            // Vault-only: see computeVaultHeartbeatCeilingMs.
const HEARTBEAT_MAX_MS = 4 * 60 * 60_000  // Hard cap: past 4 hours a run is reclaimable even if
  // legitimately still going. Safe because the design is resumable (lib/batch/store.ts's
  // planRun/commitWorkItem) -- a reclaimed run's restart picks back up rather than losing work.

// PDF_HEARTBEAT_CEILING_MS: the PDF path's own starting ceiling. HEARTBEAT_FLOOR_MS is sized for
// the vault path's admission-rate math (see computeVaultHeartbeatCeilingMs's docstring) and is
// wrong for PDF, which does a small FIXED sequence rather than admitting N clusters -- inheriting
// the 45-minute floor as a default let a wedged PDF run (a `generateContent` call at ~660/~728/
// ~786 below, none of which carry an AbortSignal) sit undetected for 45 minutes, when recovery
// used to be available in ~5 (before this heartbeat existed, staleness was whatever gap sat
// between the last STAGE: write and deriveJobState's own 5-minute rule).
//
// Budget for a HEALTHY run: 60s S3 fetch (AbortSignal.timeout-bounded, line ~468) + 2min for the
// Gemini file upload (course decks here run single-digit MB) + FILE_POLL_TIMEOUT_MS's own 5min
// bound (line ~651, already an explicit ceiling on the poll) + 3 * 2min for the sequential MCQ/
// glossary/term-item generateContent calls = 14 minutes. Doubled for the same slack margin the
// vault formula applies (retries, jitter, a slower-than-usual model response) = 28 minutes --
// comfortably above every observed real PDF run, and a hung call is now reclaimable in ~28
// minutes instead of ~50.
const PDF_HEARTBEAT_CEILING_MS = 28 * 60_000

/**
 * Derives the vault path's heartbeat ceiling from the actual planned work rather than a
 * hardcoded constant: `ceil(pendingItemCount / rate) * windowMs`, plus one item's worst-case
 * generation budget for whichever item is admitted last, doubled for slack (concurrent load,
 * retries, jitter), then clamped to [HEARTBEAT_FLOOR_MS, HEARTBEAT_MAX_MS].
 *
 * `pendingItemCount` is the work THIS invocation still has to do (`pending.length`, not the
 * total cluster count) -- a resume with most clusters already `done` gets a correspondingly
 * tighter ceiling, which is the whole point of deriving from planned work instead of guessing.
 *
 * Arithmetic (rate=14, windowMs=60_000, budget=90_000):
 *   39 clusters:  ceil(39/14)=3 rounds * 60_000 + 90_000 = 270_000ms, *2 slack = 540_000ms (9m)
 *                 -> clamped up to the 45-minute floor.
 *   100 clusters: ceil(100/14)=8 rounds * 60_000 + 90_000 = 570_000ms, *2 slack = 1_140_000ms
 *                 (19m) -> clamped up to the 45-minute floor.
 * The floor dominates both real examples; the formula only starts to bind past roughly 1,000+
 * pending clusters, which is exactly the "so a hung run still becomes reclaimable eventually"
 * case the hard maximum exists for.
 */
function computeVaultHeartbeatCeilingMs(pendingItemCount: number): number {
  const admissionRounds = Math.ceil(pendingItemCount / VAULT_RATE_LIMIT_RPM)
  const raw = admissionRounds * VAULT_RATE_LIMIT_WINDOW_MS + VAULT_PER_ITEM_GENERATION_BUDGET_MS
  const withSlack = raw * 2
  return Math.min(HEARTBEAT_MAX_MS, Math.max(HEARTBEAT_FLOOR_MS, withSlack))
}

/** Pure boundary check, pulled out so the ceiling logic is testable without touching real
 *  timers or the DB. */
function heartbeatExpired(elapsedMs: number, ceilingMs: number = PDF_HEARTBEAT_CEILING_MS): boolean {
  return elapsedMs >= ceilingMs
}

/** Starts a periodic liveness stamp for `sourceId` and returns a handle to stop it, plus a
 *  handle to raise its ceiling once the caller knows the actual planned work (the ceiling is
 *  not known at start time -- see computeVaultHeartbeatCeilingMs). The caller MUST call
 *  `.stop()` in a `finally` -- an uncleared interval both outlives the run (still writing after
 *  the response, possibly after the row has moved past 'processing') and keeps the function
 *  instance's event loop alive.
 *
 *  Each tick acquires a connection, writes, and releases immediately via `pool.query` -- never
 *  held across this or any other call. A connection held across an LLM call (this pool's
 *  `max: 5`) was one of two real causes of a prior silent-stall incident (docs/CURRENT_STATE.md)
 *  and the heartbeat must not reintroduce that shape. It writes ONLY processing_updated_at, so
 *  the `STAGE:` markers in processing_message are never clobbered, and only while
 *  `status = 'processing'`, so it goes silent (WHERE matches zero rows) the moment the run's
 *  real status write lands -- no separate coordination needed.
 *
 *  Starts at `PDF_HEARTBEAT_CEILING_MS`: the early stages (S3 fetch, graph build, clustering) are
 *  covered by their own explicit stage() writes regardless of what the heartbeat's ceiling is,
 *  so it only needs to be right by the time the long generation loop actually starts -- which is
 *  what setCeiling is for. The PDF path never calls setCeiling, so it keeps this PDF-sized
 *  starting ceiling for its whole (fixed, short) call sequence; only the vault path raises it,
 *  once `pending.length` is known -- see computeVaultHeartbeatCeilingMs, which always raises to
 *  at least HEARTBEAT_FLOOR_MS. */
function startHeartbeat(sourceId: string): { stop: () => void; setCeiling: (ms: number) => void } {
  const startedAt = Date.now()
  let ceilingMs = PDF_HEARTBEAT_CEILING_MS
  let tickInFlight = false
  const timer = setInterval(() => {
    if (heartbeatExpired(Date.now() - startedAt, ceilingMs)) {
      clearInterval(timer)
      return
    }
    if (tickInFlight) return // previous tick still in flight; skip rather than pile up
    tickInFlight = true
    pool.query(
      `UPDATE sources SET processing_updated_at = NOW() WHERE id = $1 AND status = 'processing'`,
      [sourceId]
    )
      .catch((err) => console.warn(`heartbeat update failed for source ${sourceId}:`, err))
      .finally(() => { tickInFlight = false })
  }, HEARTBEAT_INTERVAL_MS)
  // Never hold the function instance alive on the heartbeat alone.
  if (typeof (timer as any).unref === 'function') (timer as any).unref()
  return { stop: () => clearInterval(timer), setCeiling: (ms: number) => { ceilingMs = ms } }
}

const app = new Hono()

// A configured expected token must be a real secret, never the textual stand-in for a missing
// one. Investigated 2 Sep 2026: @neon/config's functionEnvValueSchema (node_modules/@neon/config/
// dist/lib/schema.js) requires every `preview.functions.*.env` value to be a *defined* string --
// an unset `process.env.SWEEP_TOKEN` (neon.ts's `!`-asserted `process.env.SWEEP_TOKEN!`) fails
// `defineConfig`'s zod parse at `neon.ts` load time with "Environment variable ... is undefined",
// not silently stringified into the literal `"undefined"`. So THIS specific @neon/config version
// cannot produce the exact bypass this ticket named -- `neon deploy` would refuse to deploy at all
// rather than ship a live `"undefined"` token. That is a property of the deploy tool, not of this
// function, and does not cover every path an env value reaches this process: a misconfigured CI
// step, a shell that exports a template-interpolation miss as the literal text "undefined", or a
// future @neon/config version that drops rather than rejects an unset value could all still hand
// `expected` the string "undefined". Rejecting it structurally costs nothing and removes the
// dependency on today's schema behaviour never changing.
const BOGUS_TOKEN_VALUES = new Set(['undefined', 'null'])
function isBogusToken(expected: string): boolean {
  const trimmed = expected.trim()
  return trimmed.length === 0 || BOGUS_TOKEN_VALUES.has(trimmed.toLowerCase())
}

// Timing-safe check of a presented Authorization header against one expected bearer token.
// timingSafeEqual throws on a length mismatch instead of returning false, so lengths are compared
// first. An empty/unconfigured/bogus `expected` never matches -- two zero-length buffers would
// otherwise compare equal, which is the opposite of fail-closed (see the /process comment below).
export function bearerMatches(header: string | undefined, expected: string): boolean {
  if (isBogusToken(expected) || !header) return false
  const presented = Buffer.from(header)
  const wanted = Buffer.from(`Bearer ${expected}`)
  return presented.length === wanted.length && timingSafeEqual(presented, wanted)
}

// Fail fast and loud at startup rather than silently serving /process and /boards with auth that
// can never succeed (or, worse in a hypothetical future @neon/config, auth that always succeeds).
// CONTENTPROCESSOR_TOKEN has no fallback credential -- unlike SWEEP_TOKEN, which is optional by
// design and correctly falls back to CONTENTPROCESSOR_TOKEN in /sweep below -- so a missing or
// bogus value here is always a misconfiguration worth crashing on, never a valid deployment state.
if (isBogusToken(process.env.CONTENTPROCESSOR_TOKEN || '')) {
  throw new Error(
    'CONTENTPROCESSOR_TOKEN is missing or invalid (empty, whitespace-only, or the literal string ' +
    '"undefined"/"null") -- refusing to start with /process and /boards effectively unauthenticated.'
  )
}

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
  if (!bearerMatches(auth, expected)) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { sourceId, strategy: rawStrategy } = await c.req.json<{ sourceId: string; strategy?: string }>()

  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)
  // 'sync' answers now; 'batch' submits a job and lets POST /sync reconcile it later. Default is
  // sync because it is the proven path -- batch must be asked for explicitly.
  if (rawStrategy && rawStrategy !== 'sync' && rawStrategy !== 'batch') {
    return c.json({ error: `unknown strategy "${rawStrategy}" (expected sync or batch)` }, 400)
  }
  const strategy: 'sync' | 'batch' = rawStrategy === 'batch' ? 'batch' : 'sync'

  // We do not await this function! We return immediately to the client and let the processing happen in the background.
  // Neon compute functions support this out of the box because the process stays alive.
  // c.req.url is this request's own full URL -- passed through so processSource can derive the
  // self-trigger URL for POST /boards without a new env var (the function does not reliably know
  // CONTENTPROCESSOR_URL; see upload-actions.ts's own CONTENTPROCESSOR_URL fallback for why that
  // variable is not a dependable source here either).
  processSource(sourceId, c.req.url, strategy).catch(async (err) => {
    console.error('Background processing failed for source:', sourceId, err)
    try {
      await pool.query(
        `UPDATE sources SET status = 'failed', games_report = jsonb_build_object('error', $2::text) WHERE id = $1`, 
        [sourceId, String((err as Error)?.stack || err)]
      )
    } catch (dbErr) {
      console.error('Failed to update source status to failed', dbErr)
    }
  })

  return c.json({ success: true, message: 'Processing started in background' })
})

// --- shared helpers for the batch path ------------------------------------------------------

/** Rebuild a source's clusters, keyed by hubLocator. Clustering is deterministic given the same
 *  zip and config, so a batch result that comes back hours later maps onto exactly the cluster
 *  that produced it -- which is what lets locators be validated against the chunks actually sent.
 *  Memoised by the caller: one zip download per source per sweep, not one per result. */
async function rebuildClusters(sourceId: string): Promise<Map<string, any>> {
  const { rows } = await pool.query(`SELECT subject, kind FROM sources WHERE id = $1`, [sourceId])
  if (rows.length === 0) throw new Error(`source ${sourceId} not found`)
  if (rows[0].kind !== 'vault_snapshot') throw new Error(`source ${sourceId} is not a vault snapshot`)

  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const url = await getSignedUrl(
    s3Client,
    new GetObjectCommand({ Bucket: 'lectures', Key: `${rows[0].subject}/${sourceId}.zip` }),
    { expiresIn: 300 }
  )
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) })
  if (!res.ok) throw new Error(`S3 fetch for ${sourceId}: ${res.status}`)

  const graph = await loadVaultSnapshot(await res.arrayBuffer(), sourceId, {
    frontmatter: { field: 'corpus', allow: ['book'], missingPolicy: 'exclude' },
    excludeFolders: EXCLUDE_FOLDERS,
  })
  return new Map(partitionGraphIntoClusters(graph).map(c => [c.hubLocator, c]))
}

/** `insertClusterOutput` itself now lives in lib/vault-generation-io.ts, shared with
 *  scripts/ingest-vault.ts. It takes `subject` as a parameter rather than fetching it, so this
 *  tiny wrapper reproduces the previous per-call fetch (off `pool`, not the transaction client --
 *  intentional, see the lib module's docstring) that the sweep's callers relied on. */
async function insertSweepClusterOutput(client: any, sourceId: string, out: { questions: any[]; terms: any[] }, generatorModel: string | null): Promise<string[]> {
  const { rows } = await pool.query(`SELECT subject FROM sources WHERE id = $1`, [sourceId])
  const subject = rows[0]?.subject
  return insertClusterOutput(client, sourceId, subject, out, generatorModel)
}

// --- POST /sweep: reconcile submitted batch jobs -------------------------------------------
// Deliberately a route on THIS function rather than a separate one. The previous batch attempt
// put its resolver in neon-functions/batch-resolver.ts, which was never added to neon.ts's
// functions map -- so it had never executed once. A route here inherits the registration and the
// auth that already work.
//
// Takes NO sourceId: a cron has no way to know which sources are outstanding. That is why the old
// /sync-batch, which required one, could never have been driven by a timer.
app.post('/sweep', async (c) => {
  // Accepts SWEEP_TOKEN (issued to the external cron scheduler -- docs/architecture/
  // vault-branch-isolation.md) OR CONTENTPROCESSOR_TOKEN (the instructor-UI path and any existing
  // caller). SWEEP_TOKEN authorises ONLY this route -- /process and /boards check
  // CONTENTPROCESSOR_TOKEN alone. If SWEEP_TOKEN is unset, bearerMatches on an empty expected
  // value always returns false, so this correctly falls back to CONTENTPROCESSOR_TOKEN rather
  // than accepting anything.
  const auth = c.req.header('authorization')
  const sweepOk = bearerMatches(auth, process.env.SWEEP_TOKEN || '')
  const processorOk = bearerMatches(auth, process.env.CONTENTPROCESSOR_TOKEN || '')
  if (!sweepOk && !processorOk) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { createGeminiBatchProvider } = await import('../lib/batch/gemini.ts')
  const { sweepBatchJobs } = await import('../lib/batch/sweep.ts')
  const { parseClusterOutput } = await import('../lib/vault-generation.ts')

  const provider = createGeminiBatchProvider({
    apiKey: process.env.GEMINI_API_KEY!,
    model: process.env.GEMINI_MODEL || 'gemini-3.7-flash',
    displayNamePrefix: 'vault',
  })

  // ONE dedicated connection for the whole sweep. commitWorkItem issues BEGIN/COMMIT through
  // this function, and pool.query would spread them across different connections -- silently
  // breaking the transaction boundary the durability design rests on. The sweep is sequential,
  // so a single client is both sufficient and simplest.
  const sweepClient = await pool.connect()

  // Serialize concurrent sweeps: a manual "Run sweep now" button plus a 15-minute cron can both
  // reach this route, and `insertSweepClusterOutput`/`rebuildClusters` take a SECOND connection
  // (via `pool.query`) from inside `commitWorkItem`'s already-open transaction on this dedicated
  // client -- five overlapping sweeps would hold all five of `pool`'s (`max: 5`) connections while
  // each waits for a sixth, deadlocking the instance. A session-level advisory lock on this same
  // connection makes overlapping sweeps impossible rather than merely unlikely.
  //
  // Issued as its OWN standalone statement whose result is read and branched on -- not folded
  // into a CTE. Scar tissue: an advisory lock placed inside an unreferenced CTE in
  // lib/games/connections-group-solved.ts was silently pruned dead by Postgres (`SS_process_ctes`
  // drops a non-data-modifying CTE with zero references at plan time) while 608 tests passed over
  // it, and `EXPLAIN VERBOSE` confirmed no advisory-lock node ever appeared in the plan. There is
  // no CTE here for Postgres to prune this into -- `pg_try_advisory_lock` is the entire statement.
  const SWEEP_LOCK_KEY = `hashtext('vault-content-processor-sweep')`
  const lockResult = await sweepClient.query<{ locked: boolean }>(
    `select pg_try_advisory_lock(${SWEEP_LOCK_KEY}) as locked`
  )
  const lockAcquired = lockResult.rows[0]?.locked === true
  console.log('[sweep] advisory lock acquire attempt ->', lockAcquired)
  if (!lockAcquired) {
    sweepClient.release()
    // 200, not an error: a caller racing the cron (or the cron racing the manual button) has done
    // nothing wrong. The response is a structured "try again later", not a failure.
    return c.json({ ok: true, skipped: true, reason: 'a sweep is already running' })
  }

  const sweepQuery = (sql: string, params?: unknown[]) => sweepClient.query(sql, params as any[])
  const clusterCache = new Map<string, Map<string, any>>()

  try {
  const report = await sweepBatchJobs({
    query: sweepQuery,
    provider,
    log: (m) => console.log('[sweep]', m),
    ingest: async ({ sourceId, itemKey, text, model }) => {
      // Rebuild the cluster this result belongs to so locators can be validated against the
      // exact chunks that were sent -- the same provenance rule the synchronous path applies.
      let byKey = clusterCache.get(sourceId)
      if (!byKey) { byKey = await rebuildClusters(sourceId); clusterCache.set(sourceId, byKey) }
      const cluster = byKey.get(itemKey)
      if (!cluster) throw new Error(`cannot rebuild cluster ${itemKey} for ${sourceId}`)
      const out = parseClusterOutput(text, cluster)
      for (const w of out.warnings) console.warn('[sweep]', w)
      if (out.parseFailed) {
        // Thrown, not returned: this runs inside commitWorkItem's transaction (see SweepDeps.ingest
        // doc), so throwing rolls the item back and sweep.ts's own catch marks it failed rather than
        // committing an empty result as done. See ClusterOutput.parseFailed.
        throw new Error(out.warnings.join('; ') || 'response could not be parsed')
      }
      // model comes from BatchResult, which the provider sourced from the job it actually ran
      // (see lib/batch/gemini.ts) -- not process.env.GEMINI_MODEL re-read at sweep time, which can
      // have moved on since this job was submitted.
      return insertSweepClusterOutput(sweepClient, sourceId, out, model ?? null)
    },
  })

  // Finalise any source whose last item just landed. Without this a batch run never leaves
  // 'processing': the synchronous path sets the final status inline, but a batch result arrives
  // in a different request entirely, so nobody else is left to do it.
  const finalised: string[] = []
  for (const sourceId of new Set(clusterCache.keys())) {
    const t = await sweepQuery(
      `select status, count(*)::int n from generation_work_items where source_id = $1 group by status`,
      [sourceId]
    )
    const counts: Record<string, number> = {}
    for (const r of t.rows) counts[r.status] = r.n
    if ((counts.pending ?? 0) > 0 || (counts.submitted ?? 0) > 0) continue   // still in flight

    const items = await sweepQuery(
      `select count(*)::int n from content_items where source_id = $1 and retired_at is null`, [sourceId])
    const n = items.rows[0].n
    const failed = counts.failed ?? 0
    const done = counts.done ?? 0
    const msg = `${n} item(s); clusters done ${done}, failed ${failed}`
    await sweepQuery(
      `update sources set status = $2, processing_message = $3, processing_updated_at = NOW() where id = $1`,
      [sourceId, n === 0 || failed > 0 ? 'failed' : 'ready', msg]
    )
    finalised.push(`${sourceId}:${n === 0 || failed > 0 ? 'failed' : 'ready'}`)
  }
  if (finalised.length) console.log('[sweep] finalised', finalised.join(' '))

  console.log('[sweep] report', JSON.stringify(report))
  return c.json({ ...report, finalised })
  } finally {
    // Release the advisory lock BEFORE releasing the connection back to the pool: the lock is
    // session-scoped to this specific backend, and a throw anywhere above must not strand it held
    // for the rest of this connection's life in the pool (which would wedge every future sweep).
    try {
      await sweepClient.query(`select pg_advisory_unlock(${SWEEP_LOCK_KEY})`)
    } catch (err) {
      console.warn('[sweep] failed to release advisory lock:', err)
    }
    sweepClient.release()
  }
})

// --- POST /boards: increment 5's second route -- builds the crossword board and Connections draft
// groups for a source. Same Bearer auth as /process. Self-triggered by processSource below after
// its content transaction commits, and independently callable (the UI's "Rebuild games" action,
// increment 6) since a dropped request/cold start/scale-to-zero mid-run has no other retry path in
// a repo with no queue, no cron, and no waitUntil.
app.post('/boards', async (c) => {
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  const auth = c.req.header('authorization')
  if (!bearerMatches(auth, expected)) {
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

async function processSource(sourceId: string, requestUrl: string, strategy: 'sync' | 'batch' = 'sync') {
  console.log(`Starting processing for source: ${sourceId}`)

  // 1. Fetch source details from DB
  const { rows } = await pool.query(
    `SELECT subject, filename, status, kind FROM sources WHERE id = $1`,
    [sourceId]
  )
  if (rows.length === 0) {
    throw new Error(`Source ${sourceId} not found`)
  }
  const source = rows[0]
  if (source.status !== 'processing') {
    throw new Error(`Source ${sourceId} is not in processing state`)
  }

  // TEMP DIAGNOSTIC (29 Aug 2026): stage markers. A stall here is otherwise invisible --
  // no throw, no log we can read, and the source just sits in 'processing' forever.
  const stage = async (m: string) => {
    try { await pool.query(`UPDATE sources SET processing_message = $2, processing_updated_at = NOW() WHERE id = $1`, [sourceId, 'STAGE:' + m]) } catch {}
  }
  await stage('guard-passed')

  // Heartbeat covers the rest of this run (both the PDF and vault branches below) so
  // deriveJobState never reads a healthy-but-slow run as 'stalled' purely because the work
  // between explicit stage()/progress writes outran 5 minutes. See startHeartbeat's docstring
  // above for the interval/ceiling and the hazards both are chosen to respect. Starts at the
  // PDF-sized ceiling -- correct for the PDF path (fixed call sequence, see the vault branch
  // below for why only the vault path ever raises it) -- and processSourceBody raises it once
  // the vault path knows how much work it actually has to do.
  const heartbeat = startHeartbeat(sourceId)
  try {
    await processSourceBody(sourceId, requestUrl, strategy, source, stage, heartbeat.setCeiling)
  } finally {
    heartbeat.stop()
  }
}

async function processSourceBody(
  sourceId: string,
  requestUrl: string,
  strategy: 'sync' | 'batch',
  source: { subject: string; filename: string; status: string; kind: string },
  stage: (m: string) => Promise<void>,
  setHeartbeatCeiling: (ms: number) => void,
) {
  const extension = source.kind === 'vault_snapshot' ? 'zip' : 'pdf'
  const objectKey = `${source.subject}/${sourceId}.${extension}`

  // 2. Download from S3 to /tmp using a presigned URL to avoid stream hanging
  console.log(`Downloading ${objectKey} from S3...`)
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const getUrl = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: 'lectures', Key: objectKey }), { expiresIn: 300 })
  
  await stage('s3-fetching')
  const s3Res = await fetch(getUrl, { signal: AbortSignal.timeout(60000) })
  if (!s3Res.ok) throw new Error(`Failed to fetch from S3: ${s3Res.status} ${s3Res.statusText}`)
  await stage('s3-ok')
  
  const arrBuffer = await s3Res.arrayBuffer()
  console.log(`Downloaded ${arrBuffer.byteLength} bytes.`)

  let questions: any[] = []
  let terms: any[] = []
  let vaultGraph: any = null
  let vaultOutcome: { done: number; failed: number; pending: number; items: number } | null = null

  // Captured once, here, rather than re-read from process.env at each insert site below -- so the
  // model recorded on a row is the one that actually generated it even if GEMINI_MODEL changes
  // mid-run or between deploys.
  const modelName = process.env.GEMINI_MODEL || 'gemini-3.7-flash'
  const model = genAI.getGenerativeModel({ model: modelName })

  if (source.kind === 'vault_snapshot') {
    await pool.query(`UPDATE sources SET processing_message = 'Unpacking vault and building graph...', processing_updated_at = NOW() WHERE id = $1`, [sourceId])
    console.log(`Extracting Vault Snapshot...`)
    // The corpus filter is load-bearing, not a nicety: without it this reads ~1,123 chunks of which
    // ~172 concept notes are `corpus: paper` (research-paper derived), instead of the ~206 chunks of
    // actual book material. It was wired here in Slice 2c, lost when Slice 3 (9e82f51) rewrote this
    // file, and restored on 29 Aug 2026. Both call sites must pass it -- see the boards path below.
    vaultGraph = await loadVaultSnapshot(arrBuffer, sourceId, {
      frontmatter: { field: 'corpus', allow: ['book'], missingPolicy: 'exclude' },
      excludeFolders: EXCLUDE_FOLDERS
    })
    const lintWarnings = lintVaultGraph(vaultGraph)
    if (lintWarnings.length > 0) {
      console.warn(`Found ${lintWarnings.length} broken links in the vault!`)
      await pool.query(`UPDATE sources SET lint_warnings = $1 WHERE id = $2`, [JSON.stringify(lintWarnings), sourceId])
    }
    await stage('graph-built')
    const clusters = partitionGraphIntoClusters(vaultGraph)
    await stage('clustered-' + clusters.length)
    
    await pool.query(`UPDATE sources SET processing_message = 'Found ' || $1 || ' clusters. Generating...', processing_updated_at = NOW() WHERE id = $2`, [clusters.length.toString(), sourceId])

    const { RateLimiter } = await import('../lib/rate-limiter.ts');
    const rateLimiter = new RateLimiter(14, 900000);

    // Per-cluster durability. Each cluster's content_items rows and its `done` row commit in
    // ONE transaction, so an abrupt death loses at most the cluster in flight and the rest is
    // resumable. Before this, every cluster accumulated in memory and landed in a single
    // transaction AFTER this Promise.all -- a death at cluster 150 of 167 lost all 150, and the
    // source could not be restarted (status stuck at 'processing', confirmUpload requires
    // 'pending', nothing else calls /process). Re-uploading the zip was the only recovery.
    const { planRun, commitWorkItem, failWorkItem } = await import('../lib/batch/store.ts')
    const { clustersToWorkItems, computePlanFingerprint } = await import('../lib/vault-generation.ts')

    const poolQuery = (sql: string, params?: unknown[]) => pool.query(sql, params as any[])
    const workItems = clustersToWorkItems(clusters)
    // MCQS_PER_CLUSTER is in the fingerprint because it changes what a key MEANS without
    // changing the key itself; the keys already encode any clustering-config change.
    const fingerprint = computePlanFingerprint(
      workItems.map(w => w.key), { mcqsPerCluster: MCQS_PER_CLUSTER })
    await stage('planning')
    const { pending, alreadyDone } = await planRun(poolQuery, {
      sourceId, keys: workItems.map(w => w.key), fingerprint,
    })
    await stage('planned-pending-' + pending.length)
    if (alreadyDone.length > 0) {
      console.log(`Resuming: ${alreadyDone.length} cluster(s) already done, ${pending.length} to go.`)
    }
    // Now that the actual planned work is known, raise the heartbeat ceiling from its PDF-sized
    // startup value to whatever this run's real size demands -- see computeVaultHeartbeatCeilingMs
    // (which always raises to at least HEARTBEAT_FLOOR_MS, so the vault path never ends up with a
    // ceiling tighter than 45 minutes).
    setHeartbeatCeiling(computeVaultHeartbeatCeilingMs(pending.length))
    if (strategy === 'batch') {
      // Submit and stop. The work items stay 'submitted' against the job ref until POST /sweep
      // reconciles them, so nothing here depends on this process outliving the request -- which
      // is the whole reason the batch path exists for long corpora.
      if (pending.length === 0) {
        console.log('Batch: nothing pending, all clusters already done.')
      } else {
        const { createGeminiBatchProvider } = await import('../lib/batch/gemini.ts')
        const { markSubmitted } = await import('../lib/batch/store.ts')
        const provider = createGeminiBatchProvider({
          apiKey: process.env.GEMINI_API_KEY!,
          model: process.env.GEMINI_MODEL || 'gemini-3.7-flash',
          displayNamePrefix: `vault-${sourceId}`,
        })
        const toSubmit = workItems.filter(w => pending.includes(w.key))
        const ref = await provider.submit(toSubmit)
        await markSubmitted(poolQuery, { sourceId, itemKeys: toSubmit.map(w => w.key), jobRef: ref.id })
        await pool.query(
          `UPDATE sources SET batch_job_id = $2, processing_message = $3, processing_updated_at = NOW() WHERE id = $1`,
          [sourceId, ref.id, `Batch submitted: ${toSubmit.length} cluster(s), awaiting results`]
        )
        console.log(`Batch submitted ${toSubmit.length} item(s) as ${ref.id}`)
      }
      return
    }

    const byKey = new Map(clusters.map(c => [c.hubLocator, c]))
    let completed = 0

    await Promise.all(pending.map(async (itemKey) => {
      const cluster = byKey.get(itemKey)
      if (!cluster) return
      const mergedPrompt = buildClusterPrompt(cluster)

      const estimatedTokens = Math.ceil(mergedPrompt.length / 4);
      await rateLimiter.wait(estimatedTokens);

      await pool.query(`UPDATE sources SET processing_message = 'Generating questions (Cluster ' || $1 || ' of ' || $2 || ')...', processing_updated_at = NOW() WHERE id = $3`, [(++completed).toString(), pending.length.toString(), sourceId])
      console.log(`Processing vault cluster: ${cluster.hubLocator} (size: ${cluster.chunks.length})`)

      // Each concurrent cluster needs its OWN connection: BEGIN/INSERT/COMMIT issued through
      // pool.query could land on different connections, which would silently break the
      // transaction boundary this whole design rests on.
      let clusterClient: any = null
      try {
        // Transient upstream failures are common and must not burn a work item: a verification
        // run on 29 Aug 2026 lost all 39 clusters to `503 This model is currently experiencing
        // high demand`, one attempt each. Retry 5xx/429/timeouts with exponential backoff and
        // jitter; a 4xx that is not 429 is our fault and is not worth retrying.
        const text = await generateWithRetry(
          () => model.generateContent({
            contents: [{ role: 'user', parts: [{ text: mergedPrompt }] }],
            generationConfig: { responseMimeType: 'application/json' }
          }).then((res: any) => res.response.text()),
          { label: `Cluster ${cluster.hubLocator}` }
        )
        const out = parseClusterOutput(text, cluster)
        for (const w of out.warnings) console.warn(w)
        if (out.parseFailed) {
          // Thrown inside this try so the existing catch below marks the item failed instead of
          // committing an empty result as done. See ClusterOutput.parseFailed.
          throw new Error(out.warnings.join('; ') || 'response could not be parsed')
        }

        // Acquire the connection ONLY for the commit. pool has max: 5 (see `new Pool` above),
        // so holding one across a multi-second LLM call would starve the other 38 clusters and
        // every progress UPDATE with them.
        clusterClient = await pool.connect()
        const clusterQuery = (sql: string, params?: unknown[]) => clusterClient.query(sql, params as any[])
        await commitWorkItem(clusterQuery, {
          sourceId, itemKey,
          // insertClusterOutput (lib/vault-generation-io.ts) does the same page-normalisation
          // and MCQ validation this used to do inline, scoped to this cluster so a rejection
          // here cannot take the rest of the run down -- same behaviour, one shared definition
          // instead of a third copy of it.
          write: () => insertClusterOutput(clusterClient, sourceId, source.subject, out, modelName),
        })
      } catch (e: any) {
        // One cluster failing is not fatal: the others still commit, and this one is retried
        // on the next resume rather than taking down a 167-cluster run.
        console.error('Cluster failed:', cluster.hubLocator, e?.message ?? e)
        await failWorkItem(poolQuery, { sourceId, itemKey, error: String(e?.message ?? e) })
      } finally {
        if (clusterClient) clusterClient.release()
      }
    }))

    // The run's real outcome. status='ready' was previously set unconditionally further down,
    // so a run in which every cluster failed still reported ready with an empty bank -- which is
    // exactly what happened on 29 Aug 2026 (38 failed, 1 empty, 0 items, status 'ready').
    const tally = await pool.query(
      `select status, count(*)::int n from generation_work_items where source_id = $1 group by status`,
      [sourceId]
    )
    const counts: Record<string, number> = {}
    for (const r of tally.rows) counts[r.status] = r.n
    const inserted = await pool.query(
      `select count(*)::int n from content_items where source_id = $1 and retired_at is null`, [sourceId])
    vaultOutcome = {
      done: counts.done ?? 0,
      failed: counts.failed ?? 0,
      pending: counts.pending ?? 0,
      items: inserted.rows[0].n,
    }
  } else {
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

    // Bounded: this was an unconditional `while`, its own hang risk independent of the
    // heartbeat above (the heartbeat keeps the row looking alive; it does not make a wedged
    // poll ever finish). FILE_POLL_TIMEOUT_MS gives Gemini's file-processing step a wall-clock
    // ceiling well past any observed real duration, past which we fail explicitly rather than
    // spin forever.
    const FILE_POLL_TIMEOUT_MS = 5 * 60_000
    const pollStartedAt = Date.now()
    let fileState = await fileManager.getFile(uploadResult.file.name)
    while (fileState.state === 'PROCESSING') {
      if (Date.now() - pollStartedAt >= FILE_POLL_TIMEOUT_MS) {
        throw new Error(
          `Gemini file processing did not finish within ${FILE_POLL_TIMEOUT_MS / 1000}s (still PROCESSING)`
        )
      }
      await new Promise(r => setTimeout(r, 3000))
      fileState = await fileManager.getFile(uploadResult.file.name)
    }

    if (fileState.state === 'FAILED') {
      throw new Error('Gemini failed to process the PDF')
    }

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

    try {
      questions = JSON.parse(mcqResponse.response.text())
    } catch(e) {
      console.error('Failed to parse Gemini MCQ JSON')
    }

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

    // 6. Generate Term Items (Stage 2)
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

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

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
      const locator = typeof q.locator === 'string' && q.locator.trim() ? q.locator : null
      const sourceExcerpt = typeof q.source_excerpt === 'string' && q.source_excerpt.trim() ? q.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, stem, options, answer, page, locator, source_excerpt, generator_model, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
        [contentId, sourceId, source.subject, 'mcq', q.prompt, JSON.stringify(q.options), q.answer.toString(), page, locator, sourceExcerpt, modelName]
      )
    }

    for (const t of terms) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      const page = normalizePage(t.page) ?? null
      const locator = typeof t.locator === 'string' && t.locator.trim() ? t.locator : null
      const sourceExcerpt = typeof t.source_excerpt === 'string' && t.source_excerpt.trim() ? t.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, term, clue, example_sentence, variants, distractors, cognitive_level, page, locator, source_excerpt, generator_model, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())`,
        [contentId, sourceId, source.subject, 'term_definition', t.term, t.clue ?? t.gloss, t.example_sentence, JSON.stringify(t.variants || []), JSON.stringify(t.distractors || []), t.cognitive_level, page, locator, sourceExcerpt, modelName]
      )
    }

    // 8. Update source status
    
    // 8.5 Build Course Index (Wiki Index) if vault
    if (source.kind === 'vault_snapshot' && vaultGraph) {
      console.log('Building auto-updating Course Index...')
      
      let indexMd = '# Course Index\n\n'
      
      // Fetch the terms we just inserted
      const res = await client.query('SELECT locator, term, id FROM content_items WHERE source_id = $1 AND kind = \'term_definition\'', [sourceId])
      const extractedTerms = res.rows
      
      // Organize by Hubs (files/nodes that have incoming links)
      // Sort hubs by inDegree
      const hubs = Array.from(vaultGraph.inDegrees.entries()).sort((a: any, b: any) => b[1] - a[1]) as [string, number][]
      
      for (const [hubLocator, inDegree] of hubs) {
        // Find chunks mapped to this hub
        let hubTitle = hubLocator
        const chunk = vaultGraph.chunks.get(hubLocator)
        if (chunk) hubTitle = chunk.title
        
        indexMd += `## Hub: ${hubTitle} (${inDegree} incoming links)\n`
        
        // Find any concepts that were generated from this hub
        const hubTerms = extractedTerms.filter((t: any) => t.locator === hubLocator || (t.locator && t.locator.startsWith(hubLocator + '#')))
        if (hubTerms.length > 0) {
          for (const t of hubTerms) {
            indexMd += `- Concept: ${t.term} (ID: ${t.id})\n`
          }
        } else {
          indexMd += `- No specific concepts extracted yet.\n`
        }
        indexMd += '\n'
      }
      
      await client.query(`UPDATE sources SET knowledge_index = $1 WHERE id = $2`, [indexMd, sourceId])
    }
    
    // A vault run that produced nothing, or left work unfinished, is not 'ready'. Marking it
    // failed is what makes it visible in the UI and restartable rather than silently empty.
    if (vaultOutcome && (vaultOutcome.items === 0 || vaultOutcome.failed > 0 || vaultOutcome.pending > 0)) {
      const msg = `${vaultOutcome.items} item(s); clusters done ${vaultOutcome.done}, failed ${vaultOutcome.failed}, pending ${vaultOutcome.pending}`
      console.error(`Source ${sourceId} did not complete cleanly: ${msg}`)
      await client.query(
        `UPDATE sources SET status = 'failed', processing_message = $2, processing_updated_at = NOW() WHERE id = $1`,
        [sourceId, msg]
      )
    } else {
      await client.query(
        `UPDATE sources SET status = 'ready', processing_message = $2, processing_updated_at = NOW() WHERE id = $1`,
        [sourceId, vaultOutcome ? `${vaultOutcome.items} items from ${vaultOutcome.done} clusters` : 'ready']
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

  // 9. Self-trigger POST /boards now that the content transaction has committed. This whole block
  // must never throw back into processSource's own promise -- the /process route's .catch() marks
  // sources.status = 'failed' on any throw from here, and a board-building trigger failure must
  // never make a successful content generation look failed (same posture as
  // upload-actions.ts:95-99's swallowed pipeline-trigger error). games_status is set to 'pending'
  // before firing so the UI has something to show even if the fetch itself never lands.
  //
  // Review fixes (HIGH 1 / MED, uncommitted pass): a bare 'pending' write with no res.ok check and
  // only a network-error .catch() left the row stuck at 'pending' forever on a 401/409/500 response
  // or a dead process -- never stalled (deriveGamesState only watched 'building'), never terminal.
  // The fetch is now awaited (processSource itself already runs unawaited from the /process route,
  // so this does not block the HTTP response) so a non-ok response can be recorded explicitly.
  try {
    // HIGH 1(a): stamp games_built_at with the 'pending' write so deriveGamesState (fixed below)
    // has a start time to measure staleness from even if the self-trigger fetch never resolves.
    // MED (:455): guard with `is distinct from 'building'` so this can never clobber a worker that
    // has already claimed the row -- that guard is what /boards' own claim UPDATE relies on to
    // refuse a second builder; without it here, a retried /process could reset 'building' back to
    // 'pending' mid-run and let two builders race on the same source.
    await pool.query(
      `UPDATE sources SET games_status = 'pending', games_built_at = now()
        WHERE id = $1 AND games_status IS DISTINCT FROM 'building'`,
      [sourceId]
    )
    const boardsUrl = new URL(requestUrl)
    boardsUrl.pathname = boardsUrl.pathname.replace(/\/process$/, '/boards')
    // MED (:456-457): TLS most likely terminates upstream of this process, so requestUrl's scheme
    // can read as http:// even though the real inbound request was https://. A same-origin
    // http->https redirect would follow, and undici strips the Authorization header on any origin
    // change (scheme included) -- turning the self-trigger into a silent 401. Force https except
    // for local dev, where there is no TLS terminator and therefore no redirect to strip it.
    if (boardsUrl.hostname !== 'localhost' && boardsUrl.hostname !== '127.0.0.1') {
      boardsUrl.protocol = 'https:'
    }
    const selfTriggerRes = await fetch(boardsUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`,
      },
      body: JSON.stringify({ sourceId }),
    })
    // HIGH 1(c): a non-2xx response previously fell through silently -- only a network-level
    // rejection was ever caught. Record it explicitly so the row carries a diagnostic instead of
    // sitting at 'pending' forever with nothing to look at.
    if (!selfTriggerRes.ok) {
      console.error(`Self-trigger POST /boards returned ${selfTriggerRes.status} for source:`, sourceId)
      await pool.query(
        `UPDATE sources SET games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $2::text)
          WHERE id = $1`,
        [sourceId, `self-trigger POST /boards responded ${selfTriggerRes.status}`]
      )
    }
  } catch (err) {
    console.error('Self-trigger POST /boards failed for source:', sourceId, err)
    try {
      await pool.query(
        `UPDATE sources SET games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $2::text)
          WHERE id = $1`,
        [sourceId, String((err as Error)?.message ?? err)]
      )
    } catch (dbErr) {
      console.error('Failed to record self-trigger failure for source:', sourceId, dbErr)
    }
  }
}
export { processSource }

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
    `select ci.id, ci.term, ci.clue, ci.page, ci.locator, ci.subject, ci.source_id
       from content_items ci
       join sources s on s.id = ci.source_id
      where ci.kind = 'term_definition' and ci.retired_at is null
        and ci.reviewed_at is not null and (ci.page is not null or ci.locator is not null)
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
        reason: `no approved, provenance-bearing term_definition rows for subject "${subject}" yet -- approve some terms, and check they carry a page or locator (scripts/backfill-provenance.mjs)`,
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

async function buildConnectionsStage(sourceId: string, leaseId: string | null, opts: { dryRun?: boolean } = {}): Promise<StageReport> {
  const dryRun = opts.dryRun ?? false

  const { rows: sourceRows } = await pool.query(`select subject, course_id, kind, filename from sources where id = $1`, [sourceId])
  if (sourceRows.length === 0) {
    return { ok: false, report: { status: 'failed', reason: `source ${sourceId} not found` } }
  }
  const subject: string = sourceRows[0].subject
  const courseId: string | null = sourceRows[0].course_id
  const kind: string = sourceRows[0].kind
  const filename: string = sourceRows[0].filename

  // Course-scoped, not source-scoped -- mirrors scripts/propose-connections-groups.mjs:78-101
  // exactly, including the null-course_id fallback to `subject` for CLI-authored rows (db/027).
  const { rows: candidateRows } = courseId != null
    ? await pool.query(
        `select ci.id, ci.term, ci.clue, ci.locator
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
        `select id, term, clue, locator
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

  let proposedGroups: any[] = []
  // Set only in the vault branch below, when graph-based drafting never got to run (or blew up)
  // rather than genuinely producing zero groups. Read at the surviving.length === 0 return further
  // down -- see connections-draft-failure.mjs's header comment for why this distinction matters.
  let draftFailure: { status: string; detail: string } | null = null

  if (kind === 'vault_snapshot') {
    // Graph-Based Deterministic Connections
    console.log('Using graph-based deterministic connections generation...')
    const bucketKey = `${subject}/${sourceId}.zip`
    // Set right when a non-OK fetch is detected, so the catch block below can classify off the
    // response status (what actually happened) instead of string-matching the thrown error's
    // message -- the S3 fetch uses a presigned URL, and that message must never be trusted into
    // the report anyway (see connections-draft-failure.mjs).
    let s3FetchFailedStatus: number | null = null
    try {
      const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
      const { GetObjectCommand } = await import('@aws-sdk/client-s3');
      const getUrl = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: 'lectures', Key: bucketKey }), { expiresIn: 300 });
      const s3Res = await fetch(getUrl);
      if (!s3Res.ok) {
        s3FetchFailedStatus = s3Res.status
        throw new Error(`Failed to fetch from S3 for Connections board: ${s3Res.status} ${s3Res.statusText}`);
      }
      const arrBuffer = await s3Res.arrayBuffer();
      const vaultGraph = await loadVaultSnapshot(arrBuffer, sourceId, {
        frontmatter: { field: 'corpus', allow: ['book'], missingPolicy: 'exclude' },
        excludeFolders: EXCLUDE_FOLDERS
      });
      // Find hubs with inDegree >= 4
      for (const [hubLocator, inDegree] of vaultGraph.inDegrees.entries()) {
        if (inDegree < 4) continue

        // Find all locators that link to this hub
        const linkedLocators = new Set<string>()
        for (const [loc, edges] of vaultGraph.adjacency.entries()) {
          if (edges.includes(hubLocator)) linkedLocators.add(loc)
        }

        // Find candidate terms matching these locators
        const memberIndices = []
        for (const [index, r] of usableRows.entries()) {
          if (r.locator && linkedLocators.has(r.locator)) {
            memberIndices.push(index)
          }
        }

        // If we found at least 4 valid items that link to this hub, we have a group!
        if (memberIndices.length >= 4) {
          // Trim to exactly 4 members
          const groupMembers = memberIndices.slice(0, 4)
          // The label is the hub's note title (extracted from the locator: e.g. "sourceId Note Title > Heading" -> "Note Title")
          const hubChunk = vaultGraph.chunks.get(hubLocator)
          const label = hubChunk ? hubChunk.title : hubLocator.split(' ').slice(1).join(' ').split('>')[0].trim()

          proposedGroups.push({
            label,
            member_indices: groupMembers
          })
        }
      }
    } catch (err) {
      console.error('Error during graph-based connections drafting:', err)
      // undici's connect/DNS failures surface as a generic `TypeError: fetch failed` whose .message
      // alone loses the actual cause -- the real code (ENOTFOUND, ECONNRESET, ...) lives on
      // err.cause.code. Fold it in before sanitizing so draftErrorFailure's detail still names what
      // happened instead of just "fetch failed". Never include err.stack here -- same report field
      // this module's header comment already restricts to sanitized text only.
      const causeCode = (err as { cause?: { code?: string } })?.cause?.code
      const rawMessage = String((err as Error)?.message ?? err)
      draftFailure = s3FetchFailedStatus !== null
        ? snapshotMissingFailure(bucketKey, s3FetchFailedStatus)
        : draftErrorFailure(bucketKey, causeCode ? `${rawMessage} (cause: ${causeCode})` : rawMessage)
    }
  } else {
    // Legacy LLM-Based Connections for PDF/Docx
    const client = createClient('gemini', { model: process.env.GEMINI_MODEL })
    const prompt = buildProposalPrompt({ subject, terms })
    const { data } = await client.generateJSON({ ref: null, prompt, schema: PROPOSAL_SCHEMA })
    proposedGroups = data.groups ?? []
  }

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
      report: noGroupsReport(draftFailure, proposedGroups.length, rejectedByReason),
    }
  }

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    // HIGH 2: re-check the lease immediately -- see leaseStillHeld's doc comment above
    // buildCrosswordStage. Same race: a slow worker can still be writing after a retry has taken a
    // new lease.
    if (!(await leaseStillHeld(dbClient, sourceId, leaseId))) {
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
        `insert into connection_groups (id, subject, label) values ($1, $2, $3)
         on conflict (id) do update set label = excluded.label
           where connection_groups.retired_at is null
             and not exists (
               select 1 from connection_board_groups bg where bg.group_id = connection_groups.id
             )`,
        [s.groupId, subject, s.label]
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
