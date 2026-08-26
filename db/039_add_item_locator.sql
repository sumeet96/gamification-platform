-- db/039_add_item_locator.sql

do $$
begin
  if not exists (
    select 1 from information_schema.columns 
    where table_name = 'content_items' and column_name = 'locator'
  ) then
    alter table content_items add column locator text;
  end if;
end $$;

-- Backfill locator for existing PDF rows so they have a citable string
update content_items ci
set locator = s.id || ' p.' || ci.page
from sources s
where ci.source_id = s.id
  and ci.locator is null
  and ci.page is not null;
