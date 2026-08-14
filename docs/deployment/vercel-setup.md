# Vercel setup — demo deployment

Target: the **demo/prototype** deployment against the pilot baseline database. Not the research
deployment. See `DECISIONS.md` for what still has to happen before real students.

## Status — 14 Aug 2026

**Steps 1–3 are done.** Logged in as `sumeet96`; project linked as
`sumeet96s-projects/gamification-platform`; all **ten** production environment variables set.
Nothing has been deployed yet — steps 4 onward remain.

`SESSION_SECRET`, `PROFESSOR_INVITE_SECRET` and `CONTENTPROCESSOR_TOKEN` were generated fresh with
`crypto.randomBytes(32)` and piped straight into Vercel. This completed the `SESSION_SECRET`
rotation described below.

### ⚠ Vercel CLI 59 stores env vars as `Sensitive` by default — they cannot be read back

`vercel env pull` returns **only** `VERCEL_OIDC_TOKEN`; every `Sensitive` variable is write-only and
comes back absent. A value generated and piped in without being displayed is therefore **gone**.

That is fine for `DATABASE_URL`, `GEMINI_API_KEY`, the `AWS_*` keys and `SESSION_SECRET` — each of
those already exists elsewhere, or nothing outside the app ever needs to know it.

It is **not** fine for the two a human has to use:

- `PROFESSOR_INVITE_SECRET` — you must type it to sign up as an instructor
- `CONTENTPROCESSOR_TOKEN` — must be set to the identical value on the Neon compute function

Add those two with `--no-sensitive` so they remain readable:

```
npx vercel env add PROFESSOR_INVITE_SECRET production --force --no-sensitive --value "<value>" --yes
npx vercel env add CONTENTPROCESSOR_TOKEN   production --force --no-sensitive --value "<value>" --yes
```

**Environment changes do not affect an existing deployment.** Redeploy with `npx vercel --prod --yes`
after any change, or the running instance keeps the old values.

## 1. Log in (interactive — a human must run this) — DONE

```
npx vercel login
```

In this session, prefix with `!` so the output lands in the conversation: `! npx vercel login`.

The CLI is used via `npx`, not installed globally — nothing is added to the project.

## 2. Link the project — DONE

```
npx vercel link --yes --project gamification-platform
```

The auto-derived name is rejected because the directory contains a space, hence `--project`. This
writes `.vercel/project.json`, which is local state and gitignored.

Note: `vercel link` also wrote a `VERCEL_OIDC_TOKEN` into `.env.local` and appended `.vercel` and
`.env*` to `.gitignore`. That `.env*` rule also matches the tracked `.env.local.example`, so an
explicit `!.env.local.example` negation was added to protect it.

## 3. Environment variables — DONE

Ten variables. Set each for the environments you need (`production`, and `preview` if you want
branch deploys to work):

```
npx vercel env add <NAME> production
```

| Variable | Value | Notes |
|---|---|---|
| `DATABASE_URL` | pooled string for `withered-lab-66603855` | Neon → Gamification-pilot → Connection Details → **Pooled connection** |
| `SESSION_SECRET` | **generate a fresh one** | See rotation note below — do not reuse the local value |
| `PROFESSOR_INVITE_SECRET` | generate | Gates instructor signup. The route fails closed if unset, so signup is disabled rather than open |
| `CONTENTPROCESSOR_URL` | `https://br-royal-tooth-ax4t6wic-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/process` | Defaults to `localhost:4000` — uploads fail silently if unset |
| `CONTENTPROCESSOR_TOKEN` | generate | **Must match the value set on the Neon function.** Must differ from `SESSION_SECRET` |
| `GEMINI_API_KEY` | from Google AI Studio | A supervisor offered a personal Pro key on 11 Aug — decide whose key this is before setting it |

