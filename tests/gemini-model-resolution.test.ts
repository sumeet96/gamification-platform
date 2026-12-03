import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createClient, DEFAULT_GEMINI_MODEL, resolveGeminiModel } from '../scripts/lib/llm-client.mjs'

function withEnv(vars: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const previous = new Map<string, string | undefined>()
  for (const [k, v] of Object.entries(vars)) {
    previous.set(k, process.env[k])
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of previous.entries()) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
    })
}

test('resolveGeminiModel falls back to rolling gemini-flash-latest when unset or blank', async () => {
  await withEnv({ GEMINI_MODEL: undefined }, () => {
    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-flash-latest')
    assert.equal(resolveGeminiModel(), 'gemini-flash-latest')
    assert.equal(resolveGeminiModel('   '), 'gemini-flash-latest')
  })

  await withEnv({ GEMINI_MODEL: '   ' }, () => {
    assert.equal(resolveGeminiModel(), 'gemini-flash-latest')
  })
})

test('resolveGeminiModel honors GEMINI_MODEL env and lets an explicit model win', async () => {
  await withEnv({ GEMINI_MODEL: 'gemini-flash-lite-latest' }, () => {
    assert.equal(resolveGeminiModel(), 'gemini-flash-lite-latest')
    assert.equal(resolveGeminiModel('gemini-pro-latest'), 'gemini-pro-latest')
  })
})

test('createClient("gemini") routes to gemini-flash-latest automatically when GEMINI_MODEL is unset', async () => {
  const originalFetch = globalThis.fetch
  const urls: string[] = []
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url))
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }),
    }
  }) as typeof fetch

  try {
    await withEnv({ GEMINI_API_KEY: 'test-key', GEMINI_MODEL: undefined }, async () => {
      const client = createClient('gemini')
      assert.equal(client.model, 'gemini-flash-latest')
      await client.generateJSON({ ref: null, prompt: 'ping', schema: { type: 'object' } })
      assert.equal(urls.length, 1)
      assert.match(urls[0], /\/models\/gemini-flash-latest:generateContent\?key=test-key$/)
    })
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('neon-functions/content-processor.ts has no hardcoded numbered gemini model ID', () => {
  const src = readFileSync(new URL('../neon-functions/content-processor.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /['"`]gemini-\d+(?:\.\d+)?-[^'"`]+['"`]/)
  assert.match(src, /getGenerativeModel\(\{\s*model:\s*resolveGeminiModel\(\)\s*\}\)/)
})
