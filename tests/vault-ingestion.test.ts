// tests/vault-ingestion.test.ts
//
// Acceptance tests for Vault Ingestion V1 Schema & Provenance Gates.
// Covers:
// 1. Negative capability control (unanchored items missing both page and locator are 100% rejected).
// 2. Positive locator validation (<source_id> <path>#<heading> passes gates and mints clues).
// 3. Backward compatibility (legacy page-bearing items continue to pass without regression).
// 4. Vault markdown chunking and wikilink extraction utilities.
// 5. Static contract guards for migrations (038, 039) and gate implementations.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { validateQuestions, checkProvenance as checkMCQProvenance } from '../scripts/lib/questions-validate.mjs'
import { validateTerms, checkProvenance as checkTermProvenance } from '../scripts/lib/terms-validate.mjs'
import { mintClues } from '../scripts/lib/crossword-author.mjs'
import {
  parseMarkdownChunks,
  extractWikilinks,
  parseLocator,
  formatPdfLocator,
  formatVaultLocator,
  isValidLocator,
  lintVaultGraph,
} from '../lib/vault-loader.ts'

/** Minimal valid MCQ helper */
function makeMCQ(overrides: Record<string, any> = {}) {
  return {
    prompt: 'What is Core Drive 3 in the Octalysis Framework?',
    options: [
      'Empowerment of Creativity & Feedback',
      'Epic Meaning & Calling',
      'Scarcity & Impatience',
      'Loss & Avoidance',
    ],
    answer: 0,
    difficulty: 3,
    format: 'plain',
    ...overrides,
  }
}

/** Minimal valid Term helper */
function makeTerm(overrides: Record<string, any> = {}) {
  return {
    topic: 'gamification',
    cognitive_level: 'recall',
    term: 'Empowerment of Creativity',
    clue: 'Core drive focused on giving users creative tools and immediate feedback.',
    example_sentence: null,
    variants: ['Creative Empowerment'],
    distractors: ['Epic Meaning', 'Scarcity Dynamics', 'Loss Avoidance'],
    page: 1,
    ...overrides,
  }
}

// ============================================================================
// 1. NEGATIVE CAPABILITY CONTROLS (Unanchored items must be rejected 100%)
// ============================================================================

test('Capability Control: MCQ with no page, no slide, and no locator is rejected when provenance is checked', () => {
  const unanchoredMCQ = makeMCQ({ locator: undefined, page: undefined, slide: undefined })
  const fail = checkMCQProvenance(unanchoredMCQ)
  assert.ok(fail, 'Unanchored MCQ must fail provenance check')
  assert.equal(fail.rule, 'provenance')
})

test('Capability Control: MCQ with invalid/empty locator is rejected', () => {
  const emptyLocatorMCQ = makeMCQ({ locator: '   ' })
  const fail = checkMCQProvenance(emptyLocatorMCQ)
  assert.ok(fail, 'Empty locator MCQ must fail provenance check')
  assert.equal(fail.rule, 'provenance')

  const nonStringLocatorMCQ = makeMCQ({ locator: 12345 })
  const fail2 = checkMCQProvenance(nonStringLocatorMCQ)
  assert.ok(fail2, 'Non-string locator MCQ must fail provenance check')
  assert.equal(fail2.rule, 'provenance')

  const { passed, rejected } = validateQuestions([emptyLocatorMCQ, nonStringLocatorMCQ])
  assert.equal(passed.length, 0, 'No invalid-locator MCQs should pass validation')
  assert.equal(rejected.length, 2, 'Both invalid-locator MCQs must be rejected')
  assert.equal(rejected[0].rule, 'provenance')
  assert.equal(rejected[1].rule, 'provenance')
})

test('Capability Control: Term definition with no page and no locator is rejected by checkTermProvenance', () => {
  const unanchoredTerm = makeTerm({ page: undefined, locator: undefined })
  const fail = checkTermProvenance(unanchoredTerm)
  assert.ok(fail, 'Unanchored term must fail checkTermProvenance')
  assert.equal(fail.rule, 'provenance')
})

test('Capability Control: Term definition with null page and null locator is rejected by validateTerms', () => {
  const unanchoredTerm = makeTerm({ page: null, locator: null })
  const { passed, rejected } = validateTerms([unanchoredTerm])
  assert.equal(passed.length, 0, 'Unanchored term must not pass validateTerms')
  assert.equal(rejected.length, 1, 'Unanchored term must be rejected')
  assert.equal(rejected[0].rule, 'provenance')
})

