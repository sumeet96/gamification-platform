/**
 * ingest-vault.ts -- CLI restart path for vault ingestion.
 *
 * Slice 5 ("Restart path") of docs/architecture -- see the plan this was built from,
 * `if-it-is-not-polymorphic-summit.md`, "Slice 5" and "The reuse boundary". Drives the SAME
 * reusable generation core the compute function (`neon-functions/content-processor.ts`) uses
 * -- `lib/vault-generation.ts`, `lib/batch/store.ts`, `lib/batch/{sync,gemini}.ts` -- against a
 * LOCAL zip file, so a source stuck mid-run (dead process, killed session) can be resumed from a
 * terminal without re-uploading through the instructor UI.
 *
 *   node --env-file=.env.local scripts/ingest-vault.ts --source=<uuid> --zip=<path> [flags]
 *   node --env-file=.env.local scripts/ingest-vault.ts --help
 *
 * The corpus filter (`corpus: book` frontmatter, `EXCLUDE_FOLDERS`) is load-bearing -- the vault
 * is ~73% research papers and only ~7% book -- and is imported from `lib/vault-config.ts` rather
 * than re-inlined, exactly as both call sites in content-processor.ts already do.
 *
 * `insertClusterOutput`/`normalizePage`/`generateWithRetry` come from `lib/vault-generation-io.ts`,
 * shared with content-processor.ts -- these used to be two independent same-named copies with no
 * shared source (a drift risk exactly like the one that silently dropped the corpus filter for a
 * whole slice once before, `9e82f51`); both call sites now import the one definition.
 */
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Pool } from 'pg'
import { GoogleGenerativeAI } from '@google/generative-ai'

import { loadVaultSnapshot } from '../lib/vault-loader.ts'
import { partitionGraphIntoClusters } from '../lib/vault-cluster.ts'
import { MCQS_PER_CLUSTER, EXCLUDE_FOLDERS } from '../lib/vault-config.ts'
import {
  parseClusterOutput, clustersToWorkItems, computePlanFingerprint,
} from '../lib/vault-generation.ts'
import {
  planRun, commitWorkItem, failWorkItem, markSubmitted, resultIdsFor,
  PlanFingerprintMismatch, type Query,
} from '../lib/batch/store.ts'
import { createSyncProvider } from '../lib/batch/sync.ts'
import { createGeminiBatchProvider } from '../lib/batch/gemini.ts'
import { RateLimiter } from '../lib/rate-limiter.ts'
import { insertClusterOutput, generateWithRetry } from '../lib/vault-generation-io.ts'

// ---------------------------------------------------------------------------------------------
// Argument parsing -- exported so tests can exercise it without touching the network or a DB.
// ---------------------------------------------------------------------------------------------

export type CliOptions = {
  help: boolean
  source: string
  zip: string
  strategy: 'sync' | 'batch'
  resume: boolean
  force: boolean
  dryRun: boolean
  limit?: number
}

export function parseCliArgs(argv: string[]): CliOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      help: { type: 'boolean', default: false },
      source: { type: 'string' },
      zip: { type: 'string' },
      strategy: { type: 'string', default: 'sync' },
      // No off-switch by design: skipping already-done items is the default behaviour of
      // lib/batch/store.ts's planRun, and --force is the only documented way to override it.
      resume: { type: 'boolean', default: true },
      force: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      limit: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  })

  if (values.help) {
    return { help: true, source: '', zip: '', strategy: 'sync', resume: true, force: false, dryRun: false }
  }

  if (typeof values.source !== 'string' || !values.source) {
    throw new Error('--source=<uuid> is required (or pass --help).')
  }
  if (typeof values.zip !== 'string' || !values.zip) {
    throw new Error('--zip=<path> is required (or pass --help).')
  }
  const strategy = values.strategy
  if (strategy !== 'sync' && strategy !== 'batch') {
    throw new Error(`--strategy must be "sync" or "batch", got "${strategy}".`)
  }

  let limit: number | undefined
  if (values.limit !== undefined) {
    const n = Number(values.limit)
    if (!Number.isInteger(n) || n <= 0) {
      throw new Error(`--limit must be a positive integer, got "${values.limit}".`)
    }
    limit = n
  }

  return {
    help: false,
    source: values.source,
    zip: values.zip,
    strategy,
    resume: values.resume !== false,
    force: values.force === true,
    dryRun: values['dry-run'] === true,
    limit,
  }
}

