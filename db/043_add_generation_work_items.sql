-- Migration 043: per-item durability for generation runs.
--
-- Why this exists. Vault generation accumulated every cluster's output in memory and
-- wrote it in a single transaction AFTER Promise.all over all clusters. A death at
-- cluster 150 of 167 lost all 150, and the run could not be restarted: sources.status
-- stuck at 'processing', confirmUpload is a no-op (its UPDATE requires 'pending'), and
-- nothing else calls /process. Re-uploading the zip was the only recovery.
--
-- It is also the prerequisite for the batch track. A job that returns in 24 hours has to
-- land its results against work items that still exist, with a stable key to reconcile on.
--
-- Named generically (generation_work_items, not vault_clusters) because this is the
-- reusable half: `item_key` is whatever the caller's unit of work is. For the vault path
-- it is `cluster.hubLocator`, which is unique and stable across re-runs of the same zip.
--
-- Additive only, per AGENTS.md. No DROP, no destructive change to an existing table.

CREATE TABLE IF NOT EXISTS generation_work_items (
  source_id         TEXT        NOT NULL,
  item_key          TEXT        NOT NULL,

  -- pending   : planned, not yet sent
  -- submitted : handed to a provider; job_ref identifies the job (batch only)
  -- done      : results committed. Set in the SAME transaction as the inserts, so
  --             "marked done" and "rows exist" can never disagree.
  -- failed    : terminal for this item; other items in the same run may still succeed
  status            TEXT        NOT NULL DEFAULT 'pending',

  -- Provider job identifier. NULL for the sync strategy, which has no job.
  job_ref           TEXT,

  -- The content_items ids this work item produced. This is what makes a --force re-run
  -- exact: delete precisely these rows rather than guessing from source_id, which cannot
  -- distinguish one cluster's output from another's (a chunk may belong to two clusters,
  -- and a locator can be nulled, so content_items.locator does not identify a cluster).
  result_ids        JSONB       NOT NULL DEFAULT '[]'::jsonb,

  -- Identifies the plan this item belonged to: the sorted item keys plus the config that
  -- decides what a key MEANS. If the stored fingerprint differs from the current plan, the
  -- clustering changed and old 'done' rows are not comparable -- a resume must REFUSE
  -- rather than silently skip clusters that have been redefined.
  plan_fingerprint  TEXT,

  error             TEXT,
  attempts          INTEGER     NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  PRIMARY KEY (source_id, item_key),
  CONSTRAINT generation_work_items_status_check
    CHECK (status IN ('pending', 'submitted', 'done', 'failed'))
);

-- The sweep query: every item still waiting on a provider job, across all sources. The
-- endpoint takes no sourceId -- a cron has no way to know which ids are outstanding.
CREATE INDEX IF NOT EXISTS generation_work_items_open_jobs_idx
  ON generation_work_items (status, job_ref)
  WHERE status = 'submitted';

-- Resume reads every item for one source at once.
CREATE INDEX IF NOT EXISTS generation_work_items_source_idx
  ON generation_work_items (source_id);

-- The plan a source's current work items belong to. Compared against the freshly computed
-- fingerprint before a resume is allowed to trust any 'done' row.
ALTER TABLE sources ADD COLUMN IF NOT EXISTS plan_fingerprint TEXT;