test('Capability Control: Crossword mintClues marks no-provenance and makes zero model calls for unanchored rows', async () => {
  const entries: any[] = [{ contentItemId: 'itm_unanchored', term: 'Octalysis', fragment: 'OCTALYSIS' }]
  const rowsById = new Map([
    ['itm_unanchored', { id: 'itm_unanchored', term: 'Octalysis', clue: 'Gamification framework.', page: null, locator: null }],
  ])
  const rowFragsById = new Map([['itm_unanchored', ['OCTALYSIS']]])
  let modelCallCount = 0
  const generateJSON = async () => {
    modelCallCount++
    return { data: { status: 'ok', clue: 'should not be called', reason: null }, usage: { in: 0, out: 0 } }
  }

  const { tokensIn, tokensOut } = await mintClues({ entries, rowsById, rowFragsById, generateJSON })
  assert.equal(modelCallCount, 0, 'Must make zero model calls when row lacks both page and locator')
  assert.equal(tokensIn, 0)
  assert.equal(tokensOut, 0)
  assert.equal(entries[0].clueStatus, 'needs_review')
  assert.equal(entries[0].clueReason, 'no-provenance')
  assert.equal(entries[0].clue, null)
})

// ============================================================================
// 2. POSITIVE LOCATOR VALIDATION (Vault Provenance Chunks)
// ============================================================================

test('Positive Locator: MCQ with valid vault locator passes validation and preserves locator', () => {
  const vaultMCQ = makeMCQ({
    locator: 'src_vault_2026 octalysis/core_drives.md#Core Drive 3',
  })
  const fail = checkMCQProvenance(vaultMCQ)
  assert.equal(fail, null, 'Valid vault locator must pass provenance check')

  const { passed, rejected } = validateQuestions([vaultMCQ])
  assert.equal(rejected.length, 0, 'Valid vault MCQ must have 0 rejections')
  assert.equal(passed.length, 1, 'Valid vault MCQ must pass')
  assert.equal((passed[0] as any).locator, 'src_vault_2026 octalysis/core_drives.md#Core Drive 3')
})

test('Positive Locator: Term with valid vault locator passes checkTermProvenance and validateTerms', () => {
  const vaultTerm = makeTerm({
    page: null,
    locator: 'src_vault_2026 Business Gamification > Core Drives',
  })
  const fail = checkTermProvenance(vaultTerm)
  assert.equal(fail, null, 'Valid vault locator must pass checkTermProvenance')

  const { passed, rejected, repairable } = validateTerms([vaultTerm])
  assert.equal(rejected.length, 0)
  assert.equal(repairable.length, 0)
  assert.equal(passed.length, 1)
  assert.equal((passed[0] as any).locator, 'src_vault_2026 Business Gamification > Core Drives')
})

test('Positive Locator: Crossword mintClues succeeds for locator-bearing row with page null', async () => {
  const entries: any[] = [{ contentItemId: 'itm_vault_1', term: 'Loss Avoidance', fragment: 'LOSS' }]
  const rowsById = new Map([
    [
      'itm_vault_1',
      {
        id: 'itm_vault_1',
        term: 'Loss Avoidance',
        clue: 'Core drive 8 motivating action through fear of losing progress or status.',
        page: null,
        locator: 'src_vault_2026 Octalysis Framework > Core Drive 8',
      },
    ],
  ])
  const rowFragsById = new Map([['itm_vault_1', ['LOSS', 'AVOIDANCE']]])
  let promptSeen = ''
  const generateJSON = async ({ prompt }: { prompt: string }) => {
    promptSeen = prompt
    return {
      data: {
        status: 'ok',
        clue: 'The first word in the 8th core drive dealing with the fear of forfeiting progress.',
        reason: null,
      },
      usage: { in: 12, out: 8 },
    }
  }

  const { tokensIn, tokensOut } = await mintClues({ entries, rowsById, rowFragsById, generateJSON })
  assert.ok(promptSeen.includes('Loss Avoidance'), 'Prompt must ground against the term definition')
  assert.equal(entries[0].clueStatus, 'ok')
  assert.equal(entries[0].clue, 'The first word in the 8th core drive dealing with the fear of forfeiting progress.')
  assert.equal(entries[0].clueReason, null)
  assert.equal(tokensIn, 12)
  assert.equal(tokensOut, 8)
})

// ============================================================================
// 3. BACKWARD COMPATIBILITY (Legacy PDF Provenance)
// ============================================================================

