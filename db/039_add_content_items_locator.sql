-- db/039_add_content_items_locator.sql

alter table content_items add column if not exists locator text;

-- Backfill locator for existing rows.
-- Working default from spec: "<source_id> p.<page>" for PDF rows (all existing rows).
-- When page is null, locator remains null.
update content_items set locator = source_id || ' p.' || page
where locator is null and page is not null;
