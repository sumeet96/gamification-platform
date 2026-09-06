# AGENTS.md — Gamified Adaptive Learning Platform

Instructions for any AI coding agent working in this repository. Tool-agnostic: Claude Code reads
it via `CLAUDE.md`, Codex and others read this file directly.

**Keep this file short.** It loads into context on every session. Detail lives in the documents
named below and is read on demand — do not inline it here, and do not convert these pointers into
`@imports`, which would load everything at launch and defeat the point.

## What we're building

A gamified adaptive-learning dashboard for a Design Science Research artifact. The dashboard is the
spine; the quiz is one tile in it. `app/dashboard/page.tsx` renders one tile per entry in
`GAME_REGISTRY` (`lib/games/registry.ts`), the single source of truth for what games exist and how
each scores. Six tiles are enabled and **one upload now builds content for all six** — `POST /boards`
in the Neon compute function is self-triggered after content generation (`HANDOFF.md` §36).
**Serving is gated on approval**: pool routes filter `reviewed_at` per row, board routes exclude a
whole board if any tile is unapproved. **Crossword is live as of 20 Aug 2026 — 3 boards, pooled
across every deck rather than bound to one** (`scope='subject'`, `source_id` null; `db/029`,
`scripts/lib/crossword-pool.mjs`, `docs/architecture/pooled-crossword-boards.md`) — the shape that
lets heterogeneous sources feed one board set. Connections has 3 boards plus 6 auto-proposed **draft
groups** a human must assemble; drafts are `connection_groups` rows unlinked to any board. **Browser-verified 20 Aug 2026** (`HANDOFF.md` §38, screenshots in
`spike-data/shots/`): instructor flow, signup, dashboard and a crossword board play at desktop and
phone viewports. The other five tiles have never been opened as a student and remain API-level
claims. A "keep going → next round" loop drives persistence. **Per-question event logging is the
research dataset** — the deliverable, not a byproduct.

Pilot: **an elective on Business Gamification** (subject changed 20 Aug 2026 — it was Digital
Transformation, and course 8 `DT-2026` plus all its content still exists and still works). Prof.
Singh supervises, ~110 students, from mid-Sept 2026, unchanged. The corpus is what changed, not the
artifact: content comes from **two source kinds combined** — Prof. Singh's own PDF decks, and the
user's Obsidian vault built from *Business Gamification for Dummies* (the book itself cannot be
uploaded). **Vault ingestion works on `feat/vault-ingestion` as of 29 Aug 2026** — zip → wikilink
graph → clustered generation, filtered on a `corpus:` frontmatter field. **The vault is 73% research
papers and only ~7% book, so the corpus filter is load-bearing, not a nicety**, and the book itself is
~15% written. PDF stays as the fallback. See `HANDOFF.md` §39, §46.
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
- `HANDOFF.md` — chronological history, §1–§20. The record of what happened and when.

Topic detail, read when the work touches it: generation and validator methodology in
`docs/architecture/generator-spec.md`; game selection and content findings in
`docs/architecture/games-and-content-findings.md`; difficulty calibration in
`docs/experiments/2026-08-02_term-item-calibration.md`; **vault / knowledge-repository ingestion in
`docs/architecture/vault-ingestion-design.md` (the spec; built on `feat/vault-ingestion`, so read
`docs/CURRENT_STATE.md` for what is actually true)**; local models and ingestion in
`docs/architecture/local-models-and-ingestion.md`; the data layer in
`docs/architecture/data-layer.md`.

If documentation and implementation disagree, **the implementation is the source of truth** — and
say so rather than silently following one.

## The open research question

**A contrast exists in code as of 15 Aug 2026, but the supervisor has not approved it.** Students are
randomised at signup into `time-tight` or `time-generous` on `course_enrollments.experimental_arm`;
generous is a 2× time dilation of tight. Until 15 Aug there was **no assignment at all** — students
picked their own lever per round in client state, and `experimental_arm` was a hardcoded `'none'`
that nothing read. Design and rationale: `DECISIONS.md` § "The experimental contrast".

**The pilot database holds content plus deliberate pre-pilot test data** (measured 21 Aug 2026):
1 instructor, 1 course (id `8`, `DT-2026`), 9 sources, 81 items — and 110 dummy roster rows, **3 dummy
students, all with an arm assigned, and 133 self-test events** (120 attributable to course 8 via
enrollment, 13 with a null `student_id`). None of it is real. **No real student has signed up; the
point of no return has NOT passed.** Do not read the roster or those arms as research data.
`HANDOFF.md` §33.

**Three things still need Prof. Singh**, because they shape what the paper can claim: dose rather
than timer-vs-no-timer, the 2× magnitude, and that crossword's net score is arm-confounded so
primary outcomes must be timer-independent. The brief at
`docs/meeting/2026-08-16_between-arm-contrast-brief.md` is finished and unsent; the 10 Aug draft
beside it is superseded — do not send it.

**The point of no return is the first real student signup, not the course start** — assignment is
one-shot per enrollment and re-randomising after collection destroys the contrast.

Connections ships `lever: 'none'` and produces **no experimental data** — an engagement tile, not a
study arm. Crossword carries the dose but its time bonus is arm-confounded by design.

Do not soften this entry. Full status: `docs/PROJECT_MAP.md` §4, `HANDOFF.md` §27.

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
- **Deploy the Neon function BEFORE the app, never after.** `npx neonctl deploy` then Vercel. The
  reverse leaves the old function composing boards the new serving filter cannot see, while the
  instructor sees `gamesStatus = 'ready'` — silent on both sides. **Pass `--env .env.local`** — a
  deploy without it bakes stale/empty secrets into the function, and on 6 Sep 2026 shipped a dead
  `SWEEP_TOKEN` past 840 green tests. Run `scripts/check-deployed-secrets.mjs` after every deploy.
