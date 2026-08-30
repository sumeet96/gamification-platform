/**
 * The vault generation core's IMPURE half: DB writes and model-call retries.
 *
 * Sibling to `lib/vault-generation.ts`, which stays deliberately pure (no database, no
 * network, no `@google/*`) so it can be unit-tested with plain values. This file is the other
 * side of the same core -- the parts that actually write rows and actually call the model --
 * and it exists because `insertClusterOutput`, `normalizePage` and `generateWithRetry` had
 * drifted into two independent, same-named copies with no shared source:
 * `neon-functions/content-processor.ts` (used by both its sweep-reconciliation route and its
 * own synchronous per-cluster loop, which had inlined a THIRD copy of the insert logic rather
 * than calling the first) and `scripts/ingest-vault.ts` (the CLI restart path). Two/three
 * copies of insert logic drifting apart is exactly how the corpus filter silently vanished for
 * an entire slice once before (`9e82f51`) -- not the same bug, but the same shape of risk.
 *
 * Dependencies are injected, never imported directly: a bare `{ query(sql, params) }` shape for
 * the DB (the same duck-typed contract `scripts/ingest-vault.ts` already used, and compatible
 * with `lib/batch/store.ts`'s `Query` without importing it -- this file pulls in neither `pg`
 * nor `lib/batch/`), and a plain `() => Promise<string>` thunk for whatever model call the
 * caller wants retried. Callers own `@google/generative-ai`, S3 and Hono; this file owns none
 * of them. `lib/batch/` itself stays ignorant of vaults and clusters -- this module is NOT
 * placed there for the same reason.
 */

// Cross-boundary import, same mechanism content-processor.ts already relies on (see its own
// comment above this same import): a plain relative import of a script module. Shared rather
// than reimplemented so the source-leak pattern list cannot drift a third way.
import { validateQuestions } from '../scripts/lib/questions-validate.mjs'
import { randomBytes } from 'node:crypto'

/** Minimal DB surface every caller's `pg` client (or transaction client) already satisfies. */
export type DbClient = { query: (sql: string, params?: unknown[]) => Promise<any> }

export type ClusterOutput = { questions: any[]; terms: any[] }

/**
 * The one shape a `page` value must have to reach the DB or the validator: a positive integer
 * that fits Postgres `int4`. Gemini is prompted for a page number but nothing enforces its
 * type, so it can come back as a numeric string, a non-numeric string, a float, zero,
 * negative, or absurdly large -- `Number.isInteger` alone admits 0/negatives and lets an
 * out-of-range value (e.g. 1e12) reach the `page int` column, where Postgres throws 22003 and
 * rolls back the whole batch. Returns `undefined` for anything not usable so the caller can
 * drop the key/fall back to NULL rather than pass a bad value through.
 */
