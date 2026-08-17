// Gemini's response_schema follows the OpenAPI 3.0 subset -- it has no `type` array and 400s on
// one ("Proto field is not repeating, cannot start list."). CLUE_SCHEMA in crossword-author.mjs
// (`clue: { type: ['string', 'null'] }`) is valid OpenAI JSON Schema and was the first caller to
// hit this; the fix lives in toGeminiSchema (scripts/lib/llm-client.mjs), the one place every
// caller's schema passes through on the way to a Gemini request, not in the schema that happened
// to surface it. These tests cover the normaliser in isolation; llm-client-ref-null.test.ts
// already covers the surrounding request shape.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toGeminiSchema } from '../scripts/lib/llm-client.mjs'
import { PROPOSAL_SCHEMA } from '../scripts/lib/connections-propose.mjs'

// Reproduced verbatim from scripts/lib/crossword-author.mjs:239-248 -- not imported, because that
// module doesn't export it and this task is scoped to llm-client.mjs only.
const CLUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'clue', 'reason'],
  properties: {
    status: { type: 'string', enum: ['ok', 'insufficient'] },
    clue: { type: ['string', 'null'] },
    reason: { type: ['string', 'null'] },
  },
}

test('converts a [T, "null"] union into type: T plus nullable: true', () => {
  const out = toGeminiSchema(CLUE_SCHEMA)
  assert.deepEqual(out, {
    type: 'OBJECT',
    required: ['status', 'clue', 'reason'],
    properties: {
      status: { type: 'STRING', enum: ['ok', 'insufficient'] },
      clue: { type: 'STRING', nullable: true },
      reason: { type: 'STRING', nullable: true },
    },
  })
})

test('handles the null-first order too: ["null", T]', () => {
  const out = toGeminiSchema({ type: ['null', 'integer'] })
  assert.deepEqual(out, { type: 'INTEGER', nullable: true })
})

test('recurses through properties, items, and nested object/array schemas (PROPOSAL_SCHEMA)', () => {
  // PROPOSAL_SCHEMA (scripts/lib/connections-propose.mjs) is an object -> array -> object -> array
  // chain with no type unions in it. This proves recursion reaches every level, not just the top.
  const out = toGeminiSchema(PROPOSAL_SCHEMA)
  assert.deepEqual(out, {
    type: 'OBJECT',
    required: ['groups'],
    properties: {
      groups: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['label', 'relation_type', 'member_indices'],
          properties: {
            label: { type: 'STRING' },
            relation_type: { type: 'STRING', enum: PROPOSAL_SCHEMA.properties.groups.items.properties.relation_type.enum },
            member_indices: { type: 'ARRAY', items: { type: 'INTEGER' } },
          },
        },
      },
    },
  })
})

test('a nested type-union is converted at depth, inside properties.items.properties', () => {
  const schema = {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            note: { type: ['string', 'null'] },
          },
        },
      },
    },
  }
  const out = toGeminiSchema(schema)
  assert.deepEqual(out.properties.items.items.properties.note, { type: 'STRING', nullable: true })
})

test('identity: a schema with no type-arrays and no additionalProperties translates exactly as before', () => {
  // This is the safety property for every existing caller -- none of them use a type array, so
  // none of them should see any output change from this fix.
  const schema = {
    type: 'object',
    required: ['ok'],
    properties: {
      ok: { type: 'boolean' },
      count: { type: 'integer' },
    },
  }
  const out = toGeminiSchema(schema)
  assert.deepEqual(out, {
    type: 'OBJECT',
    required: ['ok'],
    properties: {
      ok: { type: 'BOOLEAN' },
      count: { type: 'INTEGER' },
    },
  })
})

test('additionalProperties: false is still stripped, unions or not', () => {
  const out = toGeminiSchema(CLUE_SCHEMA)
  assert.ok(!('additionalProperties' in out))
})

test('does not mutate the caller\'s schema object', () => {
  const original = JSON.parse(JSON.stringify(CLUE_SCHEMA))
  toGeminiSchema(CLUE_SCHEMA)
  assert.deepEqual(CLUE_SCHEMA, original)
})

test('a genuine multi-type union throws, naming the offending property', () => {
  const schema = {
    type: 'object',
    properties: {
      weird: { type: ['string', 'number'] },
    },
  }
  assert.throws(() => toGeminiSchema(schema), /weird/)
})

test('a three-way union with null still throws (more than one non-null type)', () => {
  assert.throws(() => toGeminiSchema({ type: ['string', 'number', 'null'] }), /string, number, null/)
})
