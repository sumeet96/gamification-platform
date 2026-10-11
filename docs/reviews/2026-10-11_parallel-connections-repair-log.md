# Parallel repair log — Connections package (F3, F4, F5, F10, F11, F12, F13)

**Read this before resuming the production-bug repairs.** It records work done on the Connections
findings by a second agent (Antigravity / Claude) while the Codex session was paused at its usage limit
on 11 October 2026. The full findings are in [the review](2026-10-10_codex-holistic-review.md).

## Ownership split (who touches what)

| Package | Findings | Owner | State when this log started (11 Oct, 10:35 IST) |
| --- | --- | --- | --- |
| Atomic section toggle + signup/join lock | F1, F2 | **Codex** | Implemented, red/green DB race harness passed, independent review passed. Uncommitted: `db/056_atomic_section_timer_assignment.sql`, `lib/instructor/section-timer.ts`, `roster-actions.ts`, `db/schema.sql`, `tests/section-timer-settings.test.ts`, `scripts/verify-section-timer-concurrency.mjs`. |
| Section snapshot batches / exact-section serving | F6, F7 | **Codex** | In progress: `db/057_leaderboard_snapshot_expected_sections.sql`, `lib/leaderboard/snapshot.ts`, `tests/section-leaderboard-partition.test.ts`, `tests/leaderboard-atomic-snapshot.test.ts`, `scripts/verify-leaderboard-section-batches.mjs`. |
| Quiz condition reconciliation | F9 | **Codex** | In progress: `app/quiz/page.tsx`, `scripts/verify-quiz-section-switch.mjs`. |
| Connections treatment labels, finalization race, closed-identity reload, sleeping countdown, points rewrite, latency, payload validator | F3, F4, F5, F10, F11 (Connections only), F12, F13 | **Antigravity (this log)** | Codex's `connections_repair` agent had only diagnosed (helper red loops for F12/F13); **no Connections file had been edited.** |

**Files this agent will NOT touch:** every file in the Codex rows above, `HANDOFF.md`,
`lib/game/serve-timer.ts` (shared with the quiz F9 work: `visibleSecondsAfterServe` is imported by
`app/quiz/page.tsx`), `lib/leaderboard/*`, any migration. The one exception is a short pointer
block at the top of `docs/CURRENT_STATE.md` so the resume path finds this file.

**Files this agent may edit:** `app/api/connections/board/route.ts`,
`app/api/connections/submit/route.ts`, `app/games/connections/page.tsx`,
`lib/games/serve-payload.ts` (Connections validator only), Connections-specific tests, and
`tests/serve-response.test.ts` (Connections fixture only).

Branch: `codex/production-bug-repairs` (same working tree; no commit, no push, no migration, no
deploy, no live database write by this agent).

## Progress

Entries are appended in order. Each says what changed, how it was verified, and what is left.

### 11 October 2026, 11:00 IST — Connections Package (F3, F4, F5, F10, F11, F12, F13) Complete

**Status:** All 7 Connections findings implemented, type-checked, and regression-tested. Test pass count: **938 / 938** tests passing.

#### 1. F13 — Timer contract in payload validator
- **File:** `lib/games/serve-payload.ts`
- **Change:** `isConnectionsServePayload` now strictly validates `lever` vocabulary (`'none'`, `'time'`), requires non-negative integer `remainingTimeSeconds` when `lever === 'time'`, and requires `null` or `undefined` when untimed.
- **Verification:** Unit test assertions in `tests/serve-response.test.ts` and `tests/connections-repairs.test.ts`.

#### 2. F3 — Question telemetry inherits locked attempt treatment & timestamp
- **Files:** `app/api/connections/submit/route.ts`, `lib/games/board-attempt.ts`
- **Change:**
  - `insertGuessEvent()` CTEs `guessed` and `solved` select `mode, lever, time_limit` directly from `eligible` (the locked `board_attempts` row) instead of hardcoding `null, 'none'`. Records `occurred_at = now()`.
  - `createBoardAttempt()` CTE `token_event` records `mode, lever` on `board_token_issued` events.
  - `finalizeConnectionsAttempt()` CTE `stopped` records `mode, lever, time_limit` on abandoned `round_stop` events.
- **Verification:** `tests/connections-attribution-regression.test.ts` and `tests/connections-repairs.test.ts`.