export function normalizePage(value: unknown): number | undefined {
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

/**
 * Insert one cluster/work-item's parsed output and return the ids written. Shared by every call
 * site so the gloss/clue defect that made every term insert fail (38 of 39 clusters, one real
 * deployment run) cannot recur from two definitions silently diverging. Runs inside the
 * caller's transaction (`lib/batch/store.ts`'s `commitWorkItem`, or the sweep's own
 * BEGIN/COMMIT) -- throwing rolls the item back and leaves it resumable.
 *
 * `subject` is a required parameter rather than fetched here. The two prior copies disagreed:
 * content-processor.ts's queried it itself on every single call, off the module-level `pool`
 * rather than the transaction's own client (an extra, redundant round trip per cluster);
 * scripts/ingest-vault.ts's took it as a parameter. This keeps the ingest-vault.ts shape --
 * no hidden query, no assumption about what `client` can reach -- and both call sites below
 * fetch/cache `subject` once themselves and pass it in, which reproduces the exact insert
 * behaviour of both prior copies (same columns, same values, same generated ids).
 */
export async function insertClusterOutput(
  client: DbClient,
  sourceId: string,
  subject: string,
  out: ClusterOutput,
  // The model that actually produced `out`, threaded from the caller's own generation call --
  // never re-read from process.env here, which can differ from what generated this particular
  // batch if the env changed mid-run or a caller passed an explicit model (see the caller's own
  // comment). `null` is honest when a call site genuinely cannot know it; never invent a value.
  generatorModel: string | null
): Promise<string[]> {
  const ids: string[] = []

  for (const q of out.questions as any[]) {
    if (q && typeof q === 'object' && 'page' in q) {
      const n = normalizePage(q.page)
      if (n === undefined) delete q.page
      else q.page = n
    }
  }
  const { passed, rejected } = validateQuestions(out.questions) as {
    passed: any[]
    rejected: { index: number; rule: string; quote: string }[]
  }
  for (const r of rejected) console.warn(`  rejected [${r.index}] ${r.rule}: ${r.quote}`)

  for (const q of passed) {
    const id = 'itm_' + randomHex()
    await client.query(
      `INSERT INTO content_items (id, source_id, subject, kind, stem, options, answer, page, locator, source_excerpt, generator_model, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())`,
      [id, sourceId, subject, 'mcq', q.prompt, JSON.stringify(q.options), q.answer.toString(),
       normalizePage(q.page) ?? null,
       typeof q.locator === 'string' && q.locator.trim() ? q.locator : null,
       typeof q.source_excerpt === 'string' && q.source_excerpt.trim() ? q.source_excerpt : null,
       generatorModel]
    )
    ids.push(id)
  }
  for (const t of out.terms as any[]) {
    const id = 'itm_' + randomHex()
    await client.query(
      `INSERT INTO content_items (id, source_id, subject, kind, term, clue, example_sentence, variants, distractors, cognitive_level, page, locator, source_excerpt, generator_model, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NOW())`,
      [id, sourceId, subject, 'term_definition', t.term, t.clue ?? t.gloss, t.example_sentence,
       JSON.stringify(t.variants || []), JSON.stringify(t.distractors || []), t.cognitive_level,
       normalizePage(t.page) ?? null,
       typeof t.locator === 'string' && t.locator.trim() ? t.locator : null,
       typeof t.source_excerpt === 'string' && t.source_excerpt.trim() ? t.source_excerpt : null,
       generatorModel]
    )
    ids.push(id)
  }
  return ids
}

// A tiny local helper rather than threading an id generator through every caller: both prior
// copies generated content_item ids exactly this way (`node:crypto`, not a package), and
// nothing about it needs to be injectable.
function randomHex(): string {
  return randomBytes(8).toString('hex')
}

/**
 * Retry contract shared by both pipelines: 5xx/429/timeouts are transient upstream failures (a
 * verification run on 29 Aug 2026 lost all 39 clusters to a single `503 This model is currently
 * experiencing high demand` each, one attempt) and worth retrying with exponential backoff plus
 * jitter; anything else is our fault and is not retried.
 *
 * `call` must do the actual model request AND extract the text itself -- this file must not
 * import `@google/generative-ai` to know the shape of a `GenerateContentResult`, so the caller
 * hands over a thunk that already resolves to the string `generateWithRetry` will hand back (or
 * parse) downstream. `sleep` is injectable so a test can drive the retry loop without waiting on
 * real backoff delays; it defaults to a real `setTimeout`.
 */
export async function generateWithRetry(
  call: () => Promise<string>,
  opts: {
    label?: string
    maxAttempts?: number
    log?: (msg: string) => void
    sleep?: (ms: number) => Promise<void>
  } = {}
): Promise<string> {
  const maxAttempts = opts.maxAttempts ?? 4
  const log = opts.log ?? ((m: string) => console.warn(m))
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)))
  let lastErr: any
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await call()
    } catch (err: any) {
      lastErr = err
      const msg = String(err?.message ?? err)
      const transient = /(429|500|502|503|504)/.test(msg)
        || /timeout|aborted|ECONNRESET|fetch failed|high demand|overloaded/i.test(msg)
      if (!transient || attempt === maxAttempts) throw err
      const backoff = Math.min(30000, 2000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 1000)
      log(`${opts.label ? opts.label + ': ' : ''}attempt ${attempt} failed (${msg.slice(0, 80)}), retrying in ${backoff}ms`)
      await sleep(backoff)
    }
  }
  throw lastErr
}
