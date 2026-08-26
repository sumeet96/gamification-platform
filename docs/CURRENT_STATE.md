# Current state — 25 August 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## READ FIRST

**1. The design of record is `docs/architecture/answer-scoring-anchor-design.md` (Rev 3) and `docs/architecture/vault-ingestion-design.md` (Rev 3).** Both are fully verified and implemented in code.

**2. Test Suite & TypeScript Verification:**
- `npm test` runs all **719 tests** passing cleanly in ~3.5s (0 failed, 0 skipped).
- `npx tsc --noEmit` exits with **0 diagnostic errors**.

**3. State of Migrations:**
- Migrations `db/001` through `db/036b` applied and verified against live Neon.
- Migration `db/037_drop_events_answer_commit_v2_uidx.sql` is authored and tested, using `DROP INDEX CONCURRENTLY IF EXISTS` to safely retire the legacy `v2` index without table locks.
- Migrations `db/038_add_sources_kind.sql` (`sources.kind = 'vault_snapshot'`) and `db/039_add_content_items_locator.sql` (`content_items.locator` with backfill) are authored and verified additively for the dual-provenance vault ingestion pipeline.

---

## Where We Are

All core packages, security hardening, dual-provenance ingestion gates, and adaptive research telemetry are complete and verified across the codebase.

### 1. Quiz Token Anchor Hardening (Sec-Pkg 2 & 3) — COMPLETE
- **Server-Authoritative Anchor Resolution:** `lib/games/quiz-token-anchor.ts` implements `resolveQuizTokenAnchor`, resolving the oldest unredeemed `board_token_issued` marker for the student and item within the 5-minute TTL (`ITEM_TOKEN_TTL_SECONDS`).
- **Supply-Side Concurrency Collapse:** `insertQuizServeMarker` enforces `events_serve_bucket_uidx` on `(student_id, content_item_id, game_type, serve_bucket)`. Concurrent requests within a 5-minute epoch bucket collapse to a single database marker.
- **Per-Question Fetch Loop:** `app/api/questions/route.ts` serves questions dynamically (`session_id=...&round=...`), batch-preflights active markers, skips near-dead TTL items (<60s), and mints HMAC-SHA256 single-use tokens.
- **Atomic Write-Side Rekeying:** `app/api/answer/route.ts` re-resolves the anchor from the database and writes `events.answer_nonce = anchor.nonce`, anchoring uniqueness to `events_answer_nonce_uidx`. Replaying or rotating client session IDs cannot bypass deduplication or double-score.
- **Client 3-Way 409 State Machine:** `app/quiz/page.tsx` gracefully distinguishes:
  1. `retry: 'refetch'` $\to$ automatically re-fetches a fresh question without penalty or score skew.
  2. `duplicate: true` $\to$ reconciles score to `recorded.netAfter` and displays duplicate notice.
  3. `trigger: 'timeout'` $\to$ renders dedicated recovery screen with retry submit.
- **Race Protection:** `serveSeqRef` monotonically increments on every fetch; `appliedItemIdsRef` prevents duplicate local scoring applications.

### 2. Dual-Provenance Vault Ingestion Pipeline (V1) — COMPLETE
- **Dual-Provenance Schema:**
  - `sources.kind` (`'pdf_upload'` vs `'vault_snapshot'`) with check constraint in `db/038`.
  - `content_items.locator` (e.g. `'src_123 p.4'` vs `'src_vault ch1/intro.md#core-loops'`) with backfill in `db/039`.
- **Markdown Chunker & Dual Locator Loader:** `lib/vault-loader.ts` implements heading-based note chunking, wikilink extraction (`[[Note#Heading|Alias]]`), and dual locator formatting (`formatPdfLocator`, `formatVaultLocator`, `parseLocator`).
- **10 Provenance Gates Enforced:** Verified across `questions-validate.mjs`, `terms-validate.mjs`, `crossword-author.mjs`, `neon-functions/content-processor.ts`, and `app/instructor/courses/[id]/actions.ts`.
- **Negative Capability Controls:** 15 unit tests in `tests/vault-ingestion.test.ts` prove 100% rejection for items lacking both page and locator, and guarantee zero LLM calls are made for unanchored rows.

### 3. Connections Draft Groups & Board Assembly (V4) — COMPLETE
- **Draft Group Proposals:** Automated clustering from `content_items` based on term definitions and shared topics.
- **Instructor Curation UI:** `app/instructor/courses/[id]/connections` provides draft group inspection, collision-safe board assembly, and approval workflow.
- **Zero-Knowledge Gameplay:** `app/api/connections/board` serves 16 shuffled tiles without group labels or answers.
- **Server-Side Scoring:** `app/api/connections/submit` reconstructs groups and evaluates membership strictly off historical database state and `events_board_nonce_uidx`.

