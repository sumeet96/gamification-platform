// scripts/lib/llm-client.mjs's Gemini branch used to build its request parts unconditionally
// including `inline_data` derived from `ref`, even when `ref` was null (author-crossword-boards.mjs
// passes `ref: null` for clue minting, which grounds in `content_items.clue` text already in the
// prompt, not a PDF). The OpenAI branch already tolerated `ref: null`; this guards that the Gemini
// branch now matches it, and that a real `ref` still produces the exact same request shape as
// before the fix.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClient } from '../scripts/lib/llm-client.mjs'

const REAL_KEY = 'test-gemini-key'

type Call = { url: string; body: any }

function withStubbedFetch(fn: (calls: Call[]) => Promise<void>) {
  const original = globalThis.fetch
  const calls: Call[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(init.body as string) })
    return {
      ok: true,
      json: async () => ({
        candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
      }),
    }
  }) as typeof fetch
  return fn(calls).finally(() => { globalThis.fetch = original })
}

test('Gemini: ref null omits inline_data entirely, parts has exactly the text prompt', async () => {
  const originalKey = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = REAL_KEY
  try {
    await withStubbedFetch(async (calls) => {
      const client = createClient('gemini', { model: 'gemini-2.5-flash' })
      await client.generateJSON({ ref: null, prompt: 'mint a clue', schema: { type: 'object' } })

      assert.equal(calls.length, 1)
      const { parts } = calls[0].body.contents[0]
      assert.equal(parts.length, 1)
      assert.deepEqual(parts[0], { text: 'mint a clue' })
      assert.ok(!JSON.stringify(calls[0].body).includes('inline_data'))
    })
  } finally {
    process.env.GEMINI_API_KEY = originalKey
  }
})

test('Gemini: a real ref still produces two parts with inline_data first, text second', async () => {
  const originalKey = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = REAL_KEY
  try {
    await withStubbedFetch(async (calls) => {
      const client = createClient('gemini', { model: 'gemini-2.5-flash' })
      await client.generateJSON({ ref: 'base64-pdf-data', prompt: 'summarise the deck', schema: { type: 'object' } })

      assert.equal(calls.length, 1)
      const { parts } = calls[0].body.contents[0]
      assert.equal(parts.length, 2)
      assert.deepEqual(parts[0], { inline_data: { mime_type: 'application/pdf', data: 'base64-pdf-data' } })
      assert.deepEqual(parts[1], { text: 'summarise the deck' })
    })
  } finally {
    process.env.GEMINI_API_KEY = originalKey
  }
})