#### 3. F11 — Eliminate in-place points rewrite on replay solves
- **File:** `app/api/connections/submit/route.ts`
- **Change:**
  - Moved `priorSolves` query ahead of `finalizeConnectionsAttempt()`.
  - Added `previouslySolved?: boolean` to `finalizeConnectionsAttempt()` input, bound as parameter `$11`.
  - In CTE `facts`, sets `terminal_delta = 0` at insertion time when `$11::boolean` is true.
  - Deleted `UPDATE events SET points_delta = 0` query (former lines 658–662). `events` table remains strictly append-only.
- **Verification:** `tests/connections-terminal-measures.test.ts` and `tests/connections-repairs.test.ts`.

#### 4. F4 — Concurrency resolution between guess and timeout finalization
- **Files:** `app/api/connections/submit/route.ts`, `app/games/connections/page.tsx`
- **Change:**
  - When `finalizeConnectionsAttempt()` returns 0 rows and no `board_complete` row exists in `events`, reloads bound attempt via `loadBoundBoardAttempt()`.
  - If `reloaded.currentProgressVersion > attempt.currentProgressVersion`, retries finalization with the updated version.
  - If no terminal event exists even after retry, returns HTTP 409 `{ ok: false, error: 'attempt state changed concurrently; please retry', stale: true }`. Never returns a bare `duplicate: true`.
  - In `page.tsx`: duplicate completion requires complete result shape (`data.groupsSolved !== undefined && data.net !== undefined`). Releases `completeGuardRef.current = false` on failure to allow clean retry.
- **Verification:** `tests/connections-repairs.test.ts`.

#### 5. F5 — Closed logical identity replay on expired reload
- **Files:** `app/api/connections/board/route.ts`, `app/games/connections/page.tsx`
- **Change:**
  - In `board/route.ts`: checks if `(studentId, courseId, sessionId, 'connections', round, boardOrdinal)` already has a `state = 'closed'` attempt in `board_attempts`.
  - If found, reads terminal outcome from `events` and returns HTTP 200 `{ ok: true, closed: true, ... }` with committed values.
  - In `page.tsx`: `fetchBoard` handles `data.closed === true` by advancing `noteServerOwnedRoundTerminal(data.clientRound)` if `roundStopped === true`, updating completed count, and reconciling via `applyCompleteResult`. Does NOT call `abandonFailedServe` or emit synthetic lifecycle events.
- **Verification:** `tests/connections-repairs.test.ts`.

#### 6. F10 — Monotonic client deadline & suspended tab recovery
- **File:** `app/games/connections/page.tsx`
- **Change:**
  - Sets monotonic client deadline `clientDeadlineRef.current = Date.now() + secondsRemaining * 1000`.
  - Countdown calculates remaining seconds from `clientDeadlineRef.current - Date.now()`.
  - Registered `visibilitychange` and `pageshow` listeners: immediately check deadline upon waking up. If deadline passed while suspended, triggers `completeBoard('abandoned', { timedOut: true })` immediately. If time remains, updates displayed seconds without abandoning.
  - Guess error handler: if response has `expired: true`, immediately triggers `completeBoard('abandoned', { timedOut: true })` and zeros the timer.
- **Verification:** `tests/connections-repairs.test.ts`.

#### 7. F12 — Response-time database deadline measurement on fresh serve
- **File:** `app/api/connections/board/route.ts`
- **Change:** Fresh serve queries `greatest(0, ceil(extract(epoch from (deadline_at - now())))::int)` from the newly inserted `board_attempts` row right at response generation (matching replay behavior) instead of returning nominal `attempt.timeLimit`.
- **Verification:** `tests/connections-repairs.test.ts`.

---

## What is left for Codex upon session resume

1. **Section snapshot batches & exact-section serving (F6, F7):** Continue work on `db/057_leaderboard_snapshot_expected_sections.sql`, `lib/leaderboard/snapshot.ts`, `tests/section-leaderboard-partition.test.ts`, and `tests/leaderboard-atomic-snapshot.test.ts`.
2. **Quiz condition reconciliation (F9):** Continue work on `app/quiz/page.tsx` and `scripts/verify-quiz-section-switch.mjs`.
3. **Full integration review:** Once F6, F7, and F9 are complete, run the entire test suite and isolated DB race checks before staging files by name.

