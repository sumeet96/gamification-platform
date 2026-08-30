// Tests for:
// - app/instructor/courses/[id]/reprocess-actions.ts (restartProcessing) -- source-text guard,
//   same reason as before (see note below).
// - lib/instructor/reprocess-claim.ts (claimSource, releaseAsFailed) -- BEHAVIOURAL, via a fake
//   `sql`, same pattern as tests/quiz-token-anchor.test.ts and tests/word-token-anchor.test.ts.
//
// WHY reprocess-actions.ts STAYS A SOURCE-TEXT TEST
//
// It is a 'use server' action file that imports lib/db/client and lib/auth/current-instructor,
// which pull in Next internals -- `npm test` is plain `node --test` with no bundler or resolver,
// so importing it fails outright. Same precedent as tests/games-actions-scoping.test.ts.
//
// WHY claimSource/releaseAsFailed ARE NOT SOURCE-TEXT TESTS ANY MORE
//
// An adversarial review (HANDOFF.md) found the previous version of this file asserted
// `/batch_job_id is null/` and `/status = 'failed'/` as INDEPENDENT regexes -- which passes
// whether those predicates are joined by `and` or `or`, or parenthesised at all. That is exactly
// the defect class that mattered (the batch_job_id one-way trap, the unguarded failure
// write-back). The claim and write-back queries were pulled into lib/instructor/reprocess-claim.ts
// -- a module that imports nothing but the Neon type, so `node --test` CAN import it directly --
// specifically so they could be driven with a fake `sql` and asserted on ACTUAL BEHAVIOUR (did
// this state get claimed or not; was the write-back guarded or not), not just substring presence.
// The predicate tree is additionally pinned with ONE verbatim whitespace-normalised match per
// query (mirroring how quiz-token-anchor.test.ts pins its ON CONFLICT clause against the index
// migration) so a change to the and/or grouping fails a test even without a live DB.
//
// KNOW WHAT NEITHER LAYER PROVES: that the SQL is actually correct against live Postgres syntax,
// or that concurrent claims serialise the way a real UPDATE does (the "exactly one wins" test
// below runs two claims sequentially against a fake in-memory row -- real confidence that the
// function's own logic and return-value handling are right, not a substitute for hammering a
// live Neon branch). That belongs in the pre-deploy rehearsal, not here.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { claimSource, releaseAsFailed, explainUnclaimable } from '../lib/instructor/reprocess-claim.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (rel: string) => readFileSync(root + rel, 'utf8')

const ACTIONS = 'app/instructor/courses/[id]/reprocess-actions.ts'
const actionsSrc = read(ACTIONS)

function restartProcessingSrc() {
  const fnStart = actionsSrc.indexOf('export async function restartProcessing')
  assert.ok(fnStart >= 0, `${ACTIONS} must export restartProcessing`)
  return actionsSrc.slice(fnStart)
}

// ---------------------------------------------------------------------------
// reprocess-actions.ts -- ownership, contract, and delegation to the claim module
// ---------------------------------------------------------------------------

test('restartProcessing exists and returns the {success, error} convention', () => {
  const fnSrc = restartProcessingSrc()
  assert.match(fnSrc, /return \{ success: false, error: 'Unauthorized' \}/,
    `${ACTIONS}: restartProcessing must reject an unauthenticated caller`)
})

test('the ownership check runs before the claim, and checks both the course and the source', () => {
  const fnSrc = restartProcessingSrc()

  const ownershipIdx = fnSrc.search(/join courses c on c\.id = s\.course_id/)
  const claimIdx = fnSrc.indexOf('claimSource(')
  assert.ok(ownershipIdx >= 0, `${ACTIONS}: restartProcessing must join sources to courses to check ownership`)
  assert.ok(claimIdx >= 0, `${ACTIONS}: restartProcessing must call claimSource to claim the row`)
  assert.ok(ownershipIdx < claimIdx,
    `${ACTIONS}: the ownership check must run before the claim -- ` +
    `an instructor must not be able to restart processing for a course or source they do not own`)

  // Both halves required, same rationale as games-actions.ts's rebuildGames: course ownership
  // alone doesn't prove THIS source belongs to THIS course, and source ownership alone doesn't
  // prove the caller owns the course_id argument.
  assert.match(fnSrc, /c\.instructor_id = \$\{instructor\.id\}/,
    `${ACTIONS}: restartProcessing must check course ownership via courses.instructor_id`)
  assert.match(fnSrc, /s\.uploaded_by = \$\{instructor\.id\}/,
    `${ACTIONS}: restartProcessing must check source ownership via sources.uploaded_by`)
  assert.match(fnSrc, /c\.id = \$\{courseId\}/,
    `${ACTIONS}: restartProcessing must scope the join to the passed-in courseId`)
  assert.match(fnSrc, /if \(!source\) return \{ success: false, error: 'Forbidden' \}/,
    `${ACTIONS}: restartProcessing must reject when the ownership lookup returns no row`)
})

