// scripts/lib/connections-draft-failure.mjs -- classifies why buildConnectionsStage's vault-snapshot
// branch (neon-functions/content-processor.ts) produced zero groups, so sources.games_report can
// tell an S3/infra failure apart from content that genuinely yields no groups. Confirmed live 7 Sep
// 2026: source src_5d9b7d9c22eecb8f had no zip in the bucket at all, and games_report still said
// 'no-groups' -- these tests lock in the fix and the credential-sanitisation it depends on.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  sanitizeDetail,
  snapshotMissingFailure,
  draftErrorFailure,
  noGroupsReport,
} from '../scripts/lib/connections-draft-failure.mjs'

const bucketKey = 'DT-2026/src_5d9b7d9c22eecb8f.zip'

test('snapshotMissingFailure reports the bucket key and HTTP status, never a URL', () => {
  const failure = snapshotMissingFailure(bucketKey, 404)
  assert.equal(failure.status, 'snapshot-missing')
  assert.match(failure.detail, /DT-2026\/src_5d9b7d9c22eecb8f\.zip/)
  assert.match(failure.detail, /404/)
})

test('draftErrorFailure reports draft-error for anything else thrown', () => {
  const failure = draftErrorFailure(bucketKey, 'Unexpected token in JSON at position 0')
  assert.equal(failure.status, 'draft-error')
  assert.match(failure.detail, /DT-2026\/src_5d9b7d9c22eecb8f\.zip/)
  assert.match(failure.detail, /Unexpected token in JSON/)
})

test('noGroupsReport stays no-groups when drafting genuinely ran and found nothing', () => {
  const report = noGroupsReport(null, 3, { 'not-four-distinct-members': 3 })
  assert.deepEqual(report, { status: 'no-groups', proposed: 3, passed: 0, rejectedByReason: { 'not-four-distinct-members': 3 } })
})

test('noGroupsReport surfaces snapshot-missing instead of no-groups when the fetch never succeeded', () => {
  const failure = snapshotMissingFailure(bucketKey, 404)
  const report = noGroupsReport(failure, 0, {})
  assert.equal(report.status, 'snapshot-missing')
  assert.equal(report.proposed, 0)
  assert.equal(report.passed, 0)
  assert.match(report.detail, /404/)
})

test('noGroupsReport surfaces draft-error instead of no-groups for a thrown parse/load error', () => {
  const failure = draftErrorFailure(bucketKey, 'zip central directory not found')
  const report = noGroupsReport(failure, 0, {})
  assert.equal(report.status, 'draft-error')
  assert.match(report.detail, /zip central directory not found/)
})

test('sanitizeDetail passes through an ordinary message', () => {
  assert.equal(sanitizeDetail('zip central directory not found'), 'zip central directory not found')
})

test('sanitizeDetail withholds a message that embeds a presigned URL', () => {
  const leaky = 'fetch failed for https://lectures.s3.amazonaws.com/DT-2026/src.zip?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA...&X-Amz-Signature=deadbeef'
  const sanitized = sanitizeDetail(leaky)
  assert.doesNotMatch(sanitized, /X-Amz-/)
  assert.doesNotMatch(sanitized, /AKIA/)
  assert.doesNotMatch(sanitized, /\?/)
})

test('sanitizeDetail withholds any message containing a bare query string, not just X-Amz- ones', () => {
  const sanitized = sanitizeDetail('GET https://lectures.s3.amazonaws.com/foo?token=secret failed')
  assert.doesNotMatch(sanitized, /token=secret/)
})

test('draftErrorFailure never lets a presigned URL survive into its detail', () => {
  const leaky = 'TypeError: fetch failed https://lectures.s3.amazonaws.com/x.zip?X-Amz-Signature=deadbeef'
  const failure = draftErrorFailure(bucketKey, leaky)
  assert.doesNotMatch(failure.detail, /X-Amz-Signature=deadbeef/)
})

test('sanitizeDetail handles a non-string/empty message without throwing', () => {
  assert.equal(sanitizeDetail(''), 'unknown error')
  assert.equal(sanitizeDetail(undefined), 'unknown error')
})

// Fix (7 Sep 2026 report follow-up): a bare `?` withheld legitimate JSZip error text, telling the
// operator a credential was present when the real cause was a corrupt/non-zip file. These two are
// the actual strings JSZip throws -- both contain `?` and neither is a signed URL.
test('sanitizeDetail passes through a real JSZip "Corrupted zip" error containing a bare ?', () => {
  const msg = 'End of data reached (data length = 0, asked index = 4). Corrupted zip ?'
  assert.equal(sanitizeDetail(msg), msg)
})

test('sanitizeDetail passes through a real JSZip "not a zip file" error containing a bare ?', () => {
  const msg = "Can't find end of central directory : is this a zip file ? If it is, see https://stuck-in-the-middle-with-gitlab.com"
  assert.equal(sanitizeDetail(msg), msg)
})

test('sanitizeDetail redacts on AKIA even without an X-Amz- marker or a URL', () => {
  const sanitized = sanitizeDetail('sig=deadbeefcafe&Credential=AKIAEXAMPLE')
  assert.doesNotMatch(sanitized, /AKIAEXAMPLE/)
})

test('sanitizeDetail redacts on Signature= even without an X-Amz- marker or a URL', () => {
  const sanitized = sanitizeDetail('rejected: Signature=deadbeefcafe did not match')
  assert.doesNotMatch(sanitized, /deadbeefcafe/)
})

// Fix 3: 404/403 read as genuinely missing; anything else (5xx, etc.) must not claim "not found" --
// that names the wrong cause when the object may well exist and S3/the network is just misbehaving.
test('snapshotMissingFailure words a 404 as genuinely missing', () => {
  const failure = snapshotMissingFailure(bucketKey, 404)
  assert.match(failure.detail, /no vault snapshot found at/)
})

test('snapshotMissingFailure words a 503 as a fetch failure, not "not found"', () => {
  const failure = snapshotMissingFailure(bucketKey, 503)
  assert.doesNotMatch(failure.detail, /no vault snapshot found/)
  assert.match(failure.detail, /could not fetch the vault snapshot at/)
  assert.match(failure.detail, /503/)
})
