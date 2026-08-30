import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseCliArgs, resolvePlan } from '../scripts/ingest-vault.ts'

// Argument parsing -- no network, no DB. scripts/ingest-vault.ts does not touch either at
// import time or inside parseCliArgs/resolvePlan; both are pure functions of their inputs.

test('parseCliArgs: --help short-circuits and does not require --source/--zip', () => {
  const opts = parseCliArgs(['--help'])
  assert.equal(opts.help, true)
})

test('parseCliArgs: --source and --zip are required', () => {
  assert.throws(() => parseCliArgs([]), /--source/)
  assert.throws(() => parseCliArgs(['--source=abc']), /--zip/)
  assert.throws(() => parseCliArgs(['--zip=/tmp/x.zip']), /--source/)
})

test('parseCliArgs: defaults are strategy=sync, resume=true, force=false, dryRun=false, no limit', () => {
  const opts = parseCliArgs(['--source=src-1', '--zip=/tmp/vault.zip'])
  assert.equal(opts.help, false)
  assert.equal(opts.source, 'src-1')
  assert.equal(opts.zip, '/tmp/vault.zip')
  assert.equal(opts.strategy, 'sync')
  assert.equal(opts.resume, true)
  assert.equal(opts.force, false)
  assert.equal(opts.dryRun, false)
  assert.equal(opts.limit, undefined)
})

test('parseCliArgs: accepts strategy=batch, force, dry-run, and limit', () => {
  const opts = parseCliArgs([
    '--source=src-1', '--zip=/tmp/vault.zip', '--strategy=batch', '--force', '--dry-run', '--limit=5',
  ])
  assert.equal(opts.strategy, 'batch')
  assert.equal(opts.force, true)
  assert.equal(opts.dryRun, true)
  assert.equal(opts.limit, 5)
})

test('parseCliArgs: rejects an unknown strategy', () => {
  assert.throws(
    () => parseCliArgs(['--source=src-1', '--zip=/tmp/v.zip', '--strategy=async']),
    /--strategy must be "sync" or "batch"/
  )
})

test('parseCliArgs: rejects a non-integer or non-positive --limit', () => {
  assert.throws(() => parseCliArgs(['--source=s', '--zip=z', '--limit=0']), /--limit must be a positive integer/)
  assert.throws(() => parseCliArgs(['--source=s', '--zip=z', '--limit=-3']), /--limit must be a positive integer/)
  assert.throws(() => parseCliArgs(['--source=s', '--zip=z', '--limit=abc']), /--limit must be a positive integer/)
})

test('parseCliArgs: rejects an unknown flag rather than silently ignoring it', () => {
  assert.throws(() => parseCliArgs(['--source=s', '--zip=z', '--bogus']))
})

// resolvePlan -- the local, DB-free equivalent of what lib/batch/store.ts's planRun() would
// return, used so --dry-run can report a skip/run breakdown without writing anything.

test('resolvePlan: without force, already-done keys are skipped and the rest run', () => {
  const { toRun, toSkip } = resolvePlan(['a', 'b', 'c'], ['b'], { force: false })
  assert.deepEqual(toRun, ['a', 'c'])
  assert.deepEqual(toSkip, ['b'])
})

test('resolvePlan: with force, every key runs regardless of what was already done', () => {
  const { toRun, toSkip } = resolvePlan(['a', 'b', 'c'], ['a', 'b', 'c'], { force: true })
  assert.deepEqual(toRun, ['a', 'b', 'c'])
  assert.deepEqual(toSkip, [])
})

test('resolvePlan: an empty alreadyDone list runs everything', () => {
  const { toRun, toSkip } = resolvePlan(['a', 'b'], [], { force: false })
  assert.deepEqual(toRun, ['a', 'b'])
  assert.deepEqual(toSkip, [])
})

test('resolvePlan: a key with no matching cluster does not appear twice', () => {
  // alreadyDone can contain a stale key from a previous plan (e.g. after re-clustering);
  // resolvePlan only ever reports keys that are actually in the current key list.
  const { toRun, toSkip } = resolvePlan(['a', 'b'], ['a', 'stale-key'], { force: false })
  assert.deepEqual(toRun, ['b'])
  assert.deepEqual(toSkip, ['a'])
})
