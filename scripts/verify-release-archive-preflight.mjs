import pg from 'pg'

const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('DATABASE_URL is required')

const client = new pg.Client({ connectionString })

try {
  await client.connect()
  await client.query('begin read only')
  const { rows: [catalog] } = await client.query(`
    with archive_definition as (
      select coalesce(
        pg_get_functiondef(to_regprocedure('public.soft_delete_content_release(bigint,text,boolean)')),
        ''
      ) as body
    )
    select
      current_database() as database_name,
      to_regclass('public.content_releases') is not null as has_content_releases,
      exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'content_releases'
          and column_name = 'deleted_at' and data_type = 'timestamp with time zone'
      ) as has_archive_column,
      to_regclass('public.instructor_diagnostic_reports') is not null as has_reports_table,
      to_regprocedure('public.reactivate_content_release(bigint,text)') is not null as has_reactivate_function,
      to_regprocedure('public.soft_delete_content_release(bigint,text,boolean)') is not null as has_archive_function,
      exists (
        select 1 from pg_trigger
        where tgname = 'courses_reject_archived_active_release'
          and tgrelid = 'public.courses'::regclass and tgenabled <> 'D'
      ) as has_enabled_active_archive_guard,
      to_regprocedure('public.purge_candidate_release(bigint,text)') is not null as has_legacy_purge_function,
      body ~* 'from\\s+courses\\s+where\\s+id\\s*=\\s*p_course_id\\s+for\\s+update'
        as archive_locks_course_before_active_check,
      body ~* 'status\\s+in\\s*\\(''queued'',\\s*''running''\\)'
        and body ~* 'course_generation_leases'
        as archive_blocks_pending_generation,
      exists (
        select 1 from pg_trigger
        where tgname = 'content_releases_no_delete'
          and tgrelid = 'public.content_releases'::regclass
          and tgenabled <> 'D'
      ) as has_enabled_no_delete_trigger
    from archive_definition
  `)
  await client.query('rollback')
  process.stdout.write(`${JSON.stringify(catalog, null, 2)}\n`)
} catch (error) {
  try {
    await client.query('rollback')
  } catch {
    // Connection failures can occur before a transaction exists.
  }
  throw error
} finally {
  await client.end()
}