test('Backward Compatibility: MCQ with legacy page passes validation', () => {
  const legacyMCQ = makeMCQ({ page: 4, locator: null })
  const fail = checkMCQProvenance(legacyMCQ)
  assert.equal(fail, null)

  const { passed, rejected } = validateQuestions([legacyMCQ])
  assert.equal(rejected.length, 0)
  assert.equal(passed.length, 1)
  assert.equal((passed[0] as any).page, 4)
})

test('Backward Compatibility: MCQ with legacy slide passes validation', () => {
  const legacySlideMCQ = makeMCQ({ slide: 12, locator: null })
  const fail = checkMCQProvenance(legacySlideMCQ)
  assert.equal(fail, null)

  const { passed, rejected } = validateQuestions([legacySlideMCQ])
  assert.equal(rejected.length, 0)
  assert.equal(passed.length, 1)
  assert.equal((passed[0] as any).slide, 12)
})

test('Backward Compatibility: Term with legacy page passes validation and respects ignorePages', () => {
  const legacyTerm = makeTerm({ page: 7, locator: null })
  const fail = checkTermProvenance(legacyTerm)
  assert.equal(fail, null)

  const { passed, rejected } = validateTerms([legacyTerm])
  assert.equal(rejected.length, 0)
  assert.equal(passed.length, 1)

  // Test ignorePages still rejects the ignored page
  const failIgnored = checkTermProvenance(legacyTerm, new Set([7]))
  assert.ok(failIgnored)
  assert.equal(failIgnored.rule, 'provenance')
})

test('Backward Compatibility: Crossword mintClues succeeds for legacy page-bearing row', async () => {
  const entries: any[] = [{ contentItemId: 'itm_legacy', term: 'Game Mechanics', fragment: 'MECHANICS' }]
  const rowsById = new Map([
    [
      'itm_legacy',
      {
        id: 'itm_legacy',
        term: 'Game Mechanics',
        clue: 'Rule-based feedback loops and components of a game system.',
        page: 15,
        locator: null,
      },
    ],
  ])
  const rowFragsById = new Map([['itm_legacy', ['GAME', 'MECHANICS']]])
  const generateJSON = async () => ({
    data: { status: 'ok', clue: 'Rules and operational systems within games.', reason: null },
    usage: { in: 5, out: 5 },
  })

  const { tokensIn, tokensOut } = await mintClues({ entries, rowsById, rowFragsById, generateJSON })
  assert.equal(entries[0].clueStatus, 'ok')
  assert.equal(entries[0].clue, 'Rules and operational systems within games.')
  assert.equal(tokensIn, 5)
  assert.equal(tokensOut, 5)
})

// ============================================================================
// 4. VAULT LOADER UTILITIES & CHUNKING
// ============================================================================

test('Vault Loader: parseMarkdownChunks extracts heading chunks, locators, and wikilinks', () => {
  const markdown = `
# Octalysis Overview
The Octalysis Framework is a human-focused gamification design model developed by [[Yu-kai Chou]].

## Core Drive 1
Epic Meaning & Calling is about feeling part of something bigger than oneself. Connects to [[Mission Design]] and [[Altruism|Altruistic Goals]].

## Core Drive 2
Development & Accomplishment focuses on progress, mastering skills, and overcoming challenges.
`.trim()

  const chunks = parseMarkdownChunks(markdown, 'Octalysis Framework', 'src_vault_101')
  assert.equal(chunks.length, 3)

  // Chunk 1: Top-level heading / intro
  assert.equal(chunks[0].title, 'Octalysis Framework')
  assert.equal(chunks[0].heading, 'Octalysis Overview')
  assert.equal(chunks[0].locator, 'src_vault_101 Octalysis Framework > Octalysis Overview')
  assert.deepEqual(chunks[0].outgoingLinks, ['Yu-kai Chou'])

  // Chunk 2: Core Drive 1 with aliased and unaliased wikilinks
  assert.equal(chunks[1].heading, 'Core Drive 1')
  assert.equal(chunks[1].locator, 'src_vault_101 Octalysis Framework > Core Drive 1')
  assert.deepEqual(chunks[1].outgoingLinks, ['Mission Design', 'Altruism'])

  // Chunk 3: Core Drive 2
  assert.equal(chunks[2].heading, 'Core Drive 2')
  assert.equal(chunks[2].locator, 'src_vault_101 Octalysis Framework > Core Drive 2')
  assert.deepEqual(chunks[2].outgoingLinks, [])
})

test('Vault Loader: extractWikilinks extracts bare and aliased links', () => {
  const text = 'See [[Feedback Loops]], [[Core Drive 1|CD1]], and [[Intrinsic Motivation | Intrinsic]].'
  const links = extractWikilinks(text)
  assert.deepEqual(links, ['Feedback Loops', 'Core Drive 1', 'Intrinsic Motivation'])
})

