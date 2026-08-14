# Current state — 14 August 2026

> **Handoff note:** this checkpoint is written so the repo can be dropped into *any* coding agent
> (not just Claude Code) and work can continue. `AGENTS.md` is the tool-agnostic contract — read it
> first, then this file. Nothing below assumes memory of a prior conversation.

## Where we are

**The app is deployed and live at https://gamification-platform-six.vercel.app** — a demo/prototype
deployment, not the research deployment. Vercel project `sumeet96s-projects/gamification-platform`,
all ten production environment variables set, and the Neon compute function
(`contentprocessor`) deployed with its own independent credential. Every auth boundary was verified
against the running services, not inferred from a build log: protected routes 307 to `/login`, the
instructor invite gate 403s on a wrong secret and passes on the right one, and the compute function
401s on no auth, a wrong token, and a *different* valid secret from elsewhere in the system.

**What is half-built:** the content bank is empty by design (all 35 items retired on 14 Aug), so
**every game tile has nothing to serve** until a lecture PDF has been through upload → generation →
review → approve. That full path has never been run once. Two review findings are also open (see
Open questions): instructor content actions are not ownership-scoped, and there is no session
revocation.

## Working tree

- Branch `main`, clean, up to date with `origin/main`.
- Last commit: **`854b727` — "fix: neon.ts passed SESSION_SECRET to the compute function"**.
- Only uncommitted item: `docs/meeting/Aug 11 at 4-03 PM.m4a`, untracked **deliberately** — the
  `.txt` transcript is committed, the audio is not.
- 395 tests pass (`npm test`). `npx tsc --noEmit` is clean.
- **`next.config.mjs` sets `ignoreBuildErrors: true`**, so `npm run build` passing proves nothing
  about types. `tsc --noEmit` is the real gate and had been failing since 12 Aug until this session.

## In progress right now

Nothing is half-edited. The deployment work is complete and committed; the next step is not a code
task.

**The exact next step is to open the live URL in a browser** and walk the instructor path:

1. Sign up at https://gamification-platform-six.vercel.app/signup as instructor, invite secret
   `ySUX9y-uVj8l9d0DJl7vx5qVQv9R40lU`
2. **Log out, then log back in** — this path was broken until `ccf808e` and is the highest-value
   regression check
3. Create a course, upload a lecture PDF via `/instructor/courses/[id]` (`pdf-uploader.tsx`)
4. Watch `sources.status` move `pending → processing → ready`
5. Approve items in the review queue (`review-queue.tsx`), confirm they land active in
   `content_items`

This is also the only way to get the **first measured yield figure** for the 2-stage pipeline in
`neon-functions/content-processor.ts`. Nobody has one.

### Live credentials (both `Non-sensitive`, so retrievable)

```
PROFESSOR_INVITE_SECRET = ySUX9y-uVj8l9d0DJl7vx5qVQv9R40lU
CONTENTPROCESSOR_TOKEN  = SLcEN9TQBma2ln5z9GUYG6VvVdKy8JS4
```

Retrieve with `npx vercel env pull --environment=production` (see the two traps below).
`SESSION_SECRET` is `Sensitive` and unreadable **by design** — nothing outside the app needs it.

Full runbook: **`docs/deployment/vercel-setup.md`**.

## Decisions made this session

- **The demo deploys against `Gamification-pilot` (`withered-lab-66603855`, us-east-2)** — the user
  created it deliberately on 12 Aug as a pilot *baseline*, separate from the original `Gamification`
  project. It is not the research database; that one is still to be provisioned. Recorded in
  `DECISIONS.md`.
- **The active content bank was retired wholesale** with a new reason `pre-pilot-reset` (`db/023`,
  applied 14 Aug) so the bank can be re-seeded through the instructor UI. Not `superseded`, because
  that means a per-item editorial judgement and would corrupt the `group by retired_reason` count
  the methods section depends on.
- **`SESSION_SECRET` is no longer the content-pipeline credential.** It signs session cookies and
  was being sent to the compute function on every upload — one logged request header from letting
  anyone forge any session. Split into `CONTENTPROCESSOR_TOKEN` across `upload-actions.ts`,
  `neon-functions/content-processor.ts` **and `neon.ts`**.
- **The instructor invite gate fails closed** when `PROFESSOR_INVITE_SECRET` is unset. It previously
  failed *open*: `timingSafeEqual` returns true for two zero-length buffers.
- **Ethics/IRB is not a blocker** — the user will consult on it; it has been removed from the
  critical path at their direction.