- **Two lines, one project (24 Aug 2026).** `main` is the protected pilot line. Vault work lives on
  `feat/vault-ingestion` in a SEPARATE WORKTREE (`../Gamification-vault`, its own `.env.local`,
  `.vercel/` and `node_modules/`) against Neon branch `vault-dev`. A git branch isolates code, NOT
  the database, the compute function, the storage bucket or the production URL -- and neither would
  a separate repo. Run `node --env-file=.env.local scripts/check-isolation.mjs` before any migration,
  generation run, `neon deploy` or `vercel --prod`. **Neon Functions and buckets branch with the
  project**: `.neon` (gitignored) pins which branch `neon deploy` targets, so the vault line gets its
  own function and its own `lectures` bucket -- no second named deployment needed. Pin with
  `neon checkout vault-dev --no-env-pull` and dry-run with `neon config plan` BEFORE `neon deploy`.
  The pilot's `.neon` must keep saying `"branch": "main"`. The vault line never passes `--prod` to
  Vercel.
  Runbook: `docs/architecture/vault-branch-isolation.md`.
- **Ask before adding dependencies or paid services.**
- **Scoring is server-side, off the DB, always.** Never trust a client-supplied score, mistake
  count, membership, or terminal state. The client bundle must never contain an answer key.
- **Anything touching scoring or auth gets an adversarial review pass before commit.** A builder's
  "done" is not sufficient evidence on this class of change — the first attempt at quiz hardening
  reported success while the answer key still shipped in the client bundle.
- **Migrations are additive only.** Read-only preflight against live Neon first; content items are
  retired, never deleted, because `events.content_item_id` would otherwise dangle and the event log
  is the deliverable. **This is a convention the database does not enforce** — there is no FK from
  `events` to `content_items` (verified 15 Aug 2026); a delete will succeed silently. `events` has
  an FK to `students`, which is why a student cannot be deleted while their events exist, and since
  `db/031` (applied 21 Aug 2026) a second one to `courses`. `23503` is therefore no longer
  unambiguously a `student_id` violation — disambiguate on constraint name via `lib/db/fk-violation.ts`.
- **Any claim destined for the paper cites a source in `docs/literature/` or is marked unverified.**
- **Read the transcript, not the summary.** Anything stated as a supervisor decision cites a file in
  `docs/meeting/`. Five drifts were found on 30 Jul by re-reading one.
- **When a design decision changes, delete the machinery it obsoleted** — except where `DECISIONS.md`
  says otherwise (the adaptive lever is parked deliberately, not dead).
- **Exercise the artifact against real data before believing a package is done.** Static review and
  unit tests are necessary and not sufficient. **Seven** packages have passed every static check
  while broken: A1 locked a student out after 8 boards, A3 computed a value and never sent it, A5
  passed eleven live API checks while unplayable, signup's stray `required` attributes stopped
  the form ever reaching the network, and an advisory lock inside an unreferenced CTE was pruned
  dead by Postgres while 608 tests passed over it, the dashboard reported three metrics wrong for weeks
  because nobody opened it after playing a board game, and two round-token builds were clean and fully
  exploitable (`HANDOFF.md` §43). **API-level verification is structurally
  blind to UI failure — open a browser**; `spike-data/browser-walkthrough.mjs` and `student-crossword-walkthrough.mjs`
  drive both flows (gitignored).
- **An over-rejecting validator is not automatically the safe direction.** A guard that is too
  strict destroys yield as surely as a loose one lets bad data through. Check yield, not just
  precision. Five instances so far — the fifth dropped event rows rather than keeping them
  anonymously.
- **A rejection gate is meaningless until a capability control has passed on the same instrument.**
  Ship a trivially-solvable control alongside any new gate and run it first.

## Conventions

- `npm test` runs `node --test tests/*.test.ts`. **No external test framework** — do not add vitest
  or jest. 871 tests as of 6 Sep 2026. `npm run build` is NOT a type gate (`ignoreBuildErrors: true`) — run `npx tsc --noEmit`.
- Prefer small, verifiable increments. Match the existing style; do not reformat unrelated files.
- Both adaptivity levers must never be active at once, enforced structurally: games consume
  `resolveLever()` from `lib/game/engine.ts` and never branch on `config.lever` themselves.
- `EventType` is derived from `CLIENT_EMITTABLE_EVENT_TYPES` in `lib/log/logEvent.ts`, not
  maintained beside it — the runtime allowlist and the compile-time type cannot drift.
- Difficulty is empirical, never asserted. Cognitive level is a generation control, not a hardness
  ordering.

## Agent contract

- **Directory hygiene and isolation:** Run `check-isolation.mjs` before ANY migration or generation script. NEVER `cd` to the pilot directory. Many mistakes (Vercel link, path errors) come from running commands in the wrong folder. The guard catches database mistakes, but nothing catches a bad `cd`.
- **Read the referenced documentation before significant changes.** Do not re-derive facts the repo
  already records, and do not re-run analysis marked as settled — `DECISIONS.md` exists to stop that.
- **Preserve existing architecture unless there is a compelling, stated reason to change it.**
- **Keep changes scoped to the request.** If you find problems outside it, list them separately
  rather than fixing them in the same pass.
- **When a requirement is ambiguous, make the routine judgment call and say what you assumed.** Stop
  and ask only when different readings lead to materially different work.
- **Report outcomes faithfully.** If tests fail, say so with the output. If a step was skipped, say
  that. Only claim completion when the work is actually done and verified.
- **Ground progress claims in evidence you can point to.** Do not report a check as passing that you
  did not run.
- **When finished, summarise what changed, why, what the risks are, and what is left.**
