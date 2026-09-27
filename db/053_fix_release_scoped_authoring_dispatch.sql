-- Migration 053: make the release-scoped authoring trigger dispatch on its
-- table before accessing that table's NEW-row fields.
--
-- Migration 044 attached one polymorphic trigger function to three child
-- tables. Its boolean-AND dispatch still lets PL/pgSQL plan expressions that
-- reference fields absent from the current trigger row type (for example,
-- NEW.board_id while inserting connection_group_members). Keep the existing
-- NULL-safe release equality and rejection rules, but isolate each row shape
-- behind an outer table branch.
--
-- ADDITIVE FORWARD REPAIR ONLY. This replaces a function definition; it does
-- not rewrite artifact rows, disable triggers, or mutate public data.
--
-- READ-ONLY PREFLIGHT (run on the intended isolated branch before apply):
--
--   select current_setting('neon.branch_id', true) as branch_id,
--          current_setting('server_version') as server_version;
--   select pg_get_functiondef(
--     'public.enforce_release_scoped_authoring()'::regprocedure
--   ) as deployed_definition;
--   select c.relname as table_name, t.tgname as trigger_name,
--          pg_get_triggerdef(t.oid) as trigger_definition
--   from pg_trigger t
--   join pg_class c on c.oid = t.tgrelid
--   where t.tgfoid =
--     'public.enforce_release_scoped_authoring()'::regprocedure
--     and not t.tgisinternal
--   order by c.relname;
--
-- Stop unless the target is the authorized isolated verification branch and
-- the function is bound to exactly connection_group_members,
-- connection_board_groups, and crossword_entries.

create or replace function enforce_release_scoped_authoring()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'connection_group_members' then
    if not exists (
      select 1
      from connection_groups cg
      join content_items ci on ci.id = new.content_item_id
      where cg.id = new.group_id
        and cg.content_release_id is not distinct from ci.content_release_id
    ) then
      raise exception 'connection group member must come from the group content release';
    end if;
  elsif tg_table_name = 'connection_board_groups' then
    if not exists (
      select 1
      from connection_boards cb
      join connection_groups cg on cg.id = new.group_id
      where cb.id = new.board_id
        and cb.content_release_id is not distinct from cg.content_release_id
    ) then
      raise exception 'connection board group must come from the board content release';
    end if;
  elsif tg_table_name = 'crossword_entries' then
    if not exists (
      select 1
      from crossword_boards cb
      join content_items ci on ci.id = new.content_item_id
      where cb.id = new.board_id
        and cb.content_release_id is not distinct from ci.content_release_id
    ) then
      raise exception 'crossword entry must come from the board content release';
    end if;
  end if;
  return new;
end;
$$;

-- READ-ONLY POST-APPLY VERIFICATION:
--
--   select pg_get_functiondef(
--     'public.enforce_release_scoped_authoring()'::regprocedure
--   ) as deployed_definition;
--
-- Then run the actual-function synthetic trigger probe:
--
--   node --env-file=.env.two-arm-verify \
--     scripts/verify-release-authoring-trigger.mjs
