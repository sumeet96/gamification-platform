# Current state — 29 August 2026 (late)

## Where we are

**The vault ingestion pipeline works end to end, in deployment, on both execution strategies.**
Verified live against `vault-dev` today — not inferred from tests. A synchronous run produced
**259 items from 39 clusters**; a batch run over the same clusters produced **280**. Both fully
provenanced, both with `result_ids` exactly matching inserted rows and zero duplicates.

Before today this path had **never produced content in deployment**. The 53 items measured in an
earlier session came from a standalone script, not the deployed function.

Slices 1–4 of `~/.claude/plans/if-it-is-not-polymorphic-summit.md` are complete and committed.
What remains is the sweep's automatic trigger, the staleness rule for batch-parked sources, and
Slice 5 (CLI + restart action).

## Working tree

- Branch `feat/vault-ingestion`, worktree `../Gamification-vault`, Neon branch `vault-dev`
  (isolation check passes).
- **Clean.** Last commit **`7d493ca`** — batch architecture. Before it `8775f40` (gloss/clue),
  `4f09e60` (three deploy-found defects), `5f85b69` (per-item durability), `47ce92d` (generation
  core), `71addbc` (corpus filter regression).
- One untracked file: `roster_paste.csv`. The ~40 scratch files from the previous session are gone.
- **Never `git add -A`** — course-material PDFs live in this tree.
- 745 tests pass. `npx tsc --noEmit` clean. `tsconfig.json` now sets `erasableSyntaxOnly: true`.

## In progress right now

Nothing mid-edit. Three things are deliberately left in a known state:

1. **The deployed function runs `gemini-3-flash-preview`, not `gemini-3.7-flash`.** A deploy-time
   env override, NOT in `.env.local`, so it reverts on the next plain `neon config apply`.
   `gemini-3.7-flash` was timing out on direct calls all afternoon (`ListModels` returned 200 in
   804ms, so the API is reachable and the degradation was model-specific). The 280 current items
   carry the preview model as `generator_model`.
2. **`STAGE:` markers overwrite `processing_message`** during a run, so the instructor UI shows
   `STAGE:clustered-39` rather than prose. They located the stall that hid three defects; decide
   whether they stay before this reaches a real instructor.
3. **The sweep only runs when called manually.** No trigger is wired.

## Decisions made this session

- **Rebuild the batch track rather than delete it** — the user's correction: it is architecture to
  repurpose in a later project where the corpus is large, not a cost optimisation for this one.
  See `[[judge-architecture-on-reuse-not-current-numbers]]` in memory.
- **The sweep is a route on the already-registered function**, not a separate one. The old
  `batch-resolver.ts` was never in `neon.ts`'s functions map and had therefore never run once.
- **Inline batch submission**, not the Files API. ~300KB for 39 items, ~1.3MB projected — far under
  the ceiling, and it avoids an entire file lifecycle. `INLINE_LIMIT_BYTES` fails loudly at the
  boundary and names the file-based escape hatch.
- **Correlation by `metadata.key`, never array position.** `InlinedRequest.metadata` round-trips.
- **`erasableSyntaxOnly: true`** — Node's strip-only TS mode rejects constructor parameter
  properties at runtime and `tsc` did not catch it. Now it does.

## Open questions / blocked on

- **The book itself.** ~15% written. `corpus: book` is 62 notes (was 40 — the definition populator
  was run with `--write`, adding 11 `definition_source: model` notes plus new ones). 39 clusters
  today; ~250 questions needs the finished book.
- **`gemini-3.7-flash` availability.** Unknown when it recovers. Revert the override then.
- **Duplicate concept notes** — `churn` ↔ `attrition rate` and five case-variant pairs. Reported,
  deliberately not auto-merged. The user's call.
- **Validator yield is now unmeasured again.** The 98.15% figure was taken on unfiltered material.

## Next 3 actions

1. **Wire the sweep trigger.** GitHub Actions schedule (every 15 min) POSTing `/sweep` with the
   bearer token — Vercel Hobby cron is ~daily, so it cannot drive this. Add a manual button too;
   never depend on a single trigger.
2. **Fix the staleness rule.** `deriveJobState` (`lib/instructor/upload-status.ts:22`) flips a
   batch-parked source to `stalled` after 5 minutes, though a job may legitimately run for hours.
   Exempt sources with a live `batch_job_id`, or key the threshold to the batch window.
3. **Slice 5** — `scripts/ingest-vault.ts` (with `--strategy=sync|batch`) and
   `restartProcessing()` in a new `app/instructor/courses/[id]/reprocess-actions.ts`. The claim
   UPDATE and the "return the real outcome" contract are specified in the plan file.

## Do not redo

- **Do not measure against `Ideaverse Lite 1.5.zip`.** Generic starter vault, not the corpus. Its
  numbers leaked into real-corpus arithmetic three times. The real corpus is **316 chunks → 39
  clusters** at k=2 with the current vault.
- **Report overlap by CHARACTERS, not chunk count.** Corrected three times.
- **Fire-and-forget is NOT broken.** I concluded it was and was wrong — a probe wrote
  `PROBE-BACKGROUND` 3s after the response returned. The real causes of the silent stalls were a
  pool connection held across the LLM call (`max: 5`) and an un-timed-out S3 fetch sitting before
  the first status write.
- **Do not trust a "tsc passes" or "already fixed" claim without running it.** Both were reported
  falsely during this work.
- **`retired_reason` is an allowlist** (`db/009`), and `sources.status` permits only
  `pending|processing|ready|failed`. Both were discovered by hitting the constraints.
- **Rejected: separate `batch-resolver` function** — that is exactly what went unregistered.
- **Rejected: GCS/`gcsUri` batch submission** — Vertex-only; this project is on the Developer API,
  and `lectures` is Neon S3-compatible storage, not GCS.