test('Vault Loader: parseLocator accurately parses PDF and Vault locators', () => {
  const pdfParsed = parseLocator('src_deck_1 p.4')
  assert.ok(pdfParsed)
  assert.equal(pdfParsed.sourceId, 'src_deck_1')
  assert.equal(pdfParsed.isPage, true)
  assert.equal(pdfParsed.page, 4)

  const vaultHashParsed = parseLocator('src_vault_1 notes/gamification.md#Core Drives')
  assert.ok(vaultHashParsed)
  assert.equal(vaultHashParsed.sourceId, 'src_vault_1')
  assert.equal(vaultHashParsed.target, 'notes/gamification.md')
  assert.equal(vaultHashParsed.heading, 'Core Drives')
  assert.equal(vaultHashParsed.isPage, false)

  const vaultArrowParsed = parseLocator('src_vault_1 Octalysis > Core Drive 3')
  assert.ok(vaultArrowParsed)
  assert.equal(vaultArrowParsed.sourceId, 'src_vault_1')
  assert.equal(vaultArrowParsed.target, 'Octalysis')
  assert.equal(vaultArrowParsed.heading, 'Core Drive 3')
  assert.equal(vaultArrowParsed.isPage, false)

  const invalidParsed = parseLocator('   ')
  assert.equal(invalidParsed, null)
})

test('Vault Loader: formatPdfLocator and formatVaultLocator format standard locator strings', () => {
  assert.equal(formatPdfLocator('src_100', 42), 'src_100 p.42')
  assert.equal(formatVaultLocator('src_200', 'Octalysis', 'Core Drive 1'), 'src_200 Octalysis > Core Drive 1')
  assert.equal(formatVaultLocator('src_200', 'Glossary'), 'src_200 Glossary')
  assert.equal(isValidLocator('src_100 p.42'), true)
  assert.equal(isValidLocator(''), false)
  assert.equal(isValidLocator(null), false)
})

// ============================================================================
// 5. STATIC CONTRACT GUARDS (Migrations & Gate Implementations)
// ============================================================================

test('Migration 038: sources.kind column with check constraint is defined additively', () => {
  const sql = readFileSync('db/038_add_sources_kind.sql', 'utf8')
  assert.match(sql, /alter table sources add column if not exists kind text not null default 'pdf'/i)
  assert.match(sql, /check\s*\(kind in \('pdf',\s*'docx',\s*'pptx',\s*'vault_snapshot'\)\)/i)
})

test('Migration 039: content_items.locator column with backfill is defined additively', () => {
  const sql = readFileSync('db/039_add_content_items_locator.sql', 'utf8')
  assert.match(sql, /alter table content_items add column if not exists locator text/i)
  assert.match(sql, /update content_items set locator = source_id \|\| ' p\.' \|\| page/i)
  assert.match(sql, /where locator is null and page is not null/i)
})

test('Gate #3 and Gate #4 Guard: neon-functions/content-processor.ts includes locator in candidates and inserts', () => {
  const code = readFileSync('neon-functions/content-processor.ts', 'utf8')
  // Gate #3: candidate query includes ci.locator
  assert.match(code, /\(ci\.page is not null or ci\.locator is not null\)/)
  // Gate #4: INSERT statements include locator column and values
  assert.match(code, /INSERT INTO content_items \([^)]*locator[^)]*\)/)
})

test('Gate #9 Guard: app/instructor/courses/[id]/actions.ts preserves locator during retire-and-replace', () => {
  const code = readFileSync('app/instructor/courses/[id]/actions.ts', 'utf8')
  assert.match(code, /returning [^;]*\blocator\b/)
  assert.match(code, /insert into content_items\s*\([^)]*\blocator\b[^)]*\)/)

  test('lintVaultGraph correctly identifies broken links', () => {
    const mockGraph = {
      chunks: new Map([
        ['src_123 p.1', { title: 'Node A', content: '', outgoingLinks: ['Node B', 'Broken Node'], locator: 'src_123 p.1' }],
        ['src_123 p.2', { title: 'Node B', content: '', outgoingLinks: ['Node A'], locator: 'src_123 p.2' }]
      ]),
      adjacency: new Map(),
      inDegrees: new Map()
    }
    const warnings = lintVaultGraph(mockGraph as any)
    assert.strictEqual(warnings.length, 1)
    assert.match(warnings[0], /Broken link in Node A: \[\[Broken Node\]\] points to a non-existent note/)
  })
})