- **Root-level scratch `.ts` files are gitignored** (`/*.ts` with the repo's own modules excepted).

## Open questions / blocked on

- **The between-arm contrast.** Unchanged and still the top research blocker. The time lever is
  tacitly agreed; **assignment/randomisation is not decided**. The 11 Aug transcript raises "how
  would we distribute?" and degrades into fragments with no answer, and nothing suggests the 10 Aug
  brief (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`) was ever sent. **Unblocked by
  Prof. Singh.**
- **Instructor content actions are not ownership-scoped.** `retireItem` and `submitReviews` in
  `app/instructor/courses/[id]/actions.ts` take client-supplied ids and update `content_items` with
  no instructor/course constraint; `page.tsx` selects unreviewed items DB-wide. Any instructor
  session can retire or mass-approve the whole bank. **The obvious fix does not work** —
  `sources` has no `course_id`, so there is no join path from an item to a course. Needs an additive
  migration. Blast radius is nil today (one instructor, empty bank), but must close before a second
  instructor exists.
- **No session revocation.** `lib/auth/current-instructor.ts` authorises on the `i_` id prefix alone
  and never checks the `instructors` row, so deleting the row does not invalidate a 30-day cookie.
  Only kill switch is rotating `SESSION_SECRET`, which logs out every student.
- **Did `neonctl deploy` damage `.env.local`?** It rewrote the file, pulling in `NEON_BRANCH`,
  `DATABASE_URL`, `DATABASE_URL_UNPOOLED` and the four `AWS_*`. **Confirm `DATABASE_URL` is still the
  pooled string.** Unverifiable by an agent — `Read(./.env.local)` is denied in
  `.claude/settings.local.json`.
- **The hardcoded Gemini model.** `content-processor.ts:113` pins `gemini-3.5-flash`, while
  `.env.local.example` argues for Flash-Lite on cost for bulk generation — relevant given the rate
  limits hit on 11 Aug. `GEMINI_MODEL` is **not** a deployment variable; only `scripts/*.mjs` read it.
- **The shared Gemini API key** offered by a supervisor on 11 Aug — accept it or not, and where it lives.
- **Region.** us-east-2 costs an Indian cohort ~200 ms round-trip, and the manipulation under study
  is *time pressure*. Fine for a baseline; provision the real pilot database in ap-southeast-1.
- **`AGENTS.md` corrections still outstanding:** the "1 Aug" date error for the dropped adaptive
  lever (the only sourced quote is 4 Aug, `HANDOFF.md` §20), the "~60–120 students" figure now
  confirmed at **110**, and the test count (says 253, actually 395).
- **`HANDOFF.md` ends §24 on a dangling mid-sentence fragment** from the subagent that died on
  7 Aug. Still unrepaired.

## Next 3 actions

1. **Open the live URL in a browser and run the instructor path end to end** —
   https://gamification-platform-six.vercel.app/signup, invite secret
   `ySUX9y-uVj8l9d0DJl7vx5qVQv9R40lU`, then log out and back in, create a course, upload a real
   lecture PDF, approve items. Nothing about the 12 Aug pipeline has met real data, and API-level
   checks are structurally blind to UI failure.
2. **Check what the games render with an empty bank.** All six tiles have nothing to serve. Whether
   that is a clean empty state or a crash is untested, and it is the most likely thing to look broken
   in a demo. Start at `app/dashboard/page.tsx` and `lib/games/registry.ts`.
3. **Send the contrast brief** (`docs/meeting/2026-08-10_between-arm-contrast-brief.md`) and get the
   *assignment* design decided. Correct it first: it still calls option 1 (revive adaptive)
   "cheapest", which is now known false — no calibrated difficulty exists and `empirical_p` is zero.

## Do not redo

**From this session:**

- **Do not use `superseded` for a bulk retire.** `db/023` added `pre-pilot-reset` precisely so the
  methods section can tell "judged unfit" from "started over".
- **Do not pipe a generated secret into `vercel env add` without recording it.** CLI 59 defaults to
  `Sensitive`, which is write-only — the value is then gone. Use `--no-sensitive` for anything a
  human must later type or mirror elsewhere.
- **Two distinct Vercel env traps, do not conflate them:** `vercel env pull` defaults to the
  **development** environment (pass `--environment=production`), and separately, `Sensitive` values
  read back as the literal string `"[SENSITIVE]"`.
- **Do not fix the pipeline credential in the app and function alone** — `neon.ts` declares
  `preview.functions.contentprocessor.env` and is what actually provisions the function. It is
  tracked, so missing it silently reverts the fix on the next deploy.
- **Do not trust `npm run build` as a type gate** — `ignoreBuildErrors: true`. Run `npx tsc --noEmit`.
- **Do not try to write route-level execution tests.** The routes import `next/server` and `npm test`
  is plain `node --test` with no resolver; adding one means adding tooling `AGENTS.md` forbids.
  `tests/signup-route-invite-gate.test.ts` is a source-text guard and documents its own limits.
- **Do not re-investigate the "missing" 192 content items.** Settled: there are two Neon projects and
  the docs described the archived `ancient-brook-62806105`. Nothing was deleted.
- **Do not read `.env.local`** — denied in `.claude/settings.local.json`. Use
  `node --env-file=.env.local` to run things without seeing values.

**Carried forward:**

- Do not reopen crossword's difficulty lever; do not rebuild the check mechanic as always-auto-correct.
- **Do not "improve" the atomic check claim back into a read-then-write with a smarter index key.**
  Five answer-key extraction paths were found across five review rounds; three were variants of this.
- Do not re-widen check scoping to the token TTL — it breaks the keep-going round loop.
- **Do not add `'timeout'` to `terminal_reason`.** Do not convert crossword's clock to a countdown to
  make the arms uniform — it has a construct-validity problem, analyse per game instead.
- **Do not treat LLM-simulated difficulty as calibrated** without running the validation study first.
- **Do not trust "static checks pass" as evidence a change works.** Five packages here have now passed
  every static check while broken. **Open a browser.**
- **Constrain verification agents explicitly**: read-only SELECTs, no secrets printed, existing dev
  login only. One agent ran a raw `UPDATE` against live Neon and created a production account.
- Do not rewrite the 2-stage generation prompt architecture in `content-processor.ts`; do not rewrite
  the O(N) Set-based batch selection loop in `review-queue.tsx`; do not remove the `disabled` prop
  cascades in the review UI.
- Do not re-run the five-model crossword-vs-Connections RFC. Do not rebuild Connections or assemble a
  second board from the existing bank. Do not fix board layout markup without killing the dev cache
  (`rm -rf .next/dev .next/cache`). Do not render `distractors` as board tiles. Do not force-push over
  `d4fee8c`. **Do not `git add -A`** — course-material PDFs sit in the working tree; stage by name.
