# Current state — 6 September 2026

## Where we are

The vault ingestion line is code-complete through slice 5 and the sweep trigger path, and — for the
first time — the deployed artifact has been probed rather than assumed. Commit `3c8242f` (sweep
trigger, `batch_parked`, sweep-only token) had already landed before this session began, so two of
the previous checkpoint's three "next actions" were done on arrival. This session measured the rerun
yield, **found and fixed a dead `SWEEP_TOKEN` in the deployed function**, and shipped two isolation
guards (`1ea235d`). What remains unbuilt: nothing in the plan. What remains undone: the external cron
job is not registered, and **no part of slice 5 or the sweep path has ever been opened in a browser.**

## Working tree

- Branch `feat/vault-ingestion`, worktree `../Gamification-vault`, Neon branch `vault-dev`.
  Isolation guard passes, including the new bucket check.
- Last commit `1ea235d` "feat: isolation guards for branch-scoped buckets and deployed secrets",
  pushed to origin. Before it, `3c8242f`.
- Uncommitted: **nothing** except untracked `roster_paste.csv` (see Open questions).
- **Never `git add -A`** — course-material PDFs live in this tree.

## In progress right now

**Nothing is half-finished.** The session ended at a clean commit, pushed, with 871 tests passing.

The one task that was attempted and blocked: registering the external cron job. `console.cron-job.org`
redirected to a sign-in page and signing in is not something Claude does. A browser tab was left open
on that login screen. Everything needed is in `docs/architecture/vault-branch-isolation.md` step 7;
the exact values are:

- URL `https://br-delicate-bar-axurxl93-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/sweep`
- `POST`, no body, header `Authorization: Bearer <SWEEP_TOKEN>` (the 64-char value in `.env.local`)
- every 15 minutes; enable retries if offered (see the transient note below)
- use `SWEEP_TOKEN`, **never** `CONTENTPROCESSOR_TOKEN`

## Decisions made this session

- **Two guards, not one** — `check-isolation.mjs` stays offline (no network) so it can remain
  mandatory before every migration and generation run; the HTTP token probe went into a separate
  `check-deployed-secrets.mjs` run after deploys. Folding them would make the pre-migration guard slow
  and make it fail whenever the function is merely down.
- **The bucket check is derived from the env, not hardcoded** — `CONTENTPROCESSOR_URL` and
  `AWS_ENDPOINT_URL_S3` both embed the Neon branch id, so requiring they agree catches the 24 Aug
  incident without inventing a pilot hostname.
- **No `PILOT_BRANCH_ID` constant, though the reviewer asked for one.** The pilot's branch id is not
  knowable from this worktree without entering the pilot directory (forbidden), and a guessed value
  inside an isolation guard is worse than a documented gap. The mirror direction is already covered.
  Do not "complete" this from a literal reading of the review.
- **`check-deployed-secrets.mjs` never sends `CONTENTPROCESSOR_TOKEN` to `/process` or `/boards`.**
  That token IS authorised there; the probe would trigger real content processing. It looks like an
  omission in the matrix and is commented as deliberate.
- **The 92% MCQ yield figure is retired.** It was measured on the corpus mangled by the PowerShell-zip
  backslash bug. Cite 79% (`gemini-3-flash-preview`) and 55% (`gemini-3.5-flash-lite`), which is a
  clean A/B — same source snapshot `src_5d9b7d9c22eecb8f`, same 39 clusters, model the only variable.

## Open questions / blocked on

- **Cron registration — blocked on you.** Requires signing in to cron-job.org.
- **`roster_paste.csv` is untracked and NOT gitignored** — 110 roll numbers, in a repo that has
  already had one accidental commit, and roll numbers are what signup claims identity against.
  Offered to add it to `.gitignore`; the user has not answered. Unresolved.
- **Still no browser verification of slice 5 or the sweep path.** `spike-data/` is gitignored and
  absent from this worktree. This remains the single largest gap; `AGENTS.md` is explicit that
  API-level verification is structurally blind to UI failure.
- **The cold-start transient.** A probe got no HTTP response at all on 3 of 3 runs today, always the
  first request of a run, never a retry. Almost certainly a cold-start connection reset on an idle
  function. Not diagnosed further. It matters because the 15-min scheduler will nearly always BE the
  first request after idle.
- **Duplicate concept notes** — `churn` ↔ `attrition rate` plus five case-variant pairs. Reported
  earlier, deliberately not auto-merged. Still the user's call.

## Next 3 actions

1. **Register the cron job** (values above), then confirm with
   `node --env-file=.env.local scripts/check-deployed-secrets.mjs` and by watching a tick land.
2. **Open a browser as a student and as an instructor** against the preview deployment. Six tiles
   have never been played; slice 5 and the sweep UI have never been seen. This is the oldest and
   most dangerous outstanding gap, not a formality.
3. **Decide on `roster_paste.csv`** — gitignore it or delete it. One line of work, real downside if
   forgotten.

## Do not redo

- **Do not re-measure the rerun yield.** 93 mcq + 179 terms = 272 items, 79%, 39/39 work items done,
  measured directly against `vault-dev` on 6 Sep. Recorded in `HANDOFF.md` §49.
- **Do not cite 92% MCQ yield** — pre-fix corpus. See Decisions above.
- **Do not trust `generator_model` on rows written before 31 Aug 2026** — NULL by design on the older
  644 rows; populated on exactly the 482 written since.
- **Do not add `PILOT_BRANCH_ID`** with a guessed value — see Decisions.
- **Do not "complete" the probe matrix** in `check-deployed-secrets.mjs` by sending
  `CONTENTPROCESSOR_TOKEN` to `/process` or `/boards` — it would trigger real work.
- **Do not remove the 404-on-nonexistent-route probe.** Without it a blanket catch-all would make
  every "correctly refused" line pass while proving nothing.
- **Do not run `neon deploy` without `--env .env.local`** — that is exactly how the dead
  `SWEEP_TOKEN` shipped past 840 green tests.
- **Do not build a static/uuid claim token for `releaseAsFailed`** — the live-vs-stale check depends
  on it being `processing_updated_at`, which the heartbeat updates.
- **Do not re-add the `TURBO_PASSWORD` override** from a literal reading of the plan file. Note the
  previous checkpoint's supporting claim was wrong — `TURBO_PASSWORD` DOES exist in `.env.local` —
  but the decision stands on its other reason: batch is not selectable from the UI.
- **Do not measure against `Ideaverse Lite 1.5.zip`** — generic starter vault, not the corpus.
- **Do not zip the vault with PowerShell `Compress-Archive`** without checking path normalisation.
- **Rejected: separate `batch-resolver` function**; **rejected: GCS/`gcsUri` batch submission**
  (Vertex-only; this project is on the Developer API).
- **`retired_reason` is an allowlist** (`db/009`); `sources.status` permits only
  `pending|processing|ready|failed`.
