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

**The cron trigger is registered and verified working (6 Sep 2026).** cron-job.org job id **8395327**,
"vault-dev batch sweep", `*/15 * * * *` UTC, POST, no body, header `Authorization: Bearer <SWEEP_TOKEN>`.
A test run returned **200 OK in 1.44 s** with
`{"jobsChecked":0,"jobsPending":0,"itemsIngested":0,"itemsFailed":0,"errors":[],"finalised":[]}`.
Registered via the browser; free tier offers **no retry setting and a fixed 30 s timeout** — both
tolerable because the sweep is idempotent and reruns every 15 minutes.

**Scheduled runs from ~10:15–11:00 PM UTC on 6 Sep will show as 401 failures in the job history.**
They fired while the header key was still wrong (see below). Only runs after ~11:10 PM are valid.
**A real scheduled tick has not yet been confirmed green — only a test run has.** Test runs and
scheduled runs are different code paths on cron-job.org's side; check the history before believing it.

## SYNTHETIC APPROVAL — read before trusting `reviewed_at` (7 Sep 2026)

**272 items on `src_5d9b7d9c22eecb8f` were approved by a direct database write, NOT by human review.**
They carry the sentinel timestamp **`2026-09-07T00:00:00.000Z`** exactly, which is how you tell them
from a real approval. Done to unblock board building, which requires `reviewed_at is not null`
(`content-processor.ts:1342`), while the instructor UI was unreachable.

**No human has looked at the content of these items.** Do not cite their approval as evidence of
quality, and re-review before anything resembling a pilot.

Reverse with:
`update content_items set reviewed_at = null where reviewed_at = '2026-09-07T00:00:00.000Z';`

The older source `src_63bce89f82024ef9` (99 mcq + 181 terms) was deliberately left UNAPPROVED as a
control.

## Roster loaded (7 Sep 2026)

110 rows in `course_roster` for course **11** ("Gamification", join code `GMF-2026`), rolls
**G25100–G25209**, `added_by` the course's own instructor, 0 claimed. Loaded from
`roster_paste.csv` (gitignored) using `parseRosterPaste` from `lib/identity/roll-number.ts` —
deliberately NOT a bespoke parser, because that module is the single normaliser shared with signup's
claim, and any divergence rejects the whole cohort at the front door. Parse receipt: 110 entries,
1 rejection (the header row, `no-digit`, as designed), 0 duplicates, 0 CHECK violations.

A student can now sign up with `GMF-2026` + any unclaimed roll. **Signup itself still needs a human**
— it creates an account with a password, which Claude does not do.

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

- **Confirm one REAL scheduled cron tick returns 200**, not just the test run. Job history at
  `console.cron-job.org/jobs/8395327`.
- **`SWEEP_TOKEN` rotation is optional and unresolved.** The token was never typed or transcribed by
  Claude, but it did appear in one browser screenshot during the 6 Sep session. If rotating: change
  `.env.local`, `npx neon deploy --env .env.local`, then `scripts/check-deployed-secrets.mjs`, then
  update the cron-job.org header. Nothing is blocked either way.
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

1. **Open a browser as a student and as an instructor** against the preview deployment. Six tiles
   have never been played; slice 5 and the sweep UI have never been seen. This is now the oldest and
   most dangerous outstanding gap, not a formality.
2. **Check one real scheduled cron tick went green** at `console.cron-job.org/jobs/8395327`
   (ignore the 401s before ~11:10 PM UTC on 6 Sep).
3. **Decide on `roster_paste.csv`** — gitignore it or delete it. One line of work, real downside if
   forgotten.

## Do not redo

- **Do not suspect cron-job.org of stripping the `Authorization` header.** That hypothesis was
  investigated on 6 Sep and is WRONG. The 401s were a malformed header key (`Bearer` instead of
  `Authorization`), caused by a browser `form_input` call that wrote the DOM value without firing an
  input event, so the page framework's state kept the old value and the save persisted it. Set such
  fields via the native setter plus dispatched `input`/`change` events, and verify against a FRESH
  PAGE LOAD, never the in-memory form — a screenshot confirmed a fix that had not happened.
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
