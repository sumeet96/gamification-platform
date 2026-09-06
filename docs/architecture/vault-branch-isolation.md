# Two lines, one project: keeping vault work off the pilot

**Decided 24 Aug 2026 by the project owner.** The pilot must end up "almost perfectly working". Vault
ingestion is exploratory and may not be finished when coursework starts. The two must not interfere.

**The rule in one line: nothing on the vault line may touch the pilot's database, compute function,
storage bucket or production URL until the owner explicitly merges it.**

---

## Why a git branch is not enough

A git branch isolates code. It does **not** isolate the four things that would actually damage the
pilot. All four are shared by default:

| Shared resource | Damage if the vault line touches it |
|---|---|
| **Neon database** (branch `main`) | Vault ingestion writes `sources` and `content_items` rows. Those become servable content in the pilot corpus. Migrations being additive does not help — the risk is the ROWS, not the schema. This is the one that corrupts research data. |
| **Neon compute function** | There is exactly one. `npx neonctl deploy` **replaces the function production calls.** The most dangerous coupling in the system, and the reason `AGENTS.md` has a deploy-order rule. |
| **Vercel production** | `npx vercel --prod` ships the local working tree. Nothing checks which git branch you are on. |

A separate GitHub repository would not fix any of these either — they are governed by `DATABASE_URL`
and by which Vercel project the directory is linked to, not by which repo the code sits in. That is
why the answer is a worktree plus a Neon branch, not a fork. A fork was considered and rejected on
24 Aug 2026: nine of the ten `page` gates live outside the Next.js app, so the vault work is an
ingestion-pipeline change rather than a different platform, and forking would mean hand-porting every
pilot fix for three weeks and giving up `git merge` at the end.

---

## The two lines

| | Pilot line | Vault line |
|---|---|---|
| Directory | `XLRI Research/Gamification/` | `XLRI Research/Gamification-vault/` |
| Git branch | `main` (protected), pilot work merged in from `business-gamification` | `feat/vault-ingestion` |
| Env file | its own `.env.local` | its own `.env.local` (**different contents**) |
| Neon DB branch | `main` | `vault-dev` |
| Vercel project | the existing link in `.vercel/` | a **second** project, linked separately |
| Compute function + bucket | pinned by `.neon` to `main` | pinned by `.neon` to `vault-dev` |

They are two working directories of **one git repository** (`git worktree`). One history, one set of
docs, and `git merge` still works when the vault line is ready. Nothing is duplicated.

Each directory has its own `.env.local`, `.vercel/` and `node_modules/` — all gitignored, so they do
not travel between worktrees. That separation is the point: the vault directory physically cannot
read the pilot's credentials or deploy to the pilot's Vercel project.

`main` is the protected line. Treat a merge into it as a deliberate, reviewed act.

---

## Setup — one time

Steps marked **[you]** need a human: `neonctl` and the Vercel CLI are blocked for Claude Code, and
the permission classifier also blocks copying a secret from one file to another. In the Claude Code
terminal, prefix with `!` so output lands in the conversation.

> **ALWAYS put an explicit absolute `cd` in the command.** A `!` command runs from the SESSION's
> working directory (the pilot), not from wherever the prose says. On 24 Aug 2026 a bare
> `! npx vercel link` intended for the vault worktree ran in the pilot directory and **wiped the
> pilot's `.vercel/project.json` before printing its confirmation prompt** -- an aborted `vercel link`
> still clears the existing link. Recovered from values captured earlier in the session. Never write
> a `neonctl` or `vercel` step in this repo without the `cd` inside the same command.

Steps 0-5 were completed on 24 Aug 2026 and their flags are now VERIFIED as working on
neonctl (current) and Vercel CLI 59.5.0. Step 6 remains unverified.

### 0. The worktree — DONE 24 Aug 2026

```
git worktree add "../Gamification-vault" feat/vault-ingestion
```

Verify with `git worktree list`. To remove it later: `git worktree remove ../Gamification-vault`.

### 1. **[you]** Create the Neon database branch — DONE 24 Aug 2026

