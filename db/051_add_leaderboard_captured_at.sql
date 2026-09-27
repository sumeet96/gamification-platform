-- Migration 051: add captured_at column to leaderboard_snapshots
--
-- Apply after db/050. This is additive. Read-only preflight before applying:
--
--   select count(*) from leaderboard_snapshots;
--
-- New captures explicitly supply the first capture statement's database start
-- time, distinct from the nominal refresh boundary (boundary_at). The default
-- on historical rows does not prove their visibility; migration 052's nullable
-- capture_snapshot makes that missing provenance explicit.

alter table leaderboard_snapshots
  add column if not exists captured_at timestamptz not null default now();
