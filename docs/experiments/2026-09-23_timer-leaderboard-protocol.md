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

The leaderboard refreshes at 09:00, 14:00, and 20:00 IST. It displays only the top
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
walkthrough must show the six playable games and arm isolation.

Selected-deck releases are separate from assignment. Their manifest must list the
exact PDF source IDs; a later release may mix decks uploaded on different dates.
Candidate content is invisible until approved and all six games are playable. The
active pointer changes atomically on publication; past releases, events, and already
issued attempts remain available for analysis and completion.

## Open measurement detail

The pilot Postgres setting `track_commit_timestamp` is off. The current snapshot
implementation filters the server-authored event `created_at` before a refresh boundary
and persists the first materialized result. That prevents later expiry finalizers from
rewriting a saved view, but a transaction begun before a boundary and committed after
it can still enter a snapshot materialized later. Exact commit-time cutoff semantics
need a verified database mechanism before this is called fully implemented.
Quiz submissions now use a server-owned single-use serve anchor. The remaining
snapshot cutoff issue is separate from that completed answer-path fix.
