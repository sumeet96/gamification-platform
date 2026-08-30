/**
 * The vault generation core: turning clusters into prompts, and model output back
 * into content rows. Extracted from neon-functions/content-processor.ts so that the
 * compute function, a CLI, and both execution strategies (sync and batch) share one
 * implementation rather than three drifting copies.
 *
 * Everything here is PURE -- no database, no network, no S3, no `@google/*`. That is
 * what makes it testable under `node --test` with plain values, and what lets the
 * caller decide whether a prompt is answered immediately or by a batch job returning
 * in 24 hours.
 *
 * This module is the adapter between vault-land (clusters, locators) and batch-land
 * (`WorkItem`, `BatchResult`). `lib/batch/` stays ignorant of both.
 */
import type { VaultCluster } from './vault-cluster.ts'
import type { VaultChunk } from './vault-loader.ts'
import type { WorkItem } from './batch/types.ts'
import { MCQS_PER_CLUSTER } from './vault-config.ts'

export type GeneratedQuestion = {
  topic?: string
  difficulty?: unknown
  prompt?: string
  options?: unknown
  answer?: unknown
  why_this_difficulty?: string
  locator: string | null
  source_excerpt?: string
  clusterKey: string
}

export type GeneratedTerm = {
  term?: string
  /** The definition line. Both glossary prompts ask the model for `gloss`, but the column is
   *  `clue` and content_items_term_definition_complete_check requires it NOT NULL -- so a term
   *  with only `gloss` set fails the insert. Normalised here so neither caller has to remember. */
  clue?: string
  gloss?: string
  locator: string | null
  source_excerpt?: string
  clusterKey: string
}

export type ClusterOutput = {
  questions: GeneratedQuestion[]
  terms: GeneratedTerm[]
  /** Non-fatal problems worth surfacing without failing the whole item. */
  warnings: string[]
  /** True only when the response could not be parsed at all -- invalid JSON, or JSON that
   *  is not an object -- as opposed to a well-formed response that legitimately contains zero
   *  questions and zero terms, or one where an individual item (e.g. a term with no clue) was
   *  skipped. Callers MUST treat this as a failure (failWorkItem, or throw so the caller's own
   *  transaction rolls back and the item is marked failed) rather than committing an empty
   *  result as `done`: a swallowed parse failure and a genuine zero-yield cluster are otherwise
   *  indistinguishable in generation_work_items, and the former is permanently unrecoverable
   *  once --resume treats it as already done.  */
  parseFailed: boolean
}

export type PromptOptions = {
  mcqsPerCluster?: number
}

/** Render a cluster's chunks as the model sees them. The `[Locator: ...]` markers are
 *  load-bearing: they are the only way the model can cite provenance, and
 *  `parseClusterOutput` validates every returned locator against exactly this set. */
export function renderClusterContent(chunks: VaultChunk[]): string {
  return chunks.map(c => `--- [Locator: ${c.locator}] ---\n${c.content}\n`).join('\n')
}

export function buildClusterPrompt(cluster: VaultCluster, opts: PromptOptions = {}): string {
  const mcqs = opts.mcqsPerCluster ?? MCQS_PER_CLUSTER
  return `
Analyze the following cluster of interconnected concepts from a knowledge graph.
Perform TWO tasks:
1. Generate up to ${mcqs} cognitively demanding, scenario-based multiple-choice questions. Focus on synthesis and application, not recall.
2. Build a CONCEPT GLOSSARY extracting key definitions from the text.

Output strictly as a JSON object matching this schema:
{
"questions": [
  {
    "topic": "The general topic",
    "difficulty": 3,
    "prompt": "The question text",
    "options": ["Option A", "Option B", "Option C", "Option D"],
    "answer": 0,
    "why_this_difficulty": "Why this is a 3",
    "locator": "...",
    "source_excerpt": "..."
  }
],
"terms": [
  {
    "term": "...",
    "gloss": "...",
    "locator": "...",
    "source_excerpt": "..."
  }
]
}

Source Material:
${renderClusterContent(cluster.chunks)}
`
}