function printUsage() {
  console.log(`
ingest-vault.ts -- CLI restart path for vault ingestion.

Usage:
  node --env-file=.env.local scripts/ingest-vault.ts --source=<uuid> --zip=<path> [flags]

Flags:
  --source=<uuid>        Source row to generate content for. Required.
  --zip=<path>           Local path to the vault zip. Required.
  --strategy=sync|batch  Execution strategy (default: sync).
  --resume               Skip work items already 'done' for this source. Default: true;
                          there is no off-switch -- pass --force to override it instead.
  --force                Re-run items that are already done. Retires EVERY content_item this
                          source has ever produced (retired_reason='superseded') before
                          regenerating -- including items whose key no longer appears in the
                          current plan (e.g. the vault zip changed), not just items matching
                          today's keys -- so a forced re-run cannot orphan stale items that keep
                          serving to students alongside the regenerated set.
  --dry-run              Print the plan (cluster count, work-item count, plan fingerprint, how
                          many would be skipped vs run) and exit. Writes nothing, calls no model.
  --limit=<n>             Cap how many pending work items are processed. For cheap smoke tests.
  --help                 Show this message and exit.

Runs scripts/check-isolation.mjs before any database or model access. Refuses to run a
vault-line branch against the pilot database, and vice versa.
`)
}

// ---------------------------------------------------------------------------------------------
// Plan/resume logic -- pure, exported so tests can exercise it without a DB.
// ---------------------------------------------------------------------------------------------

/** Split work-item keys into what a run would do vs skip. Mirrors the shape of
 *  lib/batch/store.ts's planRun() return value, computed locally so --dry-run can report it
 *  without writing anything (planRun itself always inserts/updates rows). */
export function resolvePlan(
  keys: string[],
  alreadyDone: string[],
  opts: { force: boolean }
): { toRun: string[]; toSkip: string[] } {
  if (opts.force) return { toRun: [...keys], toSkip: [] }
  const doneSet = new Set(alreadyDone)
  return {
    toRun: keys.filter(k => !doneSet.has(k)),
    toSkip: keys.filter(k => doneSet.has(k)),
  }
}

// ---------------------------------------------------------------------------------------------
// Isolation guard -- copied invocation pattern from scripts/cleanup-vault-source.js:63-64.
// ---------------------------------------------------------------------------------------------

function runIsolationGuard() {
  try {
    const out = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./check-isolation.mjs', import.meta.url))],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env }
    )
    process.stdout.write(out)
  } catch (e: any) {
    process.stdout.write(e.stdout || '')
    process.stderr.write(e.stderr || '')
    console.error('\nAborting: isolation check failed. Nothing was touched.')
    process.exit(1)
  }
}

// ---------------------------------------------------------------------------------------------
// Content insertion -- normalizePage/insertClusterOutput/generateWithRetry now live in
// lib/vault-generation-io.ts, shared with content-processor.ts. See the file header.
// ---------------------------------------------------------------------------------------------

function requireEnv(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`${name} must be set (use --env-file=.env.local).`)
  return v
}

// ---------------------------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------------------------

async function fetchPlanState(query: Query, sourceId: string): Promise<{ storedFingerprint: string | null; doneKeys: string[] }> {
  const s = await query('select plan_fingerprint from sources where id = $1', [sourceId])
  const storedFingerprint: string | null = s.rows[0]?.plan_fingerprint ?? null
  const rows = await query(
    `select item_key from generation_work_items where source_id = $1 and status = 'done'`,
    [sourceId]
  )
  const doneKeys = rows.rows.map((r: any) => r.item_key as string)
  return { storedFingerprint, doneKeys }
}

