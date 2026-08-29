#!/usr/bin/env node
/**
 * apply-migrations.mjs -- apply NAMED migrations, after a preflight.
 *
 * Previously this applied every db/*.sql where `f >= '035'`, implicitly. That range
 * includes db/037_drop_events_answer_commit_v2_uidx.sql, whose own header reads
 * "DRAFT -- NOT YET APPLIED" with a hard, ordered prerequisite. It also read
 * DATABASE_URL with no isolation check and its catch only logged, so it exited 0
 * on failure. Running it once, by reflex, dropped a live index out of sequence.
 *
 * What changed:
 *   1. Files are named explicitly. There is no implicit range.
 *   2. Any file whose header says DRAFT / NOT YET APPLIED is refused outright.
 *   3. The isolation guard runs first; a non-zero exit aborts.
 *   4. Dry run by default -- it prints each file's header so you can read what you
 *      are about to run. --confirm applies.
 *   5. Failure exits non-zero and stops; it does not carry on to the next file.
 *
 *   node --env-file=.env.local apply-migrations.mjs --files=041,042
 *   node --env-file=.env.local apply-migrations.mjs --files=041,042 --confirm
 *   node --env-file=.env.local apply-migrations.mjs --list
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import pg from 'pg'
const { Pool } = pg

const argv = process.argv.slice(2)
const arg = n => { const h = argv.find(a => a.startsWith(`--${n}=`)); return h ? h.slice(n.length + 3) : null }
const has = n => argv.includes(`--${n}`)

const DB_DIR = path.join(process.cwd(), 'db')
const DRAFT = /DRAFT|NOT YET APPLIED|DO NOT APPLY/i

const all = fs.readdirSync(DB_DIR).filter(f => f.endsWith('.sql')).sort()
const header = f => fs.readFileSync(path.join(DB_DIR, f), 'utf8').split('\n').slice(0, 12).join('\n')
const isDraft = f => DRAFT.test(header(f))

if (has('list') || (!arg('files') && !has('confirm'))) {
  console.log('\nMigrations in db/:\n')
  for (const f of all) console.log(`  ${isDraft(f) ? 'DRAFT  ' : '       '}${f}`)
  console.log('\nPass --files=041,042 to select. DRAFT files are refused.')
  console.log('Without --confirm the run is a dry run and writes nothing.\n')
  process.exit(0)
}

const wanted = (arg('files') || '').split(',').map(s => s.trim()).filter(Boolean)
if (wanted.length === 0) {
  console.error('Refusing to run: no --files given. There is no implicit range. Use --list to see what exists.')
  process.exit(2)
}

// Resolve each token (a prefix like "041" or a full filename) to exactly one file.
const selected = []
for (const w of wanted) {
  const hits = all.filter(f => f === w || f.startsWith(w))
  if (hits.length === 0) { console.error(`No migration matches "${w}".`); process.exit(2) }
  if (hits.length > 1) { console.error(`"${w}" is ambiguous: ${hits.join(', ')}. Name the file exactly.`); process.exit(2) }
  selected.push(hits[0])
}

const drafts = selected.filter(isDraft)
if (drafts.length) {
  console.error(`\nRefusing to run. These are marked DRAFT / NOT YET APPLIED:\n`)
  for (const d of drafts) console.error(`  ${d}\n${header(d).split('\n').map(l => '      ' + l).join('\n')}\n`)
  console.error('Read the file, satisfy its prerequisites, and remove the DRAFT marker before applying.')
  process.exit(2)
}

// ---- isolation guard -------------------------------------------------------
try {
  process.stdout.write(execFileSync(process.execPath, [path.join('scripts', 'check-isolation.mjs')],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: process.env }))
} catch (e) {
  process.stdout.write(e.stdout || ''); process.stderr.write(e.stderr || '')
  console.error('\nAborting: isolation check failed. No migration was applied.')
  process.exit(1)
}

console.log(`\nSelected ${selected.length} migration(s):\n`)
for (const f of selected) {
  console.log(`--- ${f} ---`)
  console.log(header(f).split('\n').map(l => '    ' + l).join('\n'))
  console.log()
}

if (!has('confirm')) {
  console.log('Dry run. Nothing was applied. Re-run with --confirm.\n')
  process.exit(0)
}

const connectionString = process.env.DATABASE_URL
if (!connectionString) { console.error('No DATABASE_URL in the environment.'); process.exit(1) }

const pool = new Pool({ connectionString })
const client = await pool.connect()
let failed = null

for (const file of selected) {
  const sql = fs.readFileSync(path.join(DB_DIR, file), 'utf8')
  process.stdout.write(`Applying ${file} ... `)
  try {
    // pg wraps a multi-statement query in an implicit transaction, and
    // CREATE INDEX CONCURRENTLY cannot run inside one -- so split it out.
    const re = /create\s+(unique\s+)?index\s+concurrently[^;]+;/gi
    const concurrent = sql.match(re)
    if (concurrent) {
      for (const part of sql.split(re)) if (part && part.trim()) await client.query(part)
      for (const stmt of concurrent) await client.query(stmt)
    } else {
      await client.query(sql)
    }
    console.log('ok')
  } catch (e) {
    console.log('FAILED')
    failed = { file, message: e.message }
    break                                  // stop; do not run later files against a bad state
  }
}

client.release()
await pool.end()

if (failed) {
  console.error(`\nMigration ${failed.file} failed: ${failed.message}`)
  console.error('Stopped. Later files in the selection were NOT applied.')
  process.exit(1)
}
console.log(`\nApplied ${selected.length} migration(s).`)