/**
 * Parse one cluster's model output.
 *
 * The provenance rule: a `locator` is kept ONLY if it is one of the locators that were
 * sent to the model in this cluster. Anything else -- a hallucinated citation, or a real
 * locator that belongs to a DIFFERENT cluster -- is nulled rather than rejected, because
 * an over-strict gate destroys yield as surely as a loose one lets bad data through.
 * Downstream serving already treats a null locator as "no provenance".
 *
 * Never throws: a malformed response yields an empty result plus a warning, so one bad
 * cluster cannot abort a run of 167.
 */
export function parseClusterOutput(text: string, cluster: VaultCluster): ClusterOutput {
  const out: ClusterOutput = { questions: [], terms: [], warnings: [], parseFailed: false }
  const clusterKey = cluster.hubLocator

  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    out.warnings.push(`cluster ${clusterKey}: response was not valid JSON`)
    out.parseFailed = true
    return out
  }
  if (!parsed || typeof parsed !== 'object') {
    out.warnings.push(`cluster ${clusterKey}: response was not a JSON object`)
    out.parseFailed = true
    return out
  }

  const validLocators = new Set(cluster.chunks.map(c => c.locator))
  const scrub = (v: unknown): string | null =>
    typeof v === 'string' && validLocators.has(v) ? v : null

  if (Array.isArray(parsed.questions)) {
    for (const item of parsed.questions) {
      if (!item || typeof item !== 'object') continue
      out.questions.push({ ...item, locator: scrub(item.locator), clusterKey })
    }
  } else if ('questions' in parsed) {
    out.warnings.push(`cluster ${clusterKey}: "questions" was present but not an array`)
  }

  if (Array.isArray(parsed.terms)) {
    for (const item of parsed.terms) {
      if (!item || typeof item !== 'object') continue
      // `gloss` is what the prompt asks for; `clue` is what the column is called and what the
      // NOT NULL check constraint enforces. Without this every term insert violates
      // content_items_term_definition_complete_check.
      const clue = typeof item.clue === 'string' && item.clue.trim() ? item.clue
                 : (typeof item.gloss === 'string' && item.gloss.trim() ? item.gloss : undefined)
      if (!clue) { out.warnings.push(`cluster ${clusterKey}: term "${item.term}" has no clue/gloss, skipped`); continue }
      out.terms.push({ ...item, clue, locator: scrub(item.locator), clusterKey })
    }
  } else if ('terms' in parsed) {
    out.warnings.push(`cluster ${clusterKey}: "terms" was present but not an array`)
  }

  return out
}

/** The vault-land -> batch-land adapter. `key` is `cluster.hubLocator`, which is unique
 *  and stable across re-runs of the same zip (hubs are deduped by `assignedAsHub`; tail
 *  clusters are keyed `composite:<folder>:<first-locator>`). That stability is what makes
 *  resume and batch reconciliation possible. */
export function clustersToWorkItems(clusters: VaultCluster[], opts: PromptOptions = {}): WorkItem[] {
  return clusters.map(cluster => ({
    key: cluster.hubLocator,
    prompt: buildClusterPrompt(cluster, opts),
    meta: { chunkCount: cluster.chunks.length },
  }))
}

/** Fingerprint of a generation plan: the work-item keys plus the settings that decide what
 *  a key MEANS. If this changes, previously-completed items are not comparable to the new
 *  plan and a resume must refuse rather than silently skip clusters that have been
 *  redefined. Deliberately synchronous and dependency-free so it runs anywhere. */
export function computePlanFingerprint(keys: string[], config: Record<string, unknown>): string {
  const canonical = JSON.stringify({
    keys: [...keys].sort(),
    config: Object.fromEntries(Object.entries(config).sort(([a], [b]) => a.localeCompare(b))),
  })
  // cyrb53: two interleaved 32-bit rounds, combined into a 53-bit value that stays
  // inside Number's safe integer range. Not cryptographic -- this detects accidental
  // drift, not tampering -- and avoids both BigInt (tsconfig targets below ES2020) and
  // node:crypto, so the module runs unchanged in any environment.
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}
