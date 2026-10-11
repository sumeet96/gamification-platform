-- F6/F7: record the complete section batch captured for immutable standings.
-- Existing rows remain unchanged. Historical sectioned v6 rows with NULL
-- manifests intentionally fail closed in the application; they are never
-- filled, overwritten, or backfilled.
--
-- READ-ONLY PREFLIGHT:
--   select to_regclass('public.leaderboard_snapshots');
--   select count(*) from leaderboard_snapshots;
--   select count(*) from leaderboard_exposures;
--   select column_name, data_type from information_schema.columns
--     where table_schema = 'public' and table_name = 'leaderboard_snapshots'
--     order by ordinal_position;

alter table leaderboard_snapshots
  add column if not exists expected_sections jsonb;

alter table leaderboard_snapshots
  add constraint leaderboard_snapshots_expected_sections_check
  check (expected_sections is null or jsonb_typeof(expected_sections) = 'array')
  not valid;

alter table leaderboard_snapshots
  validate constraint leaderboard_snapshots_expected_sections_check;

-- READ-ONLY POST-APPLY VERIFICATION:
--   select conname, convalidated from pg_constraint
--     where conrelid = 'leaderboard_snapshots'::regclass
--       and conname = 'leaderboard_snapshots_expected_sections_check';
