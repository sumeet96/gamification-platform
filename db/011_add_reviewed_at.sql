-- db/011_add_reviewed_at.sql

alter table content_items
  add column if not exists reviewed_at timestamptz;