```
! npx neonctl branches create --name vault-dev --parent main
```

This forks the pilot database as it stands — the vault line gets a real copy of the 9 sources and 81
items to work against, and writes to it are invisible to the pilot. Created
`vault-dev` / `br-delicate-bar-axurxl93`, endpoint `ep-still-leaf-axvmew0k`. Confirmed by running
`spike-data/vault-preflight.mjs` against it: same 9 sources, same 81 items, different endpoint.

### 2. **[you]** Get its connection strings

```
! npx neonctl connection-string vault-dev --pooled
! npx neonctl connection-string vault-dev
```

### 3. **[you]** Build the vault directory's `.env.local` — DONE 24 Aug 2026

Run `node scripts/make-vault-env.mjs` (steps 2 and 3 in one). It copies the pilot's `.env.local` to
**`Gamification-vault/.env.local`**, swapping only `DATABASE_URL`, `DATABASE_URL_UNPOOLED`,
`NEON_BRANCH` and `CONTENTPROCESSOR_URL`, and prints hostnames rather than credentials. To do it by
hand instead, use `.env.vault.example` as the guide.

It is `.env.local` in that directory, not `.env.vault` — each worktree has its own, so the ordinary
filename is correct and every script works unmodified.

### 4. Verify the isolation is real, before writing any code — DONE 24 Aug 2026

From **inside `Gamification-vault/`**:

```
node --env-file=.env.local scripts/check-isolation.mjs
```

Must print OK. Then prove the guard actually bites — point it at the pilot's env:

```
node --env-file="../Gamification/.env.local" scripts/check-isolation.mjs
```

Must **FAIL** with "pointed at the PILOT database". If it does not, the guard is broken and no result
from it means anything — that is the project's capability-control rule. (Both directions were tested
on 24 Aug 2026 and behaved correctly.)

### 5. **[you]** Link the second Vercel project

```
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && npx vercel link --yes --project gamification-vault
```

**DONE 24 Aug 2026** -- created `sumeet96s-projects/gamification-vault`
(`prj_h6SXskc5uBR5m3ToNBnQhp188Xfk`). The pilot stays on `gamification-platform`
(`prj_TsUjbMoMAWmglGELOqFQwfQUCI84`), same org. Both `.vercel/` dirs are gitignored, so they never
travel between worktrees.

Check the `Directory` line in the output before trusting it. If it does not end in
`Gamification-vault`, abort -- see the warning above about what an aborted `link` destroys.

Note `vercel link` also rewrites `.env.local` (it injects `VERCEL_OIDC_TOKEN`). It preserved the
vault-dev credentials on 24 Aug, but re-run `scripts/check-isolation.mjs` after any `vercel` command
that touches an env file.

Until this is done, **never pass `--prod` to `vercel` from the vault directory.**

**Git auto-deploy: vault YES, pilot NO (24 Aug 2026).** The `gamification-vault` project is connected
to `sumeet96/gamification-platform` with **Production Branch = `feat/vault-ingestion`** (Settings ->
Environments -> Production; it is NOT on the Git page, despite living there in older Vercel UIs).
Pushes to `feat/vault-ingestion` deploy the vault app automatically. Pushes to `main` produce
throwaway PREVIEW builds in that project — harmless, just Hobby build minutes; filter with an Ignored
Build Step if noisy.

**The pilot project is deliberately NOT git-connected, and should stay that way until the pilot ends.**
Auto-deploy structurally breaks `AGENTS.md`'s "deploy the Neon function BEFORE the app, never after":
a commit touching both `neon-functions/content-processor.ts` and the app would ship the app the
instant you push, while the function still needs a manual `neon deploy`. That is the forbidden order,
and it is silent on both sides — the instructor still sees `gamesStatus = 'ready'`. The manual
`npx vercel --prod` is what currently enforces the ordering. The same rule applies on the vault line
once its function and app are both live: function first, Vercel second.

### 6. **[you]** The compute function — branch-scoped, not a second deployment

