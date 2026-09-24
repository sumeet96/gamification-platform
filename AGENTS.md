# AGENTS.md — Gamified Adaptive Learning Platform

Instructions for any AI coding agent working in this repository. Tool-agnostic: Claude Code reads
it via `CLAUDE.md`, Codex and others read this file directly.

**Keep this file short** — it loads into context on every session. Detail lives in the documents
named below and is read on demand; do not inline it, and do not turn these pointers into `@imports`,
which would load everything at launch and defeat the point.

## What we're building

A gamified adaptive-learning dashboard for a Design Science Research artifact. The dashboard is the
spine; the quiz is one tile in it. `app/dashboard/page.tsx` renders a tile per ENABLED entry in
`GAME_REGISTRY` (`lib/games/registry.ts`), the single source of truth for what games exist and how
each scores — `enabled` is the display gate, and the two unbuilt entries (`fill-blanks`, `wordle`)
stay in the registry but no longer render (1 Sep 2026). Six tiles show. The in-progress selected-deck
release flow registers uploaded PDF decks in a course library, then generates candidate content from
an immutable chosen-source manifest. **Student serving requires the active published release and
reviewed content**; board routes exclude boards with unapproved tiles. Crossword boards pool terms
from the selected decks within one release (`db/044`); historical subject-pooled boards remain for
replay. A "keep going → next round" loop drives
persistence. **Per-question event logging is the research dataset** — the deliverable, not a
byproduct. **All six tiles open, score and submit as a student** — rendering verified 6 Sep
(`HANDOFF.md` §50), scoring and submission 6–7 Sep (§51), abandoned boards §52–53. Crossword
submission is the one path still unexercised. Pre-pilot database inventory: §47.

Pilot: **an elective on Business Gamification**. Prof. Singh supervises, ~110 students, from
mid-Sept 2026. Content comes from **two source kinds combined** — Prof. Singh's own PDF decks, and
the user's Obsidian vault built from *Business Gamification for Dummies* (the book itself cannot be
uploaded). **No knowledge-repository ingestion path exists yet** — everything today assumes one
uploaded PDF per source. PDF stays as the fallback: a vault can always be compiled to PDF. The
subject changed on 20 Aug 2026 (`HANDOFF.md` §39); the old DT-2026 corpus still exists and works.
Budget is ~400–450 hours over six months and near-zero cash. Resist scope creep.

Stack: Next.js 16 / React 19 / Tailwind v4, Neon serverless Postgres, Vercel Hobby. Auth is real
email+password; the whole app is gated deny-by-default in `proxy.ts`, and `events.student_id` comes
from the session cookie, never the request body. Sessions are **stateless signed cookies with no
server-side store, so there is no revocation** — deleting a user does not log them out; the 24h TTL is
the only bound. **Student identity is a roll number claimed from `course_roster`** (`db/025`): signup
claims it in the same statement that creates the student and the enrollment, so the plus-addressing
hole is closed — a second account on the same roll is refused. See `HANDOFF.md` §30.

## Read before significant work

- `docs/CURRENT_STATE.md` — **start here.** Where things stand, what was interrupted, what not to
  redo. Written by `/checkpoint`, read by `/resume`.
- `DECISIONS.md` — settled rulings and why. Read before changing architecture; do not reverse an
  entry without adding a superseding one.
- `docs/PROJECT_MAP.md` — decomposition, work packages, and what is decided vs assumed. §2 is the
  status ledger; §2.7 ("assumed but never confirmed") is the dangerous category.
- `HANDOFF.md` — chronological history, §1–§47 and growing. The record of what happened and when.
  Newest section last; `grep -nE "^## [0-9]+." HANDOFF.md` lists them all.

Topic detail, read when the work touches it: generation and validator methodology in
`docs/architecture/generator-spec.md`; game selection and content findings in
`docs/architecture/games-and-content-findings.md`; difficulty calibration in
`docs/experiments/2026-08-02_term-item-calibration.md`; **vault / knowledge-repository ingestion in
`docs/architecture/vault-ingestion-design.md` (a build spec, nothing built — read it before touching
`content_items.page` or any generator)**; local models and ingestion in
`docs/architecture/local-models-and-ingestion.md`; the data layer in
`docs/architecture/data-layer.md`.

If documentation and implementation disagree, **the implementation is the source of truth** — and
say so rather than silently following one.

## The open research question

