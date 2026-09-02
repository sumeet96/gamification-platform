# Current state — 31 August 2026

## Where we are

**Slice 5 shipped, then three more silent-data-loss bugs were found by actually running the
deployed pipeline.** Commits `06a6ca5` (Slice 5: CLI + restart action + heartbeat fix) and
`be07e19` (three bugs found in situ). Full account: `HANDOFF.md` §48.

**Correction to a false claim in the previous checkpoint.** This file previously said the 280
vault items "carry the preview model as `generator_model`". That was false — measured directly
against `vault-dev`, `generator_model` is NULL for **all 644** `content_items`, live and retired,
on every path. The column existed; nothing had ever written it. The pre-existing 644 rows are
deliberately left NULL — their model is not reliably known, and inventing provenance for research
data is worse than a null. `generator_model` now gets written going forward (see below), but
**do not trust anything this file says about `generator_model` on rows written before 31 Aug 2026**
without re-checking the database.

Slices 1–5 of `~/.claude/plans/if-it-is-not-polymorphic-summit.md` are now complete and committed.
What remains: the sweep's automatic trigger, and the staleness rule for batch-parked sources.

## Working tree

- Branch `feat/vault-ingestion`, worktree `../Gamification-vault`, Neon branch `vault-dev`
  (isolation check passes).
- Last commits: `be07e19` (three deploy-found defects) then `06a6ca5` (Slice 5) then `7d493ca`
  (batch architecture).
- One untracked file: `roster_paste.csv`.
- **Never `git add -A`** — course-material PDFs live in this tree.

## In progress right now

A generation rerun is in flight, started via a shell-level `GEMINI_MODEL=gemini-3-flash-preview`
override (shell env beats `--env-file`, verified) — its outcome is **not yet known** as this is
written. Do not assume a result for it; check `vault-dev` directly before citing a number.

Also open, deliberately left as-is:

1. **`.env.local`'s `GEMINI_MODEL` was changed to `gemini-3.5-flash-lite` this session.** The
   deployed function's env still carries whatever `.env.local` said at its last deploy — a UI
   upload and a CLI run can therefore use different models without anything flagging it.
2. **The sweep only runs when called manually.** No trigger is wired.
3. **`deriveJobState` staleness rule is still unfixed** — a batch-parked source displays as
   `stalled`, and the new Restart button correctly refuses to act on it rather than double-running.

## Decisions made this session

- **The `TURBO_PASSWORD` override in the plan was deliberately not built.** There is no
  `TURBO_PASSWORD` anywhere in the tree, and batch is not selectable from the UI — "run sync
  instead of batch" would have been sync-vs-sync. Do not re-add it from a literal reading of the
  plan file.
- **The claim token IS `processing_updated_at`.** The heartbeat now beats every 60s (per-path
  ceiling: PDF 28 min; vault sized from pending item count, 45 min floor, 4 h max) specifically so
  that `releaseAsFailed` no-ops while a run is genuinely alive. A static uuid token would let the
  failure write-back mark a healthy run failed — do not "simplify" this into one.
- **`generator_model` is read from the actual call site, not `GEMINI_MODEL`.** The batch path uses
  Google's returned `BatchJob.model`, because the env var can change between submit and sweep.

## Measurements this session (stated with their caveat)

- Real corpus: 316 chunks → 137 edges → 20 hubs → 39 clusters. `corpus: book` is now 66 notes (was
  62). `MCQS_PER_CLUSTER = 3` → MCQ target 117.
- First run, `gemini-3.5-flash-lite`: 210 items (146 term_definition, 64 mcq) = 55% MCQ yield.
- Prior runs, `gemini-3-flash-preview`: 259 (sync) / 280 (batch) ≈ 92% MCQ yield.
- **Not a clean A/B** — this is also the first yield measurement on the correctly-filtered corpus
  (the PowerShell-zip backslash bug below was live for the earlier runs too), so model and
  corpus-filter fix are confounded here.
- Model probe (30 Aug): `gemini-3.7-flash` still 503s ("high demand") after 37s.
  `gemini-3-flash-preview` 1.3s, `gemini-3.5-flash-lite` 0.8s, `gemini-3.6-flash` 31s.
  `gemini-3.6-flash-lite` does not exist — lite variants stop at 3.5.

## Deploy state

Function then app, mandated order, twice. Function:
`br-delicate-bar-axurxl93-contentprocessor…neon.tech`, verified 401 unauthenticated. App preview:
`gamification-vault-qqt46qhf3-sumeet96s-projects.vercel.app`. `.neon` still pins `vault-dev`,
isolation guard passed before every step. Nothing deployed with `--prod`.

## Open questions / blocked on

- **No browser verification of anything in Slice 5.** `spike-data/` is gitignored and absent from
  this worktree, so the walkthrough scripts referenced elsewhere aren't available here.
- **The parse-failure fix (`parseClusterOutput` reporting `parseFailed`) is verified at test level
  only**, not yet observed against a real in-situ parse failure post-fix.
- **Duplicate concept notes** — `churn` ↔ `attrition rate` and five case-variant pairs. Reported,
  deliberately not auto-merged. The user's call.
- **The book itself.** ~15% written, `corpus: book` now 66 notes.

## Next 3 actions

1. **Check the in-flight `gemini-3-flash-preview` rerun and record its actual yield** before citing
   a number for it — nothing above should be assumed.
2. **Wire the sweep trigger.** GitHub Actions schedule (every 15 min) POSTing `/sweep` with the
   bearer token — Vercel Hobby cron is ~daily and cannot drive this. Add a manual button too; never
   depend on a single trigger.
3. **Fix the staleness rule.** `deriveJobState` (`lib/instructor/upload-status.ts:22`) flips a
   batch-parked source to `stalled` after 5 minutes though a job may legitimately run for hours.
   Exempt sources with a live `batch_job_id`, or key the threshold to the batch window.

## Do not redo

- **Do not trust "the 280 items carry `generator_model`" or any similar provenance claim about
  rows written before 31 Aug 2026** — it was checked and found false; see above.
- **Do not measure against `Ideaverse Lite 1.5.zip`.** Generic starter vault, not the corpus. The
  real corpus is 316 chunks → 39 clusters at k=2.
- **Report overlap by CHARACTERS, not chunk count.**
- **Fire-and-forget is NOT broken** — confirmed by probe in the previous session; the real causes
  of earlier silent stalls were a pool connection held across the LLM call and an un-timed-out S3
  fetch.
- **Do not build a static/uuid claim token for `releaseAsFailed`** — the live-vs-stale check
  depends on it being `processing_updated_at`, which the heartbeat updates.
- **Do not zip the vault with a tool that emits backslash separators without checking
  `loadVaultSnapshot`'s path normalisation is actually running** — a PowerShell
  `Compress-Archive` zip silently produced 0 edges and 27 fallback clusters instead of 39 before
  the fix in `be07e19`; a filtered graph with chunks but zero edges now fails loudly instead.
- **`retired_reason` is an allowlist** (`db/009`), and `sources.status` permits only
  `pending|processing|ready|failed`.
- **Rejected: separate `batch-resolver` function** — that is exactly what went unregistered before.
- **Rejected: GCS/`gcsUri` batch submission** — Vertex-only; this project is on the Developer API.
