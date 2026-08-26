-- db/038_add_source_kind.sql

do $$
begin
  if not exists (
    select 1 from information_schema.columns 
    where table_name = 'sources' and column_name = 'kind'
  ) then
    alter table sources add column kind text not null default 'pdf';
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'sources_kind_check'
      and conrelid = 'sources'::regclass
  ) then
    alter table sources
      add constraint sources_kind_check
      check (kind in ('pdf', 'docx', 'pptx', 'vault_snapshot'));
  end if;
end $$;
