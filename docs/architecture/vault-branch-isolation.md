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
| **Neon Object Storage** | One bucket holds uploaded PDFs. |
| **Vercel production** | `npx vercel --prod` ships the local working tree. Nothing checks which git branch you are on. |

---

## The two lines

| | Pilot line | Vault line |
|---|---|---|
| Git branch | `main` (protected, stable), with pilot work merged in from `business-gamification` | `feat/vault-ingestion` |
| Env file | `.env.local` | `.env.vault` |
| Neon DB branch | `main` | `vault-dev` |
| Compute function | the existing one | a second deployment, or none |
| Vercel | `npx vercel --prod` | `npx vercel` (preview only) — **never `--prod`** |

`main` is the protected line. It is what the pilot runs. Treat a merge into it as a deliberate,
reviewed act.

---

## Setup — one time

**You run these; `neonctl` and the Vercel CLI are blocked for Claude Code.** In the Claude Code
terminal, prefix with `!` so the output lands in the conversation.

**Flag names below are UNVERIFIED** — they were written without being run, because the CLI is
blocked. Check with `npx neonctl branches create --help` before trusting the exact syntax. The
*intent* of each step is what matters; adjust flags to match your CLI version.

### 1. Create the Neon database branch

```
! npx neonctl branches create --name vault-dev --parent main
```

This forks the pilot database as it stands right now — the vault line gets a real copy of the 9
sources and 81 items to work against, and writes to it are invisible to the pilot.

### 2. Get its connection strings

```
! npx neonctl connection-string vault-dev --pooled
! npx neonctl connection-string vault-dev
```

### 3. Build `.env.vault`

Copy `.env.vault.example` to `.env.vault` and fill it in. Start from `.env.local` and change **only**
`DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `NEON_BRANCH`, and `CONTENTPROCESSOR_URL`.

**Claude Code cannot do this step.** The permission classifier blocks moving a secret from one file
to another, which is correct behaviour. `HANDOFF.md` records the same constraint for
`CONTENTPROCESSOR_TOKEN`.

`.env.vault` must be gitignored. Verify: `git check-ignore -v .env.vault`.

### 4. Verify the isolation is real, before writing any code

```
! node --env-file=.env.vault scripts/check-isolation.mjs
```

On `feat/vault-ingestion` with `.env.vault` this must print OK. Then prove the guard actually bites:

```
! node --env-file=.env.local scripts/check-isolation.mjs
```

On `feat/vault-ingestion` this must **FAIL**. If it does not, the guard is broken and no result from
it means anything — that is the project's capability-control rule.

### 5. The second compute function — the sharp edge

`npx neonctl deploy --env .env.local` is how the existing function ships (it does not read the env
file on its own). **UNVERIFIED:** whether `neonctl` supports deploying a second, separately-named
function alongside the first. Check before relying on it.

- **If it does:** deploy the vault function with `--env .env.vault` under a different name and point
  `CONTENTPROCESSOR_URL` in `.env.vault` at it.
- **If it does not:** the vault line **must never run `neonctl deploy`** until merge. Test the
  function's logic locally instead (`CONTENTPROCESSOR_URL=http://localhost:4000/process`).

Getting this wrong is silent on both sides — the instructor still sees `gamesStatus = 'ready'`.

---

## Daily discipline

Before any migration, generation script, `neonctl deploy`, or `vercel --prod`:

```
node --env-file=<the env file you are about to use> scripts/check-isolation.mjs
```

It compares your current git branch against `NEON_BRANCH` and refuses a mismatch in either
direction. It is not a substitute for thinking; it catches the specific mistake of running the right
command against the wrong database.

**Never pass `--prod` to `vercel` from the vault line.** There is no automated guard for this — the
CLI is blocked for Claude Code, so nothing intercepts it. It is discipline only.

---

## Merging vault work into the pilot — when the owner says so

Not before. In this order:

1. Vault line green on its own Neon branch, exercised in a browser, not just at the API level.
2. Adversarial review of the full diff (`AGENTS.md`: anything touching scoring or auth; content
   validity belongs in the same class).
3. Apply the migrations to the pilot database (`main`) as a **separate, preflighted step** — read-only
   preflight first, per `docs/architecture/vault-ingestion-design.md` §8.
4. **Neon function first, Vercel second.** Never the reverse.
5. Merge into `main` and deploy.

Steps 3–5 are the ones that make the change irreversible. Do them on a day with time to watch.

---

## What is NOT isolated even after all this

- **Neon Object Storage.** Both lines share the bucket unless a second one is created. Uploading a
  vault snapshot from the vault line puts an object in the pilot's bucket. It does not become
  servable content without a `sources` row, so the blast radius is storage clutter, not corpus
  pollution — but it is not clean.
- **The Gemini API key and its quota.** Shared. Vault generation runs spend the pilot's budget.
- **The `spike-data/` instruments.** Gitignored, so they do not travel with a branch at all. If you
  write one on the vault line it will not appear on the pilot line, and vice versa.