**Resolved 24 Aug 2026. The earlier framing in this file was wrong**: there is no need for a
"second named function". **Neon Functions branch with the project**, like Postgres. `.neon` is the
link file (gitignored, same role as `.vercel/project.json`) and pins which branch a deploy targets:

```json
{ "orgId": "...", "projectId": "withered-lab-66603855", "branch": "main" }
```

`neon deploy` (alias for `neon config apply`) provisions the services declared in `neon.ts` **for the
branch pinned in `.neon`**. Pinned to `vault-dev`, it creates a separate function instance on that
branch and leaves production's alone.

**Object Storage branches too.** `neon.ts` declares `buckets.lectures` alongside the function, so
`vault-dev` gets its own bucket. An earlier revision of this file listed the bucket as shared — it is
not.

**DONE 24 Aug 2026.** Deployed to `vault-dev`; the function lives at
`https://br-delicate-bar-axurxl93-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/` and
`CONTENTPROCESSOR_URL` in the vault env points at that host + `/process`. **The URL is keyed on the
branch id**, which is the proof that Functions are branch-scoped: the pilot's function resolves from
`main`'s branch id and was never touched. `neon config plan` reported `~ function contentprocessor`
against `vault-dev` only.

**Two gotchas found doing it, both now fixed:**

1. `neon config plan` / `neon deploy` do NOT read `.env.local` on their own — pass `--env .env.local`
   or `neon.ts` fails validation on the three `process.env` secrets it declares. (`HANDOFF.md` §2094
   records the same for the older CLI.) The validator failing loudly is correct behaviour: a deploy
   with an empty `CONTENTPROCESSOR_TOKEN` would ship a function that 401s every upload.
2. **`scripts/make-vault-env.mjs` left `AWS_ENDPOINT_URL_S3` pointing at the PILOT's bucket.** It
   hand-enumerated four variables to swap; Neon's branch-scoped set is larger. A vault-line upload
   before the deploy would have written an object into the pilot's bucket. `neon deploy`'s env pull
   corrected it to `br-delicate-bar-axurxl93.storage...`. **Rule: never hand-enumerate branch-scoped
   variables. Pin `.neon`, then let `neon deploy` / `neon env pull` write them.**

**The trap:** the vault worktree has no `.neon` until you create one. Running `neon deploy` there
first could link it to `main` — the same shape as the `vercel link` incident above. Pin first.

```
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && npx neon checkout vault-dev --no-env-pull
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && cat .neon
```

`--no-env-pull` is required: without it `checkout` rewrites `.env.local`, undoing
`scripts/make-vault-env.mjs`. Confirm `.neon` reads `"branch": "vault-dev"` before going further.

```
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && npx neon status
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && npx neon config plan
```

`status` is read-only; `config plan` is a **dry-run diff** of what `deploy` would change — the Neon
equivalent of the read-only preflight this project already requires before a migration. Only when the
plan reads correctly:

```
! cd "C:\Users\96sum\Downloads\XLRI Research\Gamification-vault" && npx neon deploy
```

Re-run `scripts/check-isolation.mjs` afterwards — `deploy` also pulls env.

**[you]** Then run `node --env-file=.env.local scripts/check-deployed-secrets.mjs`. `check-isolation.mjs`
only checks that local config points at the right branch; this instead probes the DEPLOYED function
itself, because on 6 Sep 2026 the deployed SWEEP_TOKEN silently did not match `.env.local` while every
static check and all 840 tests passed. It has a side effect (a real sweep runs) — see its header.

**The pilot's `.neon` must keep saying `"branch": "main"`.** Never run `neon checkout` in
`Gamification/` without meaning it. Deploy order for the pilot is unchanged: Neon function first,
Vercel second, never the reverse.

**CLI naming:** this repo's older notes say `neonctl`; the current CLI is `neon` (the project depends
on `@neon/config` v1). `neonctl branches create` worked on 24 Aug, so it is aliased, but
`checkout` / `status` / `config plan` are newer — if `neonctl` does not recognise them, use `neon`.

### 7. **[you]** Point the external sweep scheduler at SWEEP_TOKEN

