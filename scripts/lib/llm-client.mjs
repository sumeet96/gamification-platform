// One provider-agnostic client for document-grounded, schema-constrained generation.
//
// CLAUDE.md requires all LLM calls to go through a single adapter with a fallback chain. That rule
// earned itself on 31 Jul 2026, when Gemini prepayment credits ran out mid-session and every
// generation path died with a 429. Switching providers is now a flag, not a rewrite.
//
// Both providers here read a PDF natively, rendering pages as images. That matters because these
// decks average ~62 characters of extractable text per page with the real content baked into
// images (docs/architecture/generator-spec.md).
//
// Student data must never reach a Chinese-hosted endpoint (CLAUDE.md). Nothing here is student
// data — course material only — but the rule is why this file has an explicit provider list rather
// than a generic base-URL knob.

import { readFileSync } from 'node:fs'

/** Load .env.local into process.env without a dependency. Existing env wins.
 *  Resolved from THIS file's location, not the caller's — callers live at different depths under
 *  scripts/, and a caller-relative path silently found nothing and reported a missing variable. */
export function loadEnv() {
  try {
    const txt = readFileSync(new URL('../../.env.local', import.meta.url), 'utf8')
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  } catch { /* rely on shell env */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Retry 429/5xx with exponential backoff. A 4xx that is not 429 is a bug in our request — fail
 *  fast rather than hammer the endpoint. */
async function withRetry(label, fn, attempts = 6) {
  for (let i = 0; ; i++) {
    const res = await fn()
    if (res.ok) return res
    const body = await res.text()
    const retryable = res.status === 429 || res.status >= 500
    if (!retryable || i >= attempts) {
      throw new Error(`${label} ${res.status}: ${body.slice(0, 300)}`)
    }
    await sleep(Math.min(60000, 2000 * 2 ** i))
  }
}

/** Gemini wants uppercase type names and rejects `additionalProperties`; OpenAI strict mode
 *  requires it. Author schemas once in OpenAI form and translate here.
 *
 *  Second gap, hit for the first time by crossword clue minting on 17 Aug 2026: OpenAI's JSON
 *  Schema strict mode accepts `type: [T, 'null']` for a nullable field (CLUE_SCHEMA in
 *  crossword-author.mjs uses it on `clue` and `reason`); Gemini's `response_schema` follows the
 *  OpenAPI 3.0 subset, which has no `type` array at all -- it 400s with "Proto field is not
 *  repeating, cannot start list." Convert `type: [T, 'null']` (either order) into `type: T` plus
 *  `nullable: true`, at any depth, so a caller writes one schema and both providers work -- the
 *  fix belongs here, not in whichever schema happens to hit it first, or the next optional field
 *  in the next caller repeats this outage. A genuine union (more than one non-null type) can't be
 *  expressed this way; throw a clear error naming the property rather than send a request that
 *  will 400 with an opaque proto message. `path` is for that error message only. */
export function toGeminiSchema(node, path = '(root)') {
  if (Array.isArray(node)) return node.map((v) => toGeminiSchema(v, path))
  if (!node || typeof node !== 'object') return node
  const out = {}
  for (const [k, v] of Object.entries(node)) {
    if (k === 'additionalProperties') continue
    if (k === 'type' && Array.isArray(v)) {
      const nonNull = v.filter((t) => t !== 'null')
      if (nonNull.length !== 1) {
        throw new Error(`Gemini schema: "${path}" has type union [${v.join(', ')}] -- Gemini's response_schema can express a single type plus optional null, not a genuine union.`)
      }
      out.type = nonNull[0].toUpperCase()
      if (nonNull.length !== v.length) out.nullable = true
      continue
    }
    if (k === 'type' && typeof v === 'string') { out.type = v.toUpperCase(); continue }
    if (k === 'properties' && v && typeof v === 'object') {
      const props = {}
      for (const [propName, propSchema] of Object.entries(v)) props[propName] = toGeminiSchema(propSchema, propName)
      out.properties = props
      continue
    }
    out[k] = toGeminiSchema(v, path)
  }
  return out
}

/** Rolling Google AI Studio alias that tracks the latest Flash release automatically. */
export const DEFAULT_GEMINI_MODEL = 'gemini-flash-latest'

/**
 * Resolve the Gemini API model identifier.
 * Precedence: explicit argument > `process.env.GEMINI_MODEL` > `gemini-flash-latest`.
 *
 * @param {string} [explicitModel]
 * @returns {string}
 */
export function resolveGeminiModel(explicitModel) {
  const fromArg = typeof explicitModel === 'string' ? explicitModel.trim() : ''
  if (fromArg) return fromArg
  const fromEnv = typeof process.env.GEMINI_MODEL === 'string' ? process.env.GEMINI_MODEL.trim() : ''
  return fromEnv || DEFAULT_GEMINI_MODEL
}

const PROVIDERS = {
  openai: {
    defaultModel: 'gpt-5-mini',
    keyVar: 'OPENAI_API_KEY',
    async uploadPdf(path, key) {
      const fd = new FormData()
      fd.append('purpose', 'user_data')
      fd.append('file', new Blob([readFileSync(path)], { type: 'application/pdf' }), 'source.pdf')
      const res = await withRetry('OpenAI upload', () => fetch('https://api.openai.com/v1/files', {
        method: 'POST', headers: { authorization: `Bearer ${key}` }, body: fd,
      }))
      return (await res.json()).id
    },
    async deleteFile(ref, key) {
      await fetch(`https://api.openai.com/v1/files/${ref}`, { method: 'DELETE', headers: { authorization: `Bearer ${key}` } })
    },
    async generateJSON({ ref, prompt, schema, model, key, temperature }) {
      // gpt-5* reject any temperature but their default of 1 ("Unsupported value: 'temperature'"),
      // so the field must be omitted rather than set. Sending it is a hard 400, not a warning.
      // Consequence worth knowing: a gpt-5 run samples at 1 while a gpt-4.1 run samples at whatever
      // was passed, so output from the two is not drawn under the same regime and should not be
      // pooled or compared item-for-item without saying so.
      //
      // `ref` is OPTIONAL as of 7 Aug 2026 (scripts/mint-connections-tiles.mjs, package A5): every
      // caller before this one grounded generation in an uploaded PDF, but Connections' clue-writing
      // pass grounds in a plain-text excerpt already extracted into spike-data/ instead -- there is
      // no PDF to upload for a one-paragraph excerpt. Every existing caller still passes a real
      // `ref` and gets the exact same request shape as before; only a caller that passes `ref: null`
      // (or omits it) gets the file-free path.
      const content = [{ type: 'input_text', text: prompt }]
      if (ref) content.unshift({ type: 'input_file', file_id: ref })
      const body = {
        model,
        input: [{ role: 'user', content }],
        text: { format: { type: 'json_schema', name: 'result', strict: true, schema } },
      }
      if (!/^gpt-5/.test(model)) body.temperature = temperature
      const res = await withRetry('OpenAI', () => fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      }))
      const data = await res.json()
      const text = (data.output ?? []).flatMap((o) => o.content ?? [])
        .filter((c) => c.type === 'output_text').map((c) => c.text).join('')
      if (!text) throw new Error(`OpenAI returned no text (status ${data.status ?? 'ok'})`)
      return { data: JSON.parse(text), usage: { in: data.usage?.input_tokens, out: data.usage?.output_tokens } }
    },
  },

  gemini: {
    defaultModel: () => resolveGeminiModel(),
    keyVar: 'GEMINI_API_KEY',
    // Inline base64 rather than the Files API: one deck is a few MB, well inside the request
    // limit, and it removes a 48-hour file lifetime from the failure surface.
    async uploadPdf(path) { return readFileSync(path).toString('base64') },
    async deleteFile() { /* nothing uploaded */ },
    async generateJSON({ ref, prompt, schema, model, key, temperature }) {
      // `ref` is OPTIONAL as of 17 Aug 2026 (see the matching comment on the OpenAI branch above):
      // scripts/author-crossword-boards.mjs's clue-minting pass grounds in `content_items.clue`
      // text already in the prompt, not a PDF, so there is nothing to attach. Every existing caller
      // still passes a real `ref` and gets the exact same request shape as before; only a caller
      // that passes `ref: null` (or omits it) gets the file-free path.
      const parts = [{ text: prompt }]
      if (ref) parts.unshift({ inline_data: { mime_type: 'application/pdf', data: ref } })
      const res = await withRetry('Gemini', () => fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts }],
            generationConfig: {
              temperature,
              responseMimeType: 'application/json',
              responseSchema: toGeminiSchema(schema),
            },
          }),
        }))
      const data = await res.json()
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text
      if (!text) throw new Error('Gemini returned no text')
      return { data: JSON.parse(text), usage: { in: data.usageMetadata?.promptTokenCount, out: data.usageMetadata?.candidatesTokenCount } }
    },
  },
}

/**
 * @param {'openai'|'gemini'} provider
 * @param {{model?: string, temperature?: number}} opts
 */
export function createClient(provider, { model, temperature = 0.7 } = {}) {
  const spec = PROVIDERS[provider]
  if (!spec) throw new Error(`Unknown provider "${provider}". Known: ${Object.keys(PROVIDERS).join(', ')}`)
  const key = process.env[spec.keyVar]
  if (!key) throw new Error(`Missing ${spec.keyVar} — set it in .env.local or the shell.`)
  const explicit = typeof model === 'string' ? model.trim() : ''
  const defaultModel = typeof spec.defaultModel === 'function' ? spec.defaultModel() : spec.defaultModel
  const resolved = explicit || defaultModel
  if (!resolved) throw new Error(`No model for "${provider}". Pass --model or configure a default.`)

  return {
    provider,
    model: resolved,
    uploadPdf: (path) => spec.uploadPdf(path, key),
    deleteFile: (ref) => spec.deleteFile(ref, key),
    generateJSON: ({ ref, prompt, schema }) =>
      spec.generateJSON({ ref, prompt, schema, model: resolved, key, temperature }),
  }
}
