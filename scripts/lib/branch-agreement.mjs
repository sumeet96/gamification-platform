// scripts/lib/branch-agreement.mjs -- pure branch-id extraction and comparison for
// scripts/check-isolation.mjs's bucket/function-URL agreement check. Added 6 Sep 2026 after
// scripts/make-vault-env.mjs left AWS_ENDPOINT_URL_S3 pointed at the PILOT's bucket while
// CONTENTPROCESSOR_URL correctly pointed at the vault branch -- see docs/architecture/
// vault-branch-isolation.md "gotcha 2". No fs, no process.env, no network: given two hostnames it
// says whether they name the same Neon branch. Split out so this is unit-testable without a live
// function or bucket, same convention as the rest of scripts/lib.
//
// Two hostname shapes, same branch id, different suffix:
//   CONTENTPROCESSOR_URL host: br-delicate-bar-axurxl93-contentprocessor.compute.c-4...
//   AWS_ENDPOINT_URL_S3 host : br-delicate-bar-axurxl93.storage.c-4...
// The branch id itself contains hyphens ("delicate-bar-axurxl93"), so this cannot naively split on
// "-" -- it takes the first dot-delimited label off the hostname, then strips a trailing
// "-<functionName>" suffix ONLY when that exact function name is given and present as a
// hyphen-delimited tail. If a differently-named function is ever deployed, this does not guess --
// it returns the whole label (function name still attached), which then fails to agree with the
// storage branch id and the caller fails loudly. That is the safe direction: a wrong extraction
// must show up as a mismatch, never as a false agreement.

/**
 * @param {string | undefined} urlString
 * @param {{ functionName?: string }} [opts]
 * @returns {string | null} the branch id, or null if the value is missing or unparseable.
 */
export function extractBranchId(urlString, opts = {}) {
  const { functionName } = opts
  let hostname
  try {
    hostname = new URL(urlString ?? '').hostname
  } catch {
    return null
  }
  const label = hostname.split('.')[0]
  if (!label) return null
  if (functionName && label.endsWith(`-${functionName}`)) {
    return label.slice(0, -(functionName.length + 1))
  }
  return label
}

/** True iff both branch ids were extracted successfully AND are identical. */
export function branchIdsAgree(a, b) {
  return a !== null && b !== null && a === b
}

// Verified 6 Sep 2026 against the live vault-dev branch (docs/architecture/vault-branch-
// isolation.md step 1: `vault-dev` / `br-delicate-bar-axurxl93`). Hardcoded rather than derived
// from NEON_BRANCH so a future branch rename shows up as a loud diff against this constant, not a
// silent redefinition of what "correct" means.
export const VAULT_BRANCH_ID = 'br-delicate-bar-axurxl93'

/**
 * The bucket/function-URL agreement decision behind scripts/check-isolation.mjs, pulled out so it
 * is unit-testable without that script's git/env side effects. Given what the script already
 * computed (which line it's on, the two extracted branch ids, and why either extraction failed, if
 * it did), returns a failure message or null.
 *
 * Three outcomes:
 *   1. One or both branch ids missing/unparseable ("skip"). Off the vault line this is a legitimate
 *      skip (plenty of dev setups leave these unset) -- null. On the vault line a skip is promoted
 *      to a hard failure: this is exactly the check that would have caught the 24 Aug 2026 incident
 *      (make-vault-env.mjs left AWS_ENDPOINT_URL_S3 on the pilot's bucket), so silently passing a
 *      skip there would defeat the point of the check.
 *   2. The two ids are extracted but genuinely differ -- wrong on every line, no exception.
 *   3. The two ids agree, but at the wrong branch for this line: the vault line not on
 *      VAULT_BRANCH_ID (pre-existing), or the pilot/unclassified line agreeing AT VAULT_BRANCH_ID
 *      (Fix, 6 Sep 2026) -- both function and bucket pointed at the vault line's, which would send a
 *      pilot upload into vault-dev while the `sources` row stays on main, silent on both sides.
 *
 * @param {boolean} isVaultLine
 * @param {string | null} functionBranchId
 * @param {string | null} storageBranchId
 * @param {string[]} missing - reasons a branch id could not be extracted (empty when both parsed)
 * @returns {string | null}
 */
export function bucketFunctionAgreementFailure(isVaultLine, functionBranchId, storageBranchId, missing) {
  if (missing.length > 0) {
    if (!isVaultLine) return null // legitimate skip off the vault line
    return `Bucket/function agreement check could not run on the vault line (${missing.join(', ')}).\n` +
      `  This is the check that would have caught the 24 Aug 2026 incident where the vault line's\n` +
      `  bucket was left pointed at the pilot's -- refusing to treat a skipped check as a pass\n` +
      `  here. Set both vars (npx neon deploy / neon env pull writes both for the branch pinned\n` +
      `  in .neon).`
  }

  if (!branchIdsAgree(functionBranchId, storageBranchId)) {
    return `CONTENTPROCESSOR_URL and AWS_ENDPOINT_URL_S3 point at DIFFERENT Neon branches:\n` +
      `  CONTENTPROCESSOR_URL -> "${functionBranchId}"\n` +
      `  AWS_ENDPOINT_URL_S3  -> "${storageBranchId}"\n` +
      `  One of the two is pointed at the wrong branch -- an upload would write into the OTHER\n` +
      `  line's bucket. See docs/architecture/vault-branch-isolation.md "gotcha 2".`
  }

  if (isVaultLine && functionBranchId !== VAULT_BRANCH_ID) {
    return `Vault line is on Neon branch "${functionBranchId}", not the known vault branch\n` +
      `  "${VAULT_BRANCH_ID}" (verified 6 Sep 2026, scripts/lib/branch-agreement.mjs). If this is\n` +
      `  a deliberate new vault branch, update VAULT_BRANCH_ID there; otherwise something is\n` +
      `  pointed at the wrong place.`
  }

  // Fix, 6 Sep 2026: the mirror of the check above. On the pilot (or an unclassified/detached-HEAD)
  // line, agreeing at exactly the VAULT branch id is not a pass -- it means this line's function and
  // bucket are BOTH pointed at the vault line's. We deliberately do NOT add a PILOT_BRANCH_ID
  // constant to check the reverse direction here: the mirror case (vault line pointed at pilot ids)
  // is already caught by the isVaultLine branch above, so a second constant would add little, and
  // the pilot's branch id is not known in this worktree -- reading it would mean entering the pilot
  // worktree, which AGENTS.md forbids. Fabricating a guessed value would be worse than omitting it.
  if (!isVaultLine && functionBranchId === VAULT_BRANCH_ID) {
    return `The pilot/unclassified line is pointed at the VAULT line's function and bucket\n` +
      `  (Neon branch "${functionBranchId}").\n` +
      `  An upload here would be processed into vault-dev by the vault function while the\n` +
      `  "sources" row is written on main -- silent on both sides. Use this line's OWN\n` +
      `  .env.local, not the vault worktree's.`
  }

  return null
}

/**
 * Accumulates independent failure messages into one report, the way check-isolation.mjs combines
 * (for example) a database mismatch with a bucket/function mismatch instead of stopping at the
 * first. Falsy additions are no-ops; two truthy messages are joined with a blank line.
 *
 * @param {string | null} existing
 * @param {string | null | undefined} addition
 * @returns {string | null}
 */
export function appendFailure(existing, addition) {
  if (!addition) return existing
  return existing ? existing + '\n\n' + addition : addition
}
