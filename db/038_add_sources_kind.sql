-- db/038_add_sources_kind.sql

alter table sources add column if not exists kind text not null default 'pdf';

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