**`GEMINI_MODEL` is deliberately not in this list.** It is read only by the local `scripts/*.mjs`
tooling (`scripts/lib/llm-client.mjs`, `extract-slide-text.mjs`, `spike-simulate-difficulty.mjs`) —
nothing under `app/`, `lib/` or `neon-functions/` reads it. The deployed pipeline hardcodes its
model at `neon-functions/content-processor.ts:113`.

That hardcoding is worth revisiting separately: it pins **`gemini-3.5-flash`**, while
`.env.local.example` argues for **Flash-Lite** for bulk generation — roughly 5x cheaper on a
schema-constrained task, and the 11 Aug meeting recorded Gemini rate limits being hit during
generation. Changing it means editing and redeploying the function, so it is not part of this setup.
| `AWS_ACCESS_KEY_ID` | Neon Object Storage | Holds uploaded lecture PDFs |
| `AWS_SECRET_ACCESS_KEY` | Neon Object Storage | |
| `AWS_ENDPOINT_URL_S3` | Neon Object Storage | |
| `AWS_REGION` | `us-east-2` | Defaults to this in code; set explicitly anyway |

Generate any secret with:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

### Rotate `SESSION_SECRET`

The current local value was sitting in plaintext in `trigger.ts` in the repo root until 14 Aug. It
was never committed and never pushed — verified with `git log --all -S` — but it was one broad
`git add` from being published, and it is the key that signs session cookies: anyone holding it can
forge a session for any student or instructor.

Rotating costs nothing right now (the baseline has 0 students and 1 event row), and the deployment
procedure requires production to differ from dev regardless. **Generate a new one for both.**

## 4. Redeploy the Neon compute function

**Do this in the same pass as step 3, or uploads will break.** The function's auth check changed:
it used to compare against `SESSION_SECRET`, it now compares against `CONTENTPROCESSOR_TOKEN` and
fails closed when that is empty. Set `CONTENTPROCESSOR_TOKEN` on the function to the same value as
in Vercel, and redeploy `neon-functions/content-processor.ts`.

Until both sides carry the new variable, `POST /process` returns 401 and uploads sit in
`processing` forever — the app deliberately does not surface that failure to the user.

## 5. Deploy

```
npx vercel --prod
```

Or connect the GitHub repo (`sumeet96/gamification-platform`) in the Vercel dashboard for automatic
deploys on push to `main`.

## 6. Smoke test on the live URL, not localhost

Every failure in this project was found by using the thing. In order:

1. Student signup with a join code → lands on `/dashboard`
2. **Log out, then log back in** — this is the path that was broken until `ccf808e`; instructors
   were locked out permanently after their first logout
3. Instructor signup with the invite secret → `/instructor`
4. **Instructor logout and log back in** — same reason
5. Create a course, upload a lecture PDF, watch `sources.status` move `pending → processing → ready`
6. Approve items in the review queue, confirm they appear active in `content_items`
7. Play a game, confirm an `events` row lands in the pilot database

**Expect every tile to be empty until step 6 completes.** The baseline bank was retired on 14 Aug
(`db/023`), and there were never any `term_definition` rows, so match, choose-the-right-word,
crossword and Connections have nothing to serve. How they behave with an empty bank is untested.

## Known gaps carried into the demo

Acceptable for a demo with no real students; **not** acceptable for the pilot:

- Sessions last 30 days and there is no "playing as ⟨name⟩" indicator — on a shared machine,
  student B's answers log as student A
- Instructor content actions are not scoped to the caller's course, so any instructor session can
  retire or approve the entire bank. Needs a migration: `sources` has no `course_id`
- No session revocation — deleting an `instructors` row does not invalidate the cookie
- `next.config.mjs` sets `ignoreBuildErrors: true`, so a Vercel build cannot fail on a type error.
  Run `npx tsc --noEmit` before deploying, or remove the flag now that it passes
- Region is `us-east-2`; an Indian cohort pays ~200 ms round-trip, which lands inside the timed
  games that are the experimental manipulation
