# Stale board expiry design

Status: design reviewed 17 September 2026. This replaces the rejected
marker-only sketch. It is a build plan, not evidence that stale expiry is
wired.

## Purpose

An OS kill can end a mobile board without `pagehide` or any request. The
server must eventually close that board without inventing client progress,
duplicating a terminal score, or using the time a worker happened to run as
play time.

`db/042_add_stale_board_expiry.sql` is an applied foundation only. Its empty
`board_attempts` table and nullable event links preserve history, but no
current route uses an attempt as its scoring authority. Do not enable a sweep
against the current runtime.

## Invariants

- A server-minted `board_attempts.id`, bound to the signed token and the
  authenticated student, is the terminal identity. Client session, round and
  board ordinal are telemetry; they do not authorize a terminal transition.
- Each board game has at most one open attempt per authenticated
  `(student_id, course_id, game_type)`. A rotated client session or round must
  not create parallel live boards.
- Interactive progress, explicit abandonment, ordinary submission, and expiry
  serialize through the same attempt. The winner changes it directly from
  `open` to `closed` and writes the terminal event set in the same SQL
  statement. Do not use `state='finalizing'`: a process failure would strand
  an attempt with no recoverable terminal record.
- A terminal abandoned/expired attempt writes exactly one linked
  `board_complete` and exactly one linked `round_stop`. An ordinary submitted
  board does not receive an abandonment `round_stop`.
- Delayed expiry records the fixed attempt deadline in `events.occurred_at`.
  Analysis orders lifecycle rows with `coalesce(occurred_at, created_at)`.
  Worker delay never becomes a measured response time.
- Board scoring uses the board and treatment snapshots effective at serve
  time. Later approval withdrawal, content retirement, enrollment changes, or
  cron time cannot alter the score.

## Required additive migration

Before runtime wiring, add a migration that retains `db/042` and adds:

1. A unique partial index on `(student_id, course_id, game_type)` where
   `state = 'open'`.
2. Versioned acknowledged progress plus the immutable scoring material needed
   to replay a served board. A plain `served_item_ids` array is insufficient:
   Match needs its answer mapping, Connections needs board membership and the
   point schedule, and Crossword needs grid geometry/fragments, point schedule,
   check budget and its served time window.
3. Event links on every new board lifecycle/progress row, while retaining
   nonce fields needed by existing readers during the transition.

The present `(student_id, session_id, game_type, client_round,
board_ordinal)` index remains an idempotent telemetry key only. It cannot be
the security or terminal identity because three components are client supplied.

## Serving and progress

Every board serve first returns an existing open attempt verbatim, or
synchronously expires it if its fixed 30-minute deadline has passed. It then
creates a new attempt and its issue/serve markers atomically. The token carries
the immutable attempt id and persisted nonce; every mutation validates both
against the attempt, student, course, game, board and item snapshot.

Match must acknowledge a validated, monotonic placement snapshot after every
placement/removal. Expiry grades its last acknowledged six placements, writes
the factual pair rows, then writes Match's settled net-zero abandoned score.

Connections already has durable guesses and solved groups, but each guess and
its possible `group_solved` row must share the attempt's serialized SQL
boundary. Expiry derives solved/budget/abandoned from that state and writes the
normal remaining board economics; it retains earned `group_solved` accrual.

Crossword must acknowledge a validated, monotonic grid snapshot. A hard check
updates that grid in the same statement that commits `check_spent`; answer
letters still return only after the commit. `visibilitychange` may flush grid
progress but must never abandon the board. Expiry grades the acknowledged grid
and committed hard-check flags, preserves its served time window, and uses the
deadline for server elapsed time.

For all three games, expiry means last server-acknowledged progress. A local
change killed before its acknowledgement is honestly unavailable to the server.

## Finalization and worker

Use one data-modifying CTE statement per game mutation/finalizer. Its first
referenced CTE conditionally claims the open attempt; all progress reads,
inserts, terminal inserts and closure depend on that CTE. A standalone lock or
an unreferenced advisory-lock CTE is unsafe on the Neon HTTP path.

The private worker is added only after all finalizers pass their controls. It
uses a dedicated `CRON_SECRET` Bearer check, processes bounded expiry-ordered
batches, isolates one failed attempt from later candidates, and remains safe
when a request-time expiry or another worker races it. Vercel's current Hobby
cron limits must be checked in official documentation before choosing the
schedule. A bounded authenticated serve-time sweep closes attempts whose
deadline has already passed even if cron is delayed.

## Client lifecycle

The server finalizer owns terminal abandonment rows. Board pages retain the
fast `pagehide`/unmount submit, but stop independently emitting a second
abandonment `round_stop`; GameContext needs a local already-persisted terminal
path. Clients handle an already-finalized attempt as a terminal result without
retrying or exposing answer material.

## Verification gates

Run a trivially solvable approved board for each game first. Then prove
rotated client identifiers cannot create a second attempt; forged attempt or
token bindings fail; out-of-order progress is rejected; progress/submit/expiry
races leave one terminal record; and a forced finalizer error rolls back and
leaves the attempt retryable.

Browser and live checks cover desktop and phone normal completion, Exit, Back,
refresh, acknowledged background progress followed by simulated tab kill,
expiry/reopen recovery, and next-board continuation. Direct database checks
prove closure, links, one completion/one stop, terminal source/reason,
attribution, score reconstruction and reserved-pupil cleanup.
