# Current state — 25 August 2026

> Read `AGENTS.md` first, then this. Nothing below assumes memory of a prior conversation.

## READ FIRST — there are now TWO working directories

```
XLRI Research/Gamification/         main                  PILOT   (protected)
XLRI Research/Gamification-vault/   feat/vault-ingestion  VAULT   (experimental)
```

One git repo, two `git worktree` checkouts. Each has its own `.env.local`, `.vercel/`, `.neon` and
`node_modules/` — all gitignored, none travel between them. **Know which directory you are in before
running anything.** Full rules: `docs/architecture/vault-branch-isolation.md`.

**`GAMIFICATION-VAULT/` HAS ~38 UNCOMMITTED FILES THAT ARE NOT FROM THIS SESSION.** Another agent
began building V1 there. Do not commit, revert, checkpoint over, or "tidy" them. See "In progress".

## Where we are

The pilot line is green and unchanged in behaviour: **678 tests, 678 pass**, production healthy at
`https://gamification-platform-six.vercel.app` (307 → `/login`, correct for a deny-by-default app).
Nothing about scoring, auth, content or the games changed on 24 Aug — the entire session was
documentation, test repair, and standing up an isolated second environment.

A **build specification** for vault ingestion now exists
(`docs/architecture/vault-ingestion-design.md`, revision 3) and a **fully isolated vault stack** is
live: separate git branch, Neon branch, object storage, compute function and Vercel project. The
vault line is cleared to build. Another agent has started; its work is uncommitted.

The pilot's real blocker is unchanged and is **not** technical: the Business Gamification corpus has
**zero content items in the database**. The 81 that exist are all DT-2026 (course 8), which §39
retired as obsolete corpus.

## Working tree

**Pilot** — `Gamification/`, branch `main`, at `de8caa6` "docs: vault project is git-connected, pilot
deliberately is not". In sync with `origin/main`.
Only uncommitted file is `app/api/questions/route.ts`, whose diff is **empty** — a CRLF/LF artifact.
Deliberately never staged; committing it would put a no-op line-ending change in history.

**Vault** — `Gamification-vault/`, branch `feat/vault-ingestion`, also at `de8caa6`, in sync with
origin. **22 modified + 16 untracked files, none of them from this session**, including
`db/037_drop_events_answer_commit_v2_uidx.sql`, `db/038_add_sources_kind.sql`,
`db/039_add_content_items_locator.sql`, `lib/vault-loader.ts`, `lib/games/quiz-token-anchor.ts`,
`tests/vault-ingestion.test.ts`, edits to the gate files (`generate-terms.mjs`,
`terms-validate.mjs`, `crossword-author.mjs`, `content-processor.ts`), and loose scratch files
(`scratch.mjs`, `roster_paste.csv`, `wipe-all.mjs`, `reset-password.mjs`).

## In progress right now

**Not by this session.** Another agent is mid-build on V1 in the vault worktree. Its state is
unknown and unverified — nobody has run its tests or reviewed its diff.

Note `db/037` appears in its work. **The spec reserves `db/037`** for dropping
`events_answer_commit_v2_uidx` after the quiz-anchor package
(`answer-scoring-anchor-design.md:147` step 7), and says vault migrations start at `038`. That agent
may be working from different assumptions than the spec records. Its `db/038`/`db/039` names do match
the spec.

**Next concrete step: find out where that agent got to before doing anything else in that directory.**
Have it commit, or read its diff. Do not assume it is either finished or abandoned.

## Decisions made this session

- **Vault work gets a full separate stack, not just a branch** — because a git branch isolates code
  and nothing else. The pilot and vault otherwise share one database, one compute function, one
  bucket and one production URL; vault ingestion *writes* `sources`/`content_items` rows, and
  additive-only migrations do not help because the risk is the rows, not the schema.
- **A `git worktree`, not a separate GitHub repo** — a fork would not have fixed any of the above
  (they are governed by `DATABASE_URL` and the Vercel link, not the repo), and nine of the ten `page`
  gates live outside the Next.js app, so this is an ingestion-pipeline change, not a different
  platform. A fork also means hand-porting every pilot fix and losing `git merge`.
