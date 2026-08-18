-- Migration 029: crossword_boards.scope -- lets a board be pooled across every
-- deck in a subject instead of being bound to exactly one source PDF.
--
-- WHY
--
-- db/013 scoped a crossword board to one source, on a density spike measuring
-- 9-33 usable terms per deck. The live corpus (18 Aug 2026) runs 7-17 per deck
-- -- BigData 17, Blockchain 14, Cloud 8, case 7, Thoughtworks 0 -- against a
-- 6-entry floor, so the thin decks yield 6-7 word crosswords and a ~20-session
-- course would produce ~20 anaemic boards. Pooling draws one board from the
-- whole subject's approved terms instead.
--
-- Full plan and the user's constants (20 terms/board, <=30% from one deck,
-- <=20% repeated across boards, pooled REPLACES per-source):
-- docs/architecture/pooled-crossword-boards.md. Superseding ruling, including
-- why the interleaving justification was dropped in favour of density and
-- spacing: DECISIONS.md, "Crossword boards are pooled across decks".
--
-- WHAT scope MEANS
--
--   'source'   -- legacy per-deck board. source_id is NOT NULL and names the
--                 deck it was built from. Every pre-existing row is this, via
--                 the DEFAULT below, so nothing needs backfilling.
--   'subject'  -- pooled board spanning the subject. source_id IS NULL,
--                 because there is no single deck to point at. Inventing a
--                 "representative" source_id here would be a lie the schema
--                 then enforces, which is why source_id becomes nullable
--                 rather than staying not-null with an arbitrary winner.
--
-- THE ONE NON-ADDITIVE STEP, STATED PLAINLY
--
-- Project rule is additive-only migrations. Dropping NOT NULL from source_id
-- is the single exception in this file. It is a LOOSENING: it rewrites no
-- rows, destroys no data, invalidates no existing row, and is reversible by
-- re-adding the constraint once no scope='subject' rows exist. It is included
-- because the alternative -- a nullable duplicate column shadowing source_id
-- -- leaves two columns that can disagree about the same fact.
--
-- The paired CHECK below is what stops that loosening becoming a hole: it
-- makes "source scoped" and "has a source_id" the same statement, so a pooled
-- board can never silently acquire a source, and a per-deck board can never
-- lose one.
--
-- NOT IN THIS FILE
--
-- Retiring the existing per-source boards. Pooled boards replace them, but
-- that is a data change, gated on a pooled board actually existing first, and
-- it uses the retirement columns this table already has. A migration that
-- retired boards before their replacement existed would dark the crossword
-- entirely -- which is exactly the failure this whole package is fixing.

alter table crossword_boards
  alter column source_id drop not null;

alter table crossword_boards
  add column if not exists scope text not null default 'source';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_scope_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_scope_check
      check (scope in ('source', 'subject'));
  end if;

  -- scope and source_id must agree. Written as an equality of two booleans so
  -- both directions are covered by one constraint: a 'source' board without a
  -- source_id, and a 'subject' board that has one, are both rejected.
  if not exists (
    select 1 from pg_constraint
    where conname = 'crossword_boards_scope_source_pairing_check'
      and conrelid = 'crossword_boards'::regclass
  ) then
    alter table crossword_boards
      add constraint crossword_boards_scope_source_pairing_check
      check ((scope = 'source') = (source_id is not null));
  end if;
end $$;

-- Pooled boards are looked up by (subject, scope); the existing per-source
-- access path is unaffected.
create index if not exists crossword_boards_subject_scope_idx
  on crossword_boards (subject, scope);