**The pilot design is now two timer arms, reported after the 22 September 2026 supervisor
discussion. The user reports documented supervisor approval and owns student exposure.** Draw `time-tight` (timer on) or
`time-off` (timer off) per student enrollment, balanced within roster section and fixed for the term.
Both arms use the same leaderboard rules, and each student sees only their own arm. Preserve legacy
`comparison_arm` data for historical analysis; new enrollments do not draw it. The design decision
and exposure gate are in `DECISIONS.md` and
`docs/experiments/2026-09-23_timer-leaderboard-protocol.md`. At ~55 per arm, removing the comparison
factor does not improve the documented minimum detectable effect.

**`time-off` is not `none`.** It is the drawn control condition. `EXPERIMENTAL_ARMS` includes legacy
values accepted by the database; `LIVE_EXPERIMENTAL_ARMS` is the two-way draw. Keep both meanings.

**Section is never the treatment.** There are two sections of ~55. Assigning a condition to a section
is a two-cluster design with zero degrees of freedom — not estimable, not merely underpowered.
Randomise per student, balanced within section, keep section in the model.

**The current Digital Transformation content and dummy roster are the pilot build environment.**
The real course material and roster are planned for 5 October 2026. The user reports documented
approval and owns the exposure process. The 16 Aug contrast brief and 10 Aug draft are superseded.

**The point of no return is the first real student signup, not the course start** — assignment is
one-shot per enrollment and re-randomising after collection destroys the contrast.

Connections ships `lever: 'none'` and produces no timer-treatment contrast by itself. Only fully
solved boards contribute Connections points to standings. Crossword's time bonus is arm-confounded
and excluded from leaderboard ranking. Standings use server-scored points across published releases.

Do not soften this entry. Live status — what is wired, what the database holds, whether any real
student exists: `docs/CURRENT_STATE.md`, `docs/PROJECT_MAP.md` §4, `HANDOFF.md` §46 and §47.

## Rules that bind

Breaking one of these costs money, corrupts research data, or forces a rewrite.

- **Never stage with a broad `git add`.** Course-material PDFs sit in the working tree; a 9.8 MB
  deck was committed by accident on 1 Aug and had to be amended out. Stage files by name.
- **Student-derived data never goes to Chinese-hosted endpoints.** Non-student calls (question
  drafts from course material) may use cheap open-model providers.
- **Never key anything on `sources.subject`.** It is the join code run through
  `replace(/[^a-zA-Z0-9_-]/g,'')`, so `"DT 2026"` and `"DT2026"` collapse to one string. `db/027`
  rejected it as a course key and a 20 Aug fix that used it anyway was caught by two reviews. Content
  serving scopes on `course_id`, resolved server-side from `course_enrollments` (`HANDOFF.md` §40).
- **Deploy the Neon function BEFORE the app, never after.** `npx neonctl deploy` then the app. The
  reverse leaves the old function composing boards the new serving filter cannot see, while the
  instructor sees `gamesStatus = 'ready'` — silent on both sides. **The pilot Vercel project IS
  git-connected (verified 31 Aug 2026), so `git push origin main` DEPLOYS PRODUCTION.** Nothing
  enforces the ordering any more: if a change touches `neon-functions/`, run `neonctl deploy` before
  you push. `docs/architecture/vault-branch-isolation.md` claimed the pilot was not git-connected and
  was wrong; it is corrected in place.
- **Two lines, one project (24 Aug 2026).** `main` is the protected pilot line; vault work lives on
  `feat/vault-ingestion` in a SEPARATE WORKTREE (`../Gamification-vault`, its own `.env.local`,
  `.vercel/`, `node_modules/`) against Neon branch `vault-dev`. A git branch isolates code, NOT the
  database, compute function, bucket or production URL -- and neither would a separate repo. Neon
  Functions and buckets branch with the project: `.neon` (gitignored) pins the branch `neon deploy`
  targets, so the pilot's must keep saying `"branch": "main"`, and the vault line never passes
  `--prod` to Vercel. Run `node --env-file=.env.local scripts/check-isolation.mjs` before any
  migration, generation run, `neon deploy` or `vercel --prod`. Exact commands and the pin/dry-run
  sequence: `docs/architecture/vault-branch-isolation.md`.
- **Ask before adding dependencies or paid services.**
- **Scoring is server-side, off the DB, always.** Never trust a client-supplied score, mistake
  count, membership, or terminal state. The client bundle must never contain an answer key.
