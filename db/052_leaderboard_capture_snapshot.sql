-- Migration 052: retain MVCC visibility provenance for transactional two-arm
-- capture. Requires 051. Historical immutable snapshots remain unmodified;
-- NULL explicitly means their capture snapshot was not recorded.
-- Read-only preflight: inspect leaderboard_snapshots columns and row counts.
alter table leaderboard_snapshots
  add column if not exists capture_snapshot text;