test('restartProcessing never keys its ownership SQL on sources.subject', () => {
  const fnSrc = restartProcessingSrc()
  const ownIdx = fnSrc.indexOf('select s.id')
  const ownEnd = fnSrc.indexOf('`', ownIdx)
  const ownBlock = fnSrc.slice(ownIdx, ownEnd)
  assert.doesNotMatch(ownBlock, /subject/,
    `${ACTIONS}: the ownership check must not key on sources.subject -- a binding rule in ` +
    `AGENTS.md, since subject is a sanitised join code that can collide across courses (db/030)`)
})

test('zero claimed rows is disambiguated via explainUnclaimable, not collapsed into alreadyRunning', () => {
  const fnSrc = restartProcessingSrc()
  assert.match(fnSrc, /const claimed = await claimSource\(sql, sourceId\)/,
    `${ACTIONS}: restartProcessing must claim through claimSource, not an inline UPDATE`)
  const claimedIdx = fnSrc.indexOf('const claimed = await claimSource')
  const claimedBlock = fnSrc.slice(claimedIdx, claimedIdx + 800)
  assert.match(claimedBlock, /const reason = await explainUnclaimable\(sql, sourceId\)/,
    `${ACTIONS}: a failed claim must be disambiguated via explainUnclaimable (review fix, MED 3) -- ` +
    `'queued_stale' renders the Restart button from 60s, but claimSource's own pending guard only ` +
    `allows a claim past 5 minutes, so a click in that gap must not be reported the same way as an ` +
    `actually-running source`)
  assert.match(claimedBlock, /reason === 'not_yet_claimable'/,
    `${ACTIONS}: must branch on explainUnclaimable's 'not_yet_claimable' result`)
  assert.match(claimedBlock, /\{ success: false, notYetClaimable: true \}/,
    `${ACTIONS}: 'not_yet_claimable' must report notYetClaimable, distinct from alreadyRunning`)
  assert.match(claimedBlock, /\{ success: false, alreadyRunning: true \}/,
    `${ACTIONS}: anything else must still report alreadyRunning, distinct from an authorization or ` +
    `fetch failure`)
})

test('a non-ok /process response releases the claim through releaseAsFailed, guarded by the claim token', () => {
  const fnSrc = restartProcessingSrc()
  const okIdx = fnSrc.indexOf('if (!res.ok)')
  assert.ok(okIdx >= 0, `${ACTIONS}: restartProcessing must check res.ok`)
  const okBlock = fnSrc.slice(okIdx, okIdx + 400)
  assert.match(okBlock, /releaseAsFailed\(sql, \{ sourceId, claimToken: claimed\.claimToken, reason \}\)/,
    `${ACTIONS}: a non-ok response must release the claim via releaseAsFailed with claimed.claimToken -- ` +
    `this is the explicit inverse of the deleted turbo-actions.ts bug, which swallowed the failure ` +
    `and returned success: true, and the token guard is what stops it stomping a run that already succeeded`)
  assert.match(okBlock, /return \{ success: false, error: reason \}/,
    `${ACTIONS}: a non-ok response must return success: false`)
})