### 4. Adaptive Levers & Research Telemetry (A1–A5) — COMPLETE
- **Single-Lever Invariant:** Centralized in `lib/game/engine.ts` via `resolveLever(config, streak)`.
- **Between-Arm Time Dilation:** `lib/game/experimental-arm.ts` assigns `time-tight` (1×) vs `time-generous` (2× dilation) server-side at signup via `crypto.randomInt`.
- **Server-Authoritative Streak Replay:** `lib/game/round-lever.ts` replays streak and elapsed time from historical `events`, discarding any client-supplied claims.
- **Persistence Loop Telemetry:** Telemetry events (`round_offer`, `round_continue`, `round_stop`, `abandonRound`) logged server-side via `lib/log/logEvent.ts`.

---

## File Ownership & Authoring Inventory

| Component | Key Files | Status |
|---|---|---|
| **Quiz Token Anchor** | `lib/games/quiz-token-anchor.ts`, `app/api/questions/route.ts`, `app/api/answer/route.ts`, `app/quiz/page.tsx`, `tests/quiz-token-anchor.test.ts` | **COMPLETE** |
| **Choose-Word Anchor** | `lib/games/word-token-anchor.ts`, `app/api/word/question/route.ts`, `app/api/word/answer/route.ts`, `tests/word-token-anchor.test.ts` | **COMPLETE** |
| **Index Cleanup** | `db/037_drop_events_answer_commit_v2_uidx.sql` | **COMPLETE** |
| **Vault Ingestion Schema** | `db/038_add_sources_kind.sql`, `db/039_add_content_items_locator.sql`, `lib/vault-loader.ts`, `tests/vault-ingestion.test.ts` | **COMPLETE** |
| **10 Provenance Gates** | `scripts/lib/questions-validate.mjs`, `scripts/lib/terms-validate.mjs`, `scripts/lib/crossword-author.mjs`, `neon-functions/content-processor.ts`, `app/instructor/courses/[id]/actions.ts` | **COMPLETE** |
| **Connections V4** | `app/instructor/courses/[id]/connections`, `app/games/connections/`, `app/api/connections/` | **COMPLETE** |
| **Adaptive Levers A1–A5** | `lib/game/engine.ts`, `lib/game/experimental-arm.ts`, `lib/game/round-lever.ts`, `lib/log/logEvent.ts` | **COMPLETE** |

---

## Deployment & Migration Sequencing

To prevent PostgreSQL `42P10` errors and ensure zero-downtime transition:

1. **Deploy App Code to Vercel:** Deploy updated Next.js build (`app/quiz`, `app/api/questions`, `app/api/answer`, `lib/games/quiz-token-anchor.ts`).
2. **Verify Gameplay via Walkthrough:** Run browser verification walkthroughs to confirm live gameplay.
3. **Verify Zero Legacy Traffic:** Confirm no queries hit `events_answer_commit_v2_uidx`.
4. **Apply Migration db/037:** Execute `DROP INDEX CONCURRENTLY IF EXISTS events_answer_commit_v2_uidx;` on live Neon.
5. **Apply Vault Migrations db/038 & db/039:** Apply schema migrations on the `vault-dev` Neon branch after `scripts/check-isolation.mjs` check.
6. **Deploy Neon Compute Function:** Deploy `neon-functions/content-processor.ts` pinned to `vault-dev`.

---

## Open Pilot Preparation Items

1. **Instructor Content Approval:** 11 pending `mcq` items in course 8 await instructor review to reach a full 25-item pool for 20-question quiz rounds.
2. **Supervisor Briefing:** Final confirmation of between-arm contrast brief (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`) with Prof. Singh prior to student cohort registration.

---

## Do Not Redo

- **Do not key deduplication on client-supplied identifiers** (`session_id`, `round`, token presence). Always resolve anchors server-side from `student_id` and DB markers.
- **Do not put dedupe exclusions on commit paths.** Put exclusions on serve paths, where over-strictness simply selects an alternative item.
- **Do not bypass single-statement atomic CTEs** during retire-and-replace (`app/instructor/courses/[id]/actions.ts`).
- **Do not compute `serve_bucket` in SQL.** Always compute epoch buckets in application code using `computeServeBucket()`.
- **Do not run `neon deploy` without isolation preflight** (`scripts/check-isolation.mjs`).
