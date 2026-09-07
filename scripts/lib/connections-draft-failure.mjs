// buildConnectionsStage's vault-snapshot branch (neon-functions/content-processor.ts) classifies
// WHY graph-based Connections drafting produced zero groups, so sources.games_report -- persisted
// and rendered in the instructor UI -- can tell "infrastructure never let drafting run" apart from
// "drafting ran and this content genuinely yields no groups." Before this module existed, both
// collapsed to the same `status: 'no-groups'`, which sent an instructor looking at their corpus for
// a problem that was actually a missing S3 object (confirmed live 7 Sep 2026, source
// src_5d9b7d9c22eecb8f -- no zip in the bucket at all, report still said 'no-groups').
//
// CRITICAL: the S3 fetch uses a presigned URL (getSignedUrl), which embeds AWS signature query
// parameters -- a bearer credential. games_report is persisted and rendered in the instructor UI, so
// a raw error message that happens to embed that URL (e.g. a fetch() TypeError whose message
// includes the request URL) must never survive into a report field. sanitizeDetail refuses anything
// that looks like a query string or an AWS signature param; only the full, unsanitised error goes to
// console.error. Do not "improve" this by putting the presigned URL or an unsanitised message into
// the report -- that is the credential leak this module exists to prevent.

// A bare `?` is too broad: real JSZip failures read "Corrupted zip ?" and "is this a zip file ?" --
// both would be withheld under a bare-`?` test, telling the operator a credential was present when
// the real cause was a bad zip (the exact misdirection this module exists to remove). These markers
// are all case-insensitive and target what actually indicates a signed URL/credential:
//   - `X-Amz-` -- every SigV4 query param name
//   - a URL-shaped query (`http(s)://...?...`) -- catches non-AWS presigned/token URLs too
//   - `AKIA` / `Signature=` -- belt-and-braces; SigV4 always uses X-Amz-Signature, so these don't
//     currently catch anything X-Amz- doesn't already, but they cover a credential-shaped string
//     that isn't formatted as a URL at all.
const CREDENTIAL_MARKER_RE = /x-amz-|akia|signature=/i
const SIGNED_URL_QUERY_RE = /https?:\/\/\S*\?/i

export function sanitizeDetail(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return 'unknown error'
  if (CREDENTIAL_MARKER_RE.test(raw) || SIGNED_URL_QUERY_RE.test(raw)) {
    return 'error detail withheld (contained a query string / signed-URL marker)'
  }
  return raw
}

// bucketKey identifies WHAT was looked for (e.g. `${subject}/${sourceId}.zip`) -- the plain S3 key,
// never the presigned URL. httpStatus is the fetch response's status, which is how the caller should
// detect this case (response status, not string-matching an error message). 404/403 mean the object
// genuinely isn't there (or isn't visible); anything else (503, 500, ...) is S3/network trouble that
// may well have nothing to do with whether a snapshot exists -- wording it as "not found" in that
// case would name the wrong cause, so the two get different phrasing under the same `status`.
export function snapshotMissingFailure(bucketKey, httpStatus) {
  const genuinelyMissing = httpStatus === 404 || httpStatus === 403
  const verb = genuinelyMissing ? 'no vault snapshot found at' : 'could not fetch the vault snapshot at'
  return {
    status: 'snapshot-missing',
    detail: `${verb} ${bucketKey}${httpStatus != null ? ` (HTTP ${httpStatus})` : ''}`,
  }
}

// Anything else thrown during graph-based drafting -- zip parse, loadVaultSnapshot, etc.
export function draftErrorFailure(bucketKey, rawMessage) {
  return {
    status: 'draft-error',
    detail: `graph-based drafting failed for ${bucketKey}: ${sanitizeDetail(rawMessage)}`,
  }
}

// Builds the report buildConnectionsStage returns when surviving.length === 0. `draftFailure` is
// whatever snapshotMissingFailure/draftErrorFailure produced, or null if drafting genuinely ran to
// completion and produced nothing -- 'no-groups' must remain the status ONLY in that null case.
export function noGroupsReport(draftFailure, proposed, rejectedByReason) {
  if (draftFailure) {
    return { status: draftFailure.status, detail: draftFailure.detail, proposed, passed: 0, rejectedByReason }
  }
  return { status: 'no-groups', proposed, passed: 0, rejectedByReason }
}