- **`main` is the protected pilot line**; `business-gamification` merges into it as work stabilises.
- **Vault is a dated immutable snapshot source, never a live read** — a mutating source changes what
  an already-logged event refers to, and the event log is the deliverable.
- **Vault items get a citable `locator` column, not a relaxed gate** — provenance is the paper's audit
  trail; a null is not citable.
- **Spec §9.1 ruled: both lines proceed in parallel.** Pilot solved independently (compile-to-PDF
  needs no code); vault builds natively and may not be ready by coursework start. Neither gates the
  other.
- **Vault Vercel project is git-connected; the pilot deliberately is not** — auto-deploy structurally
  breaks "Neon function BEFORE the app". The manual `npx vercel --prod` is what enforces the ordering.

## Open questions / blocked on

- **What the other agent built in the vault worktree.** Unblocked by asking it, or reading its diff.
  Nothing else in that directory should proceed first.
- **Spec §9.3, exact `locator` format.** A working default is recorded (`"<source_id> p.<page>"` /
  `"<source_id> <note title> > <heading>"`). Confirm with the owner **before `db/039` is written** —
  the backfill runs once and migrations are additive-only.
- **Spec §9.4, gate #8's prompt wording.** `mint-connections-tiles.mjs:236` says "page N of the deck";
  for a vault note the whole phrase is wrong. Prompt changes here move yield unpredictably.
- **Whether `neon deploy` can be run safely from the vault line while the pilot is live.** It can —
  proven 24 Aug — but only because `.neon` pins the branch. Verify `.neon` before every deploy.
- **Carried forward:** the independent variable is still undecided
  (`docs/meeting/2026-08-16_between-arm-contrast-brief.md`, finished and unsent).

## Next 3 actions

1. **Establish what the other agent did in `Gamification-vault/`.** From that directory:
   `git status --short && git diff --stat && npm test`. Do not commit on its behalf until you know.
2. **Approve content / resolve the corpus gap on the pilot line.** Zero Business Gamification items
   exist. This is the pilot blocker and no vault work changes it. Either approve the 11 pending
   `mcq` items for course 8, or start the compile-to-PDF fallback for the Business Gamification
   corpus.
3. **Confirm §9.3's locator format** before anyone writes `db/039`'s backfill
   (`docs/architecture/vault-ingestion-design.md` §9.3).

## Do not redo

- **Do not re-derive the `page` gate inventory.** Ten gates plus a validator hole, verified across two
  adversarial review passes, listed with file:line in `vault-ingestion-design.md` §4, with a
  "verified clean — do not re-check" list beside it.
- **Do not try to make vault ingestion a column-nullability change.** Two designs did; both were
  rejected. Generation itself is page-windowed (`generate-terms.mjs:319`,
  `generate-questions.mjs:282`) and the window filter is a hallucination check, not bookkeeping.
  §39 called it a provenance-model change and was right. Appendix A of the spec exists to stop a
  third attempt.
- **Do not investigate the two "failing" tests.** They were CRLF-brittle source-scanning assertions,
  fixed at the `read()` helper in `7d3c5aa`. The choose-word token anchor was verified intact
  (`app/api/word/answer/route.ts:157` is the only `itemId` assignment, from `tokenPayload`).
  14 other test files carry the same latent brittleness but pass today.
- **Do not run `vercel link` or `neonctl`/`neon` without an explicit absolute `cd` in the same
  command.** A bare `! npx vercel link` ran in the pilot directory on 24 Aug and **wiped the pilot's
  `.vercel/project.json` before printing its confirmation prompt** — an aborted `link` still destroys
  the existing link. Restored from values captured earlier in the session.
- **Do not hand-enumerate branch-scoped env vars.** `scripts/make-vault-env.mjs` swapped four and left
  `AWS_ENDPOINT_URL_S3` pointing at the *pilot's* bucket. Pin `.neon`, then let
  `neon deploy --env .env.local` / `neon env pull` write them.
- **Do not pass `neon config plan` / `neon deploy` without `--env .env.local`** — `neon.ts` reads three
  secrets from `process.env` and the CLI does not read the file on its own.
- **Do not take `db/037`.** Reserved for the quiz-anchor package.
