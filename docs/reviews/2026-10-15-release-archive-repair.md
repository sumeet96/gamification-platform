# Release archive/restore repair — 15 October 2026

## Scope and decision

The instructor release list now uses one reversible cleanup action: **Archive**.
Archiving removes a terminal inactive release from the main list while retaining
its release row, generated artifacts, student-serving history, events and board
attempts. **Restore** returns it to the main list. Previously published releases
may still be reactivated through the existing owner-checked action.

The proposed **Purge Draft** path was removed from the application and from the
new migration/canonical schema source. It conflicted with the existing
`content_releases_no_delete` retention trigger and with the settled rule that
content and research history are retained.

## Repairs

- `soft_delete_content_release` locks the course row and then the target release,
  matching the reactivation lock order. The active-pointer check remains valid
  until commit, so reactivation and archive cannot race into an active archived
  release.
- Archive accepts only inactive terminal states: `review`, `ready`, `failed` or
  `retired`.
- Archive rejects `queued`/`running` generation runs and active, unexpired
  generation leases. Candidate/generating work therefore remains visible.
- The overview query exposes the same run/lease state for explanatory UI, while
  the database function remains authoritative at mutation time.
- UI terminology is consistently `Archive`, `Archived releases`, `Archived on`
  and `Restore`. It explains that archived releases leave the main list while
  content and history remain retained.
- `db/schema.sql` now contains the accepted report table, archive marker,
  reactivation function and final archive function. It defines no purge function.

## Migration status and read-only preflight

`node --env-file=.env.local scripts/verify-release-archive-preflight.mjs` ran in a
read-only transaction against the configured Neon database. It found:

- `content_releases.deleted_at`: present
- `instructor_diagnostic_reports`: present
- reactivation and archive functions: present
- legacy purge function: present
- enabled `content_releases_no_delete` trigger: present
- installed archive course lock: absent
- installed archive pending-generation guard: absent

This establishes that migration 059 was already installed and a forward repair
is required. `db/060_release_archive_safety.sql` replaces only the archive
function. It does not drop or delete anything. The installed legacy purge
function can remain because the application no longer calls it and the enabled
retention trigger prevents it from deleting the release row.

Migration 060 was **not applied** in this task. No database rows or schema objects
were changed.

## Verification

- `node --test tests/release-lifecycle.test.ts tests/release-archive-policy.test.ts`
  — 12/12 passed.
- The tests execute the production archive-eligibility helper and verify active,
  archived, non-terminal, pending-run and active-lease rejection cases.
- Source-contract tests verify course-then-release lock ordering, terminal-state
  and worker-state guards, no purge entry point, professor-facing language, the
  retained no-delete trigger, and semantic alignment among migration 059,
  migration 060 and canonical schema.
- The read-only catalog harness executed successfully and returned only schema
  capability booleans plus the database name; it read no student rows.

## Remaining release gates

- Apply migration 060 only after the normal branch-isolation check and database
  preflight for the intended environment.
- Run rollback-only multi-connection evidence for archive versus reactivation,
  and archive versus generation acquisition, before production deployment.
- Exercise Archive and Restore in a browser against an isolated course after the
  migration is applied.
