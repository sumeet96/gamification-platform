import { neon } from '@neondatabase/serverless'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const sql = neon(process.env.DATABASE_URL)
const [row] = await sql`
  select
    (select count(*)::int from board_attempts) as attempts,
    to_regclass('public.board_attempt_progress') as progress_table,
    (select count(*)::int from information_schema.columns
      where table_schema='public' and table_name='board_attempts'
        and column_name in ('scoring_snapshot','snapshot_version','current_progress_version','token_event_id','serve_event_id','round_stop_event_id')) as new_columns
`
console.log(JSON.stringify(row))
if (row.attempts !== 0 || row.progress_table !== null || row.new_columns !== 0) {
  throw new Error('db/043 preflight failed: target is not the expected empty db/042 foundation')
}