- **Anything touching scoring or auth gets an adversarial review pass before commit.** A builder's
  "done" is not sufficient evidence on this class of change — the first attempt at quiz hardening
  reported success while the answer key still shipped in the client bundle.
- **Migrations are additive only.** Read-only preflight against live Neon first; content items are
  retired, never deleted, or `events.content_item_id` dangles and the event log is the deliverable.
  **The database does not enforce this** — there is no FK from `events` to `content_items` (verified
  15 Aug 2026), so a delete succeeds silently. `events` does have FKs to `students` and (since
  `db/031`) `courses`, so `23503` is no longer unambiguously a `student_id` violation — disambiguate
  on constraint name via `lib/db/fk-violation.ts`.
- **Any claim destined for the paper cites a source in `docs/literature/` or is marked unverified.**
- **Read the transcript, not the summary.** Anything stated as a supervisor decision cites a file in
  `docs/meeting/`. Five drifts were found on 30 Jul by re-reading one.
- **When a design decision changes, delete the machinery it obsoleted** — except where `DECISIONS.md`
  says otherwise (the adaptive lever is parked deliberately, not dead).
- **Exercise the artifact against real data before believing a package is done.** Static review and
  unit tests are necessary and not sufficient. **Seven** packages passed every static check while
  broken — A5 passed eleven live API checks while unplayable, an advisory lock in an unreferenced CTE
  was pruned dead by Postgres while 608 tests passed over it, and two round-token builds were clean
  and fully exploitable (all seven: `HANDOFF.md` §43). **API-level verification is structurally blind
  to UI failure — open a browser**; `browser-walkthrough.mjs` (instructor),
  `student-crossword-walkthrough.mjs` and `all-tiles-recon.mjs` (student, all six tiles) drive the
  flows, in `spike-data/` (gitignored, present locally). **A dev 404 is not a defect until `.next`
  is cleared** — a stale Turbopack cache unregistered a route segment on 6 Sep, and `proxy.ts` 401s
  before routing, so an unauthenticated probe cannot tell a missing route from a gated one (§50).
- **An over-rejecting validator is not automatically the safe direction.** A guard that is too
  strict destroys yield as surely as a loose one lets bad data through. Check yield, not just
  precision. Five instances so far — the fifth dropped event rows rather than keeping them
  anonymously.
- **A rejection gate is meaningless until a capability control has passed on the same instrument.**
  Ship a trivially-solvable control alongside any new gate and run it first.

## Conventions

- `npm test` runs `node --test tests/*.test.ts`. **No external test framework** — do not add vitest
  or jest. Current pass count lives in `docs/CURRENT_STATE.md`, not here, so it cannot go stale.
  `npm run build` is NOT a type gate (`ignoreBuildErrors: true`) — run `npx tsc --noEmit`.
- Prefer small, verifiable increments. Match the existing style; do not reformat unrelated files.
- Both adaptivity levers must never be active at once, enforced structurally: games consume
  `resolveLever()` from `lib/game/engine.ts` and never branch on `config.lever` themselves.
- `EventType` is derived from `CLIENT_EMITTABLE_EVENT_TYPES` in `lib/log/logEvent.ts`, not
  maintained beside it — the runtime allowlist and the compile-time type cannot drift.
- Difficulty is empirical, never asserted. Cognitive level is a generation control, not a hardness
  ordering.

## Agent contract

- **ChatGPT/Codex is primary; Astra orchestrates at high/xhigh/max.** Standing approval
  for scoped delegation: read `docs/architecture/agent-orchestration.md` and
  `docs/architecture/agent-handoff-contract.md` fully. They define the approved models,
  ownership, escalation and verbatim handoffs. Gemini reviews use subscription login
  only, never paid API fallback. A rule cannot switch an already-running model.
- **Read the referenced documentation before significant changes.** Do not re-derive facts the repo
  already records, and do not re-run analysis marked settled — `DECISIONS.md` exists to stop that.
- **Preserve existing architecture** unless there is a compelling, stated reason to change it.
- **Keep changes scoped.** Problems found outside the request get listed, not fixed in the same pass.
  On an ambiguous requirement make the routine call and say what you assumed; stop and ask only when
  the readings lead to materially different work.
- **Report outcomes faithfully**, only from evidence you can point to — never a check you did not
  run, never completion that is not verified. When finished, say what changed, why, the risks, and
  what is left.