async function runDryRun(args: {
  query: Query
  sourceId: string
  clusterCount: number
  keys: string[]
  fingerprint: string
  force: boolean
  limit?: number
}) {
  const { query, sourceId, clusterCount, keys, fingerprint, force, limit } = args
  // Read-only: two SELECTs, nothing written. This is the ONLY DB access --dry-run performs.
  const { storedFingerprint, doneKeys } = await fetchPlanState(query, sourceId)

  console.log(`\nDry run -- nothing written, no model called.\n`)
  console.log(`clusters         : ${clusterCount}`)
  console.log(`work items       : ${keys.length}`)
  console.log(`plan fingerprint : ${fingerprint}`)

  if (storedFingerprint && storedFingerprint !== fingerprint && !force) {
    console.log(`stored fingerprint: ${storedFingerprint} (DIFFERENT)`)
    console.log(`\nA real run would REFUSE (PlanFingerprintMismatch): the plan changed since the`)
    console.log(`last run against this source, so previously-done items are not comparable.`)
    console.log(`Pass --force to discard the old plan and start over.`)
    return
  }

  const { toRun, toSkip } = resolvePlan(keys, doneKeys, { force })
  const capped = limit ? toRun.slice(0, limit) : toRun
  console.log(`already done     : ${toSkip.length}${force && toSkip.length ? ' (would be retired and re-run because --force)' : ''}`)
  console.log(`would run        : ${capped.length}${limit && capped.length < toRun.length ? ` (limited from ${toRun.length} by --limit=${limit})` : ''}`)
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
  let opts: CliOptions
  try {
    opts = parseCliArgs(process.argv.slice(2))
  } catch (e: any) {
    console.error(`\n${e.message}\n`)
    printUsage()
    process.exitCode = 2
    return
  }

  if (opts.help) {
    printUsage()
    return
  }

  // Mandatory, before any DB or model access -- the only guard against a generation run landing
  // in the pilot database. Exits non-zero on failure.
  runIsolationGuard()

  const zipBuffer = await readFile(opts.zip)

  // The corpus filter is load-bearing, not a nicety -- see the file header and
  // content-processor.ts:394. Both call sites there pass this; so does this one.
  const graph = await loadVaultSnapshot(zipBuffer, opts.source, {
    frontmatter: { field: 'corpus', allow: ['book'], missingPolicy: 'exclude' },
    excludeFolders: EXCLUDE_FOLDERS,
  })
  const clusters = partitionGraphIntoClusters(graph)
  const workItems = clustersToWorkItems(clusters)
  const keys = workItems.map(w => w.key)
  const fingerprint = computePlanFingerprint(keys, { mcqsPerCluster: MCQS_PER_CLUSTER })

  const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL_UNPOOLED or DATABASE_URL must be set (use --env-file=.env.local).')
  }
  const pool = new Pool({ connectionString })
  const query: Query = (sql, params) => pool.query(sql, params as any[])

  try {
    if (opts.dryRun) {
      await runDryRun({
        query, sourceId: opts.source, clusterCount: clusters.length, keys, fingerprint,
        force: opts.force, limit: opts.limit,
      })
      return
    }

    const sourceRows = await query('select subject from sources where id = $1', [opts.source])
    if (sourceRows.rows.length === 0) {
      throw new Error(`source ${opts.source} not found. Create it (via the upload flow) before running the CLI restart path.`)
    }
    const subject = sourceRows.rows[0].subject

    if (opts.force) {
      // No itemKeys: a plan change (the zip changed so old keys {A,B} become {A,C}) means the
      // NEW plan's keys ({A,C}) are not the full set of what the OLD plan produced. Scoping this
      // to `keys` retired only A's ids and left B's orphaned -- serving to students forever, with
      // no second chance once planRun's force branch deletes B's generation_work_items row below.
      // Retiring EVERY result id this source has ever recorded, regardless of which key produced
      // it, is what makes --force exact instead of leaky. Must run BEFORE planRun (below), which
      // is what deletes the rows resultIdsFor reads from.
      const priorIds = await resultIdsFor(query, { sourceId: opts.source })
      if (priorIds.length > 0) {
        await query(
          `update content_items set retired_at = now(), retired_reason = 'superseded'
             where id = any($1) and retired_at is null`,
          [priorIds]
        )
        console.log(`--force: retired ${priorIds.length} previously generated content_item(s).`)
      }
    }

    let plan: { pending: string[]; alreadyDone: string[] }
    try {
      plan = await planRun(query, { sourceId: opts.source, keys, fingerprint, force: opts.force })
    } catch (e) {
      if (e instanceof PlanFingerprintMismatch) {
        console.error(`\nRefusing to run: ${e.message}\n`)
        process.exitCode = 1
        return
      }
      throw e
    }

    if (plan.alreadyDone.length > 0) {
      console.log(`Resuming: ${plan.alreadyDone.length} item(s) already done, ${plan.pending.length} pending.`)
    }
    const pending = opts.limit ? plan.pending.slice(0, opts.limit) : plan.pending
    if (opts.limit && pending.length < plan.pending.length) {
      console.log(`--limit=${opts.limit}: processing ${pending.length} of ${plan.pending.length} pending item(s).`)
    }
    if (pending.length === 0) {
      console.log('Nothing to do.')
      return
    }

    const clustersByKey = new Map(clusters.map(c => [c.hubLocator, c]))
    const pendingSet = new Set(pending)
    const toSubmit = workItems.filter(w => pendingSet.has(w.key))

    if (opts.strategy === 'batch') {
      const provider = createGeminiBatchProvider({
        apiKey: requireEnv('GEMINI_API_KEY'),
        model: process.env.GEMINI_MODEL || 'gemini-3.7-flash',
        displayNamePrefix: `vault-${opts.source}`,
      })
      const ref = await provider.submit(toSubmit)
      await markSubmitted(query, { sourceId: opts.source, itemKeys: toSubmit.map(w => w.key), jobRef: ref.id })
      await query(
        `update sources set batch_job_id = $2, processing_message = $3, processing_updated_at = now() where id = $1`,
        [opts.source, ref.id, `Batch submitted: ${toSubmit.length} cluster(s), awaiting results`]
      )
      console.log(`Batch submitted ${toSubmit.length} item(s) as job ${ref.id}.`)
      console.log(`Run the sweep (POST /sweep, or the GitHub Actions schedule) to ingest results.`)
      return
    }

    // sync strategy
    const genAI = new GoogleGenerativeAI(requireEnv('GEMINI_API_KEY'))
    // Captured once, so the model recorded on a row is the one that actually generated it even if
    // GEMINI_MODEL changes between this and a later invocation.
    const modelName = process.env.GEMINI_MODEL || 'gemini-3.7-flash'
    const model = genAI.getGenerativeModel({ model: modelName })
    const rateLimiter = new RateLimiter(14, 900000)

    const provider = createSyncProvider({
      concurrency: 4,
      wait: tokens => rateLimiter.wait(tokens),
      onProgress: (done, total) => console.log(`  generating ${done}/${total}`),
      generate: prompt => generateWithRetry(() => model.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }).then((res: any) => res.response.text())),
    })

    const ref = await provider.submit(toSubmit)
    const results = await provider.results(ref)

    let done = 0
    let failed = 0
    for (const r of results) {
      if (!r.ok) {
        await failWorkItem(query, { sourceId: opts.source, itemKey: r.key, error: r.error })
        failed++
        continue
      }
      const cluster = clustersByKey.get(r.key)
      if (!cluster) {
        await failWorkItem(query, { sourceId: opts.source, itemKey: r.key, error: 'cluster not found for this key' })
        failed++
        continue
      }
      const out = parseClusterOutput(r.text, cluster)
      for (const w of out.warnings) console.warn(`  ${w}`)
      if (out.parseFailed) {
        // A parse failure must not commit as an empty success: see ClusterOutput.parseFailed.
        // Recorded via failWorkItem (not thrown into the try/catch below) so it is retried on
        // the next --resume rather than aborting the whole run.
        await failWorkItem(query, { sourceId: opts.source, itemKey: r.key, error: out.warnings.join('; ') || 'response could not be parsed' })
        failed++
        continue
      }

      // Each item gets its OWN connection: BEGIN/INSERT/COMMIT issued through pool.query could
      // land on different connections, silently breaking the transaction commitWorkItem relies on.
      const itemClient = await pool.connect()
      try {
        const itemQuery: Query = (sql, params) => itemClient.query(sql, params as any[])
        await commitWorkItem(itemQuery, {
          sourceId: opts.source, itemKey: r.key,
          write: () => insertClusterOutput(itemClient, opts.source, subject, out, modelName),
        })
        done++
      } catch (e: any) {
        await failWorkItem(query, { sourceId: opts.source, itemKey: r.key, error: String(e?.message ?? e) })
        failed++
      } finally {
        itemClient.release()
      }
    }
    console.log(`Done: ${done} item(s) committed, ${failed} failed.`)

    // Finalise only once nothing is left pending -- a --limit smoke test intentionally leaves
    // items pending and must not report the source ready/failed prematurely.
    const tally = await query(
      `select status, count(*)::int n from generation_work_items where source_id = $1 group by status`,
      [opts.source]
    )
    const counts: Record<string, number> = {}
    for (const row of tally.rows) counts[row.status] = row.n
    if ((counts.pending ?? 0) === 0) {
      const inserted = await query(
        `select count(*)::int n from content_items where source_id = $1 and retired_at is null`, [opts.source])
      const totalItems = inserted.rows[0].n
      const failedCount = counts.failed ?? 0
      const msg = `${totalItems} item(s); work items done ${counts.done ?? 0}, failed ${failedCount}`
      await query(
        `update sources set status = $2, processing_message = $3, processing_updated_at = now() where id = $1`,
        [opts.source, totalItems === 0 || failedCount > 0 ? 'failed' : 'ready', msg]
      )
      console.log(`Source finalised: ${msg}`)
    } else {
      console.log(`${counts.pending} work item(s) still pending; source status left unchanged.`)
    }
  } finally {
    await pool.end()
  }
}

// Only run when invoked directly (`node scripts/ingest-vault.ts ...`), not when imported by tests.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch(err => {
    console.error('\nFAILED:', err?.message ?? err)
    process.exitCode = 1
  })
}