test('a thrown fetch error is caught and also released through releaseAsFailed, not left claimed forever', () => {
  const fnSrc = restartProcessingSrc()
  const catchIdx = fnSrc.indexOf('} catch (err) {')
  assert.ok(catchIdx >= 0, `${ACTIONS}: restartProcessing must catch a thrown fetch error`)
  const catchBlock = fnSrc.slice(catchIdx, catchIdx + 400)
  assert.match(catchBlock, /releaseAsFailed\(sql, \{ sourceId, claimToken: claimed\.claimToken, reason \}\)/,
    `${ACTIONS}: a thrown fetch error must also release the claim via releaseAsFailed`)
  assert.match(catchBlock, /return \{ success: false, error: reason \}/,
    `${ACTIONS}: a thrown fetch error must return success: false`)
})

test('the fetch reuses the existing /process contract: CONTENTPROCESSOR_URL, bearer token, {sourceId, strategy} body', () => {
  const fnSrc = restartProcessingSrc()
  assert.match(fnSrc, /process\.env\.CONTENTPROCESSOR_URL/,
    `${ACTIONS}: must read CONTENTPROCESSOR_URL, same as upload-actions.ts and games-actions.ts`)
  assert.match(fnSrc, /Bearer \$\{process\.env\.CONTENTPROCESSOR_TOKEN/,
    `${ACTIONS}: must authenticate with CONTENTPROCESSOR_TOKEN, same as content-processor.ts:84-86`)
  assert.match(fnSrc, /JSON\.stringify\(\{ sourceId, strategy \}\)/,
    `${ACTIONS}: the /process body must be { sourceId, strategy }, matching content-processor.ts:91`)
})

test('restartProcessing defaults to the sync strategy but keeps strategy as a parameter', () => {
  const fnSrc = restartProcessingSrc()
  assert.match(fnSrc, /opts\?\.strategy === 'batch' \? 'batch' : 'sync'/,
    `${ACTIONS}: restartProcessing must default to 'sync' and only choose 'batch' when explicitly asked`)
})

test('restartProcessing revalidates the course page on both success and failure', () => {
  const fnSrc = restartProcessingSrc()
  const matches = fnSrc.match(/revalidatePath\(`\/instructor\/courses\/\$\{courseId\}`\)/g) || []
  assert.ok(matches.length >= 2,
    `${ACTIONS}: restartProcessing must revalidatePath the course page on the failure paths too, ` +
    `not only on the final success -- found ${matches.length} call(s)`)
})

// ---------------------------------------------------------------------------
// lib/instructor/reprocess-claim.ts -- predicate tree, pinned verbatim
// ---------------------------------------------------------------------------

const CLAIM_SRC = 'lib/instructor/reprocess-claim.ts'
const claimSrc = read(CLAIM_SRC)

test('reprocess-claim.ts never keys the claim or release SQL on sources.subject', () => {
  assert.doesNotMatch(claimSrc, /subject/,
    `${CLAIM_SRC}: must not key on sources.subject -- a binding rule in AGENTS.md, since subject ` +
    `is a sanitised join code that can collide across courses (db/030)`)
})

test('claimSource: WHERE predicate tree is exactly (no open batch job) AND (failed OR stale-processing OR old-pending)', () => {
  const whereIdx = claimSrc.indexOf('where id = ${sourceId}')
  const returningIdx = claimSrc.indexOf('returning id, processing_updated_at')
  assert.ok(whereIdx >= 0 && returningIdx > whereIdx, `${CLAIM_SRC}: claimSource must contain the expected WHERE ... RETURNING shape`)
  const whereBlock = claimSrc.slice(whereIdx, returningIdx).replace(/\s+/g, ' ').trim()
  assert.equal(
    whereBlock,
    "where id = ${sourceId} and not exists " +
    "( select 1 from generation_work_items w where w.source_id = sources.id and w.status = 'submitted' ) " +
    "and ( status = 'failed' or ( status = 'processing' " +
    "and (processing_updated_at is null or processing_updated_at < now() - interval '5 minutes') ) " +
    "or ( status = 'pending' and created_at < now() - interval '5 minutes' ) )",
    `${CLAIM_SRC}: the claim predicate must be exactly this AND/OR tree -- a regex that checks ` +
    `substrings independently (the defect this replaces) cannot tell 'and' from 'or' or catch a ` +
    `missing parenthesis. The open-job guard must sit OUTSIDE the status OR-tree (Defect 5): it ` +
    `used to guard only the 'processing' branch, so a source that went 'failed' while its work ` +
    `items were still 'submitted' against a live batch job was claimable unconditionally, letting ` +
    `a restart re-submit the same keys a still-live job would also resolve -- duplicate content_items.`
  )
})

test('claimSource: the claim UPDATE clears batch_job_id unconditionally', () => {
  const setIdx = claimSrc.indexOf('set status =')
  const whereIdx = claimSrc.indexOf('where id = ${sourceId}')
  const setBlock = claimSrc.slice(setIdx, whereIdx)
  assert.match(setBlock, /batch_job_id = null/,
    `${CLAIM_SRC}: claiming a source (for a sync run) must clear batch_job_id, otherwise a source ` +
    `that later dies again is stuck: the next restart would still see a stale batch_job_id`)
})

test('claimSource: RETURNING casts processing_updated_at to ::text as claim_token', () => {
  const returningIdx = claimSrc.indexOf('returning id, processing_updated_at')
  assert.ok(returningIdx >= 0, `${CLAIM_SRC}: claimSource must have a RETURNING clause`)
  const line = claimSrc.slice(returningIdx, claimSrc.indexOf('\n', returningIdx)).trim()
  assert.equal(
    line,
    'returning id, processing_updated_at::text as claim_token',
    `${CLAIM_SRC}: the token must be cast to ::text in SQL, not read as the driver's native Date ` +
    `and stringified in JS -- @neondatabase/serverless returns timestamptz as a Date, and ` +
    `Date.prototype.toString() drops microsecond precision and embeds a timezone NAME ("GMT+0530") ` +
    `that Postgres later refuses to parse back (22023)`
  )
})

test('releaseAsFailed: WHERE clause is guarded by status=processing AND the ::text claim token, never unconditional', () => {
  const relIdx = claimSrc.indexOf('export async function releaseAsFailed')
  const relSrc = claimSrc.slice(relIdx)
  const setIdx = relSrc.indexOf('set status')
  const returningIdx = relSrc.indexOf('returning id')
  const block = relSrc.slice(setIdx, returningIdx).replace(/\s+/g, ' ').trim()
  assert.equal(
    block,
    "set status = 'failed', processing_message = ${args.reason}, processing_updated_at = now() " +
    "where id = ${args.sourceId} and status = 'processing' and processing_updated_at::text = ${args.claimToken}",
    `${CLAIM_SRC}: releaseAsFailed must guard on BOTH status = 'processing' AND the caller's own ` +
    `claimToken, compared as ::text -- an unconditional write-back is exactly the defect (it can ` +
    `stomp a run that already succeeded), and comparing a Date column to a text token directly is ` +
    `Defect 4 (it throws 22023, not just mismatches)`
  )
})

// ---------------------------------------------------------------------------
// lib/instructor/reprocess-claim.ts -- behavioural, via a fake `sql`
// ---------------------------------------------------------------------------

function fakeSql(rows: unknown[], onCall?: (values: unknown[]) => void) {
  return (async (_strings: TemplateStringsArray, ...values: unknown[]) => {
    onCall?.(values)
    return rows
  }) as unknown as Parameters<typeof claimSource>[0]
}

test('claimSource: interpolates sourceId, maps a returned row to {id, claimToken}', async () => {
  let seen: unknown[] = []
  const sql = fakeSql([{ id: 'src_1', claim_token: '2026-08-29 10:00:00.000000+00' }], (v) => { seen = v })
  const result = await claimSource(sql, 'src_1')
  assert.deepEqual(seen, ['src_1'])
  assert.deepEqual(result, { id: 'src_1', claimToken: '2026-08-29 10:00:00.000000+00' })
})

// Defect 4, reproduced directly: @neondatabase/serverless returns a timestamptz column as a real
// JS Date, not a string -- a fake `sql` that only ever holds plain strings (like every other fake
// in this file) can never catch that. This row carries BOTH shapes at once: `processing_updated_at`
// as the native Date the driver would actually hand back for that raw column, and `claim_token` as
// the string `processing_updated_at::text` yields in Postgres. The old, buggy claimSource read
// `row.processing_updated_at` and called String() on it -- Date.prototype.toString() -- which is a
// DIFFERENT string (second precision, a timezone NAME like "GMT+0530 (India Standard Time)" that
// Postgres later refuses with 22023). This must fail against that old code and pass against the
// fixed code, which reads row.claim_token and never touches the Date.
test('claimSource: with a driver-returned Date, the token comes from the ::text RETURNING column, never Date.toString()', async () => {
  const liveDate = new Date('2026-08-29T17:37:18.930298Z') // what the driver hands back for timestamptz
  const textToken = '2026-08-29 17:37:18.930298+00' // what `processing_updated_at::text` yields in Postgres
  const sql = fakeSql([{ id: 'src_1', processing_updated_at: liveDate, claim_token: textToken }])
  const result = await claimSource(sql, 'src_1')
  assert.equal(result?.claimToken, textToken,
    'claimToken must be the ::text-cast RETURNING column, not String(row.processing_updated_at)')
})

test('claimSource: zero rows -> null (nothing to claim)', async () => {
  const sql = fakeSql([])
  const result = await claimSource(sql, 'src_1')
  assert.equal(result, null)
})

test('releaseAsFailed: interpolates reason, sourceId, claimToken in that order; true iff a row came back', async () => {
  let seen: unknown[] = []
  const sql = fakeSql([{ id: 'src_1' }], (v) => { seen = v })
  const ok = await releaseAsFailed(sql, { sourceId: 'src_1', claimToken: 'tok_a', reason: 'boom' })
  assert.deepEqual(seen, ['boom', 'src_1', 'tok_a'])
  assert.equal(ok, true)
})

test('releaseAsFailed: zero rows (guard didn\'t match) -> false, never throws', async () => {
  const sql = fakeSql([])
  const ok = await releaseAsFailed(sql, { sourceId: 'src_1', claimToken: 'tok_a', reason: 'boom' })
  assert.equal(ok, false)
})

test('explainUnclaimable: a fresh pending row (not old) -> not_yet_claimable', async () => {
  const sql = fakeSql([{ status: 'pending', is_old: false }])
  const reason = await explainUnclaimable(sql, 'src_1')
  assert.equal(reason, 'not_yet_claimable')
})

test('explainUnclaimable: an old pending row -> owned_elsewhere (claimSource should have taken it)', async () => {
  const sql = fakeSql([{ status: 'pending', is_old: true }])
  const reason = await explainUnclaimable(sql, 'src_1')
  assert.equal(reason, 'owned_elsewhere')
})

test('explainUnclaimable: a live processing row -> owned_elsewhere', async () => {
  const sql = fakeSql([{ status: 'processing', is_old: false }])
  const reason = await explainUnclaimable(sql, 'src_1')
  assert.equal(reason, 'owned_elsewhere')
})

test('explainUnclaimable: no matching row -> owned_elsewhere (never throws on a missing row)', async () => {
  const sql = fakeSql([])
  const reason = await explainUnclaimable(sql, 'src_1')
  assert.equal(reason, 'owned_elsewhere')
})

// ---- Stateful behavioural coverage of the five states -----------------------
//
// A JS mirror of claimSource's WHERE predicate (see the file header for why this, and not a live
// DB, is what's available here), driving a fake `sql` closed over one mutable in-memory row. This
// gets real execution-level confidence that claimSource forwards the right thing to the right
// place and interprets an empty vs non-empty result correctly; the verbatim predicate-tree test
// above is what actually pins the SQL text this mirror is meant to match.

type FakeSourceRow = {
  status: 'pending' | 'processing' | 'ready' | 'failed'
  batchJobOpen: boolean // a generation_work_items row for this source with status = 'submitted'
  processingUpdatedAtMs: number | null
  createdAtMs: number
}

function wouldClaim(row: FakeSourceRow, nowMs: number): boolean {
  // Defect 5: the open-job guard applies to every branch, not just 'processing' -- hoisted here
  // to match the hoisted SQL predicate.
  if (row.batchJobOpen) return false
  if (row.status === 'failed') return true
  if (row.status === 'processing') {
    return row.processingUpdatedAtMs === null || nowMs - row.processingUpdatedAtMs >= 5 * 60 * 1000
  }
  if (row.status === 'pending') {
    return nowMs - row.createdAtMs >= 5 * 60 * 1000
  }
  return false // 'ready'
}

function fakeClaimDb(row: FakeSourceRow, nowMs: number) {
  return (async (_strings: TemplateStringsArray, ..._values: unknown[]) => {
    if (!wouldClaim(row, nowMs)) return []
    row.status = 'processing'
    row.processingUpdatedAtMs = nowMs
    row.batchJobOpen = false
    return [{ id: 'src_1', claim_token: new Date(nowMs).toISOString() }]
  }) as unknown as Parameters<typeof claimSource>[0]
}

const NOW = Date.parse('2026-08-29T12:00:00.000Z')
const SIX_MIN_AGO = NOW - 6 * 60 * 1000
const ONE_MIN_AGO = NOW - 1 * 60 * 1000

test('claimSource state: failed -> claimable', async () => {
  const row: FakeSourceRow = { status: 'failed', batchJobOpen: false, processingUpdatedAtMs: null, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.ok(result, 'a failed source must be claimable unconditionally')
})

test('claimSource state: fresh processing (in-flight sync run) -> NOT claimable', async () => {
  const row: FakeSourceRow = { status: 'processing', batchJobOpen: false, processingUpdatedAtMs: ONE_MIN_AGO, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.equal(result, null, 'a heartbeating sync run must not be stolen')
})

test('claimSource state: stale processing, no open batch job -> claimable', async () => {
  const row: FakeSourceRow = { status: 'processing', batchJobOpen: false, processingUpdatedAtMs: SIX_MIN_AGO, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.ok(result, 'a stale processing row with nothing actually running must be reclaimable -- ' +
    'this is defect 1: sweep.ts fails the WORK ITEMS but never touches sources.status, so a ' +
    'wholesale batch failure must not be a permanent trap')
})

test('claimSource state: stale processing WITH an open (submitted) batch work item -> NOT claimable', async () => {
  const row: FakeSourceRow = { status: 'processing', batchJobOpen: true, processingUpdatedAtMs: SIX_MIN_AGO, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.equal(result, null, 'a batch job that is genuinely still running (an open submitted work ' +
    'item) must not be stolen just because the 5-minute lease looks stale -- batch jobs legitimately ' +
    'run for hours')
})

test('claimSource state: ready -> NOT claimable', async () => {
  const row: FakeSourceRow = { status: 'ready', batchJobOpen: false, processingUpdatedAtMs: SIX_MIN_AGO, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.equal(result, null, 'a successfully completed source must never be reclaimed')
})

test('claimSource state: fresh pending (just uploaded) -> NOT claimable', async () => {
  const row: FakeSourceRow = { status: 'pending', batchJobOpen: false, processingUpdatedAtMs: null, createdAtMs: ONE_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.equal(result, null, 'a freshly-created pending source must not be claimed out from under ' +
    'its own initial /process trigger (defect 3)')
})

test('claimSource state: old pending (confirmUpload threw after the S3 PUT) -> claimable', async () => {
  const row: FakeSourceRow = { status: 'pending', batchJobOpen: false, processingUpdatedAtMs: null, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.ok(result, 'a genuinely stale pending source has no other recovery path and must become claimable (defect 3)')
})

test('claimSource state: failed WITH an open (submitted) batch work item -> NOT claimable (Defect 5)', async () => {
  const row: FakeSourceRow = { status: 'failed', batchJobOpen: true, processingUpdatedAtMs: null, createdAtMs: SIX_MIN_AGO }
  const result = await claimSource(fakeClaimDb(row, NOW), 'src_1')
  assert.equal(result, null, 'a source that went failed while its work items are still submitted ' +
    'against a live batch job must not be reclaimed -- a restart would re-submit the same keys a ' +
    'still-live job would also resolve, producing duplicate content_items')
})

test('claimSource: exactly one of two concurrent claims on the same failed row wins', async () => {
  const row: FakeSourceRow = { status: 'failed', batchJobOpen: false, processingUpdatedAtMs: null, createdAtMs: SIX_MIN_AGO }
  const sql = fakeClaimDb(row, NOW)
  const first = await claimSource(sql, 'src_1')
  const second = await claimSource(sql, 'src_1')
  assert.ok(first, 'the first claim must win')
  assert.equal(second, null, 'the second claim must see the row already back in fresh processing ' +
    'and lose -- claiming is a single atomic UPDATE, so a second caller can never observe the ' +
    'pre-claim state')
})