`POST /sweep` reconciles batch generation jobs and needs to run on a timer — nothing else in this
repo has a queue, a cron, or `waitUntil`. The chosen driver is a free external scheduler
(cron-job.org style), which means a third party ends up holding a credential for this function.
Giving it `CONTENTPROCESSOR_TOKEN` — the same secret that authorises `POST /process` — would let
that scheduler trigger arbitrary content processing, which is more authority than a timer needs.
`SWEEP_TOKEN` (`neon-functions/content-processor.ts`, added alongside `CONTENTPROCESSOR_TOKEN` in
step 6) is a separate credential that authorises `/sweep` ONLY:

- **URL:** the same host as `CONTENTPROCESSOR_URL`, with `/process` swapped for `/sweep` — e.g.
  `https://br-delicate-bar-axurxl93-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/sweep`.
- **Method:** `POST`, no body required.
- **Header:** `Authorization: Bearer <SWEEP_TOKEN>` — the value in the vault `.env.local`, not
  `CONTENTPROCESSOR_TOKEN`.
- **Interval:** every 15 minutes.
- **Safety:** calling it again AFTER a previous call has finished is safe — it only reconciles
  batch jobs that are actually pending, so a second scheduler, a manual curl, or a sequential
  retry does no harm. Two OVERLAPPING calls (a cron tick racing a manual "run now" click, or two
  open tabs) are also safe as of the fix in `lib/batch/store.ts`'s `commitWorkItem`: each work
  item is claimed with a conditional `UPDATE ... WHERE status <> 'done'` before its content is
  written, in the same transaction as the write, so the losing concurrent call finds the item
  already claimed, writes nothing, and returns cleanly rather than erroring or double-inserting
  `content_items`. Before that fix, two overlapping sweeps could both read the same `submitted`
  item and both insert — this was a real gap, not a theoretical one.
- **Blast radius if this credential leaks:** the scheduler (or anyone with the token) can trigger
  `/sweep` as often as they like and nothing more. It is rejected with 401 on `/process` and
  `/boards`, which check `CONTENTPROCESSOR_TOKEN` alone — see `tests/sweep-auth.test.ts`.

**The function must be redeployed (`neon deploy`, step 6 above) before `SWEEP_TOKEN` takes effect.**
Until then `/sweep` still works via `CONTENTPROCESSOR_TOKEN` (unset `SWEEP_TOKEN` never falls back
to accepting an unauthenticated request — it just means the old shared-token path is the only one
live yet), but the scheduler should be issued `SWEEP_TOKEN` from the start rather than the wider one.

---

## Daily discipline

Before any migration, generation script, `neonctl deploy`, or `vercel --prod`:

```
node --env-file=.env.local scripts/check-isolation.mjs
```

It compares the current git branch against `NEON_BRANCH` and refuses a mismatch in either direction.
It catches the specific mistake of running the right command against the wrong database. It is not a
substitute for knowing which directory you are in.

**Keeping the vault line current with the pilot:** from `Gamification-vault/`, `git merge main`. This
is the whole reason for a worktree over a fork — pilot fixes flow in with one command.

---

## Merging vault work into the pilot — when the owner says so

Not before. In this order:

1. Vault line green on its own Neon branch, exercised in a browser, not just at the API level.
2. Adversarial review of the full diff.
3. Apply the migrations to the pilot database (`main`) as a **separate, preflighted step** — read-only
   preflight first, per `docs/architecture/vault-ingestion-design.md` §8.
4. **Neon function first, Vercel second.** Never the reverse.
5. Merge into `main` and deploy.

Steps 3–5 make the change irreversible. Do them on a day with time to watch.

---

## What is NOT isolated even after all this

- **The Gemini API key and its quota.** Shared — this project calls Gemini directly rather than
  through Neon's AI Gateway, so it does not branch. Vault generation runs spend the pilot's budget.
  This is now the ONLY genuinely shared resource: Postgres, Object Storage and Functions all branch.
- **`spike-data/` instruments.** Gitignored, so they do not travel between worktrees. A script
  written on one line will not appear on the other.
