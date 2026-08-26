-- db/040_add_source_index_and_warnings.sql

do $$
begin
  if not exists (
    select 1 from information_schema.columns 
    where table_name = 'sources' and column_name = 'knowledge_index'
  ) then
    alter table sources add column knowledge_index text;
  end if;

  if not exists (
    select 1 from information_schema.columns 
    where table_name = 'sources' and column_name = 'lint_warnings'
  ) then
    alter table sources add column lint_warnings jsonb not null default '[]'::jsonb;
  end if;
end $$;
