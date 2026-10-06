# Proposed timer study protocol — 23 September 2026

Status: implementation draft. The user reports that Prof. Singh's approval is
documented; its reference has not yet been added to this repository. The current
Digital Transformation content and dummy roster are the pilot build environment.
Course content and the real roster are planned for 5 October 2026.

## Assignment and intervention

The unit of assignment is one student enrollment in the pilot course.
After roster claim, the database assigns `time-tight` (timer on) or `time-off` (timer
off), balancing counts within the student's roster section. A tie is drawn at random.
The assignment remains fixed for the term. Both arms use the same six games and the
same leaderboard policy; each sees only classmates in its own timer arm. Historical
`comparison_arm` values are retained for provenance, but new enrollments do not draw
that factor. Audit section counts and assignment balance before the first real signup
and periodically after enrollment.

For quiz items in the timer-on arm, the server assigns a fixed per-item time
window at serve and saves its deadline with the item. The database scores a late
answer as wrong. A client session or round label cannot reset that window; quiz
time limits do not tighten after a correct streak in this study design.
Choose Word uses an analogous saved item deadline. Match uses a saved board
deadline, separate from its 30-minute stale-attempt expiry. Crossword has a
bonus window only in the timer-on arm; timer-off boards have a null window,
hide the clock, and earn no time bonus. Previously issued attempts keep their
saved timing facts.

The leaderboard refreshes every 2 hours on even hours between 08:00 and 22:00 IST (08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, and 22:00 IST), with an overnight quiet period between 22:00 and 08:00 IST (freezing updates between 12:00 midnight and 7:00 AM). The UI indicates the last updated time and next scheduled update ("Next update at <time>"). It displays only the top
five competition ranks (plus ties at fifth), positive cumulative server-scored points,
and roster first names. Scores accumulate across content releases. Crossword's timer
bonus is excluded. Connections contributes only on a fully solved board. Every served
snapshot is immutable. A student acknowledgement records at most one exposure row
per student and snapshot, a binary ever-acknowledged measure rather than a count of
dashboard renders. Approval of the specific
leaderboard exposure must be stored on the course before the endpoint can serve it.
Quiz contributes its first scored event per student and item across both quiz modes;
later replays remain in ordinary game scoring and the event log.
An abandoned Match board contributes −20 leaderboard points, matching a
timed-out board even if some pairs were placed. Its ordinary game score and
pair-level research facts remain as recorded.

## Outcomes and analysis

- Primary persistence analysis: compare engagement/continued use by **original
  assignment**, including students who never open the leaderboard or stop playing.
  Define the observation period and persistence metric before exposure; preserve
  per-question and board-terminal event evidence. Treat snapshot acknowledgement
  as ever acknowledged per boundary, not a visit frequency or proof of visual attention.
- Post-test learning analysis: compare timer arms with baseline score and roster
  section adjustment. Report post-test availability and attrition by assigned arm,
  with sensitivity analysis if missingness differs. Do not use earned leaderboard
  points as a baseline covariate; they occur after assignment and may be an outcome.
- Report leaderboard points descriptively or as a separately specified outcome.
  Keep game score, leaderboard contribution, and research events distinct. Preserve
  historical comparison-arm records when constructing the analysis dataset.
- Roughly 110 students yield about 55 per timer arm. The prior MDE calculation of
  approximately d = 0.53 without baseline adjustment and d = 0.38 at baseline/
  post-test correlation 0.7 is unchanged by removing the comparison factor. These
  are planning estimates, not a promise of detectable effects. See the calculation
  and citations in `docs/literature/2026-08-31_*.md` and `DECISIONS.md`.

## Exposure and release gates

The participant information and consent wording should be checked against the
revised comparison: timer on versus timer off, a first-name and points leaderboard
in both arms, same-arm visibility, refresh schedule, and exposure/event logging.
The user owns the approval and student-exposure process. The real roster must
replace dummy names and sections before use with the class. A selected-deck
walkthrough must verify that each ready game starts in both arms, each blocked
game is disabled in both arms, saved attempts remain recoverable after a release
swap, and arm isolation is preserved. A release may expose a ready subset of the
games under the 7 Oct 2026 superseding decision below.

Selected-deck releases are separate from assignment. Their manifest must list the
exact PDF source IDs; a later release may mix decks uploaded on different dates.
Candidate content remains invisible until reviewed. Partial publication writes a
six-row immutable manifest with each game marked ready or blocked; the two Quiz
modes move together, and at least one timer-sensitive game must be ready. The
active pointer changes atomically on publication; a blocked game has no fresh-start
fallback to retired content. Past releases, events, and already issued attempts
remain available for analysis and completion.

## Partial-game publication (7 Oct 2026)

At the user's direction after the professor raised the Connections readiness
blocker, the implementation no longer requires all six internal game types to be
playable before a release can become active. Connections may be blocked when a
timer-sensitive game is ready. Game availability is identical across the two
timer arms, and Connections remains untimed. The minimum timer-sensitive game is
retained so a release cannot offer only activity that has no timer contrast. The
two-source minimum and existing Crossword source caps remain unchanged. This is a
code decision; migration 054 has not been applied and no production deployment is
claimed here.

## Open measurement detail resolved: Option A (27 Sep 2026)

The pilot Postgres setting `track_commit_timestamp` is locked to off by Neon and cannot be
enabled. Rather than relying on an external cron scheduler or unenforceable commit timestamps,
the study adopts Option A (atomic on-demand capture):
- Snapshots for each 2-hour window on even hours (08:00, 10:00, 12:00, 14:00, 16:00, 18:00, 20:00, and 22:00 IST)
  are generated on-demand at the first student request after the boundary. No new snapshots are captured
  during the overnight quiet period (22:00 to 08:00 IST).
- Standings for BOTH experimental arms (`time-tight` and `time-off`) are materialized in the
  same repeatable-read transaction using one MVCC snapshot for events, roster and exposure gates.
- The snapshot persists both `boundary_at` (the scheduled refresh window) and `captured_at`
  (the database timestamp at the start of the first capture statement, added in `db/051`),
  plus `capture_snapshot` (the MVCC visibility token, added in `db/052`). The timestamp is not
  an event commit timestamp or the later insertion/commit instant.
- Events authored before the boundary (`created_at < boundary_at`) and visible in that snapshot
  enter the snapshot; events authored after the boundary (`created_at >= boundary_at`) are excluded
  and roll over to the subsequent refresh window. Subsequent student requests read the immutable
  saved pair. Both rows must share capture metadata. Partial pairs and historical rows without
  recorded provenance fail closed and remain immutable.

Connections deselect/shuffle/time fields are optional client observations. When an attempt is
re-served, page-local counters restart, so its completion records those fields as NULL rather
than partial board totals. Legacy clients without an explicit complete-coverage signal and
server-expired attempts also record NULL. Treat these as missing observations, never as zero;
retain their authoritative completion, score and terminal-state events in the dataset. This
coverage signal does not make client-reported behavior tamper-proof.
