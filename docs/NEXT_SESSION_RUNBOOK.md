# Production Deployment Runbook — Next Session

> **Target**: Deploy the working app and publish the Digital Transformation course release to production within 24 hours.  
> **Source Feature Branch**: `codex/two-arm-selected-releases`  
> **Production Git Branch**: `main`  
> **Neon Production Branch**: `main` (`ep-flat-base-axz2j4d8.c-4.us-east-2.aws.neon.tech`)  
> **Neon Verify Branch**: `two-arm-release-verify` (`ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech`)  

---

## 1. Context & Completed Work

1. **Bugfixes & Lifecycle Repairs (Committed `4cfbed1` on `codex/two-arm-selected-releases`)**:
   - Later-ordinal / rotated-session recovery fixed across Match, Connections, Crossword (advances cursor via `noteServerOwnedRoundTerminal`, emits `round_stop`, preserves `roundResult` persistence offer without fabricated totals).
   - Match replay adopts persisted `mode` and `lever` directly from `fetchBoard`.
   - Removed global `dns.setDefaultResultOrder('ipv4first')` from `lib/db/client.ts`.
   - Verification: **886/886 tests pass**, `npx tsc --noEmit` is clean, Turbopack build succeeds.

2. **Candidate Release Verification (`rel_111663cf-ec52-4ae8-86ad-6383db42fd8b`)**:
   - Approved 3 Crossword terms (*Cloud Computing*, *Industry 4.0*, *Closeness Centrality*).
   - Authored 3 clean Connections groups (*Web Mining Techniques*, *Blockchain Consensus & Security*, *Cloud Service & Deployment Models*) and linked all 4 groups into 1 board (`b92dbff0e6e0ee705c97a2c72bb0b8f8`).
   - Executed `publish_content_release(8, 'rel_111663cf...')` successfully.
   - Tested student serving across all 6 games: Quiz (14 MCQs), Match (6 pairs), Word (options loaded), Connections (16 tiles), Crossword (18x22 grid with 18 clues) — all 6 serving live reviewed course content.

---

## 2. Step-by-Step Rollout Execution

### Step 1: Preflight & Apply Migrations 044–053 on Neon `main`

> **Rule from AGENTS.md**: Migrations are additive only. Run read-only preflight first. Never delete content items.

1. **Read-only Preflight Check on `main`**:
   Run:
   ```powershell
   node --env-file=.env.local spike-data/preflight-main.mjs
   ```
   *Expected*: `content_releases` table absent, `courses.active_content_release_id` absent.

2. **Apply Additive Migrations**:
   Execute the migration SQL files sequentially against `DATABASE_URL_UNPOOLED` on `main`:
   - `db/044_add_content_releases_and_leaderboards.sql`
   - `db/045_quiz_serve_anchor.sql`
   - `db/046_freeze_published_release_artifacts.sql`
   - `db/047_word_timer_deadline.sql`
   - `db/048_match_timer_deadline.sql`
   - `db/049_quiz_pending_recovery.sql`
   - `db/050_word_one_open_attempt.sql`
   - `db/051_add_leaderboard_captured_at.sql`
   - `db/052_leaderboard_capture_snapshot.sql`
   - `db/053_fix_release_scoped_authoring_dispatch.sql`

3. **Postflight Verification**:
   Confirm all new tables exist (`content_releases`, `content_generation_runs`, `leaderboard_snapshots`, `quiz_serve_anchors`) and `courses.active_content_release_id` is present.

---

### Step 2: Deploy Neon Compute Function to `main`

> **Rule from AGENTS.md**: Deploy the Neon function BEFORE the app, never after. `npx neonctl deploy` then the app. The reverse leaves the old function composing boards the new serving filter cannot see.

1. **Verify Branch Pin in `.neon`**:
   Ensure `.neon` contains:
   ```json
   {
     "orgId": "org-green-unit-12137291",
     "projectId": "withered-lab-66603855",
     "branch": "main"
   }
   ```

2. **Deploy Function**:
   ```powershell
   npx neonctl deploy --env .env.local
   ```
   *(Backup `.env.local` first as `neonctl deploy` may refresh local environment variables).*

3. **Verify Function Health**:
   Verify that `POST` to `/releases/generate` responds with `401 Unauthorized` (indicating the route is live and requiring auth), not `404 Not Found`:
   ```powershell
   node -e "const res = await fetch('https://br-royal-tooth-ax4t6wic-contentprocessor.compute.c-4.us-east-2.aws.neon.tech/releases/generate', { method: 'POST' }); console.log('Status:', res.status);"
   ```

---

### Step 3: Merge Feature Branch into `main` and Deploy Web App

> **Rule from AGENTS.md**: The pilot Vercel project is git-connected, so `git push origin main` DEPLOYS PRODUCTION.

1. **Checkout and Merge**:
   ```powershell
   git checkout main
   git pull origin main
   git merge codex/two-arm-selected-releases
   ```

2. **Run Verification Gates**:
   ```powershell
   npm test
   npx tsc --noEmit
   npm run build
   ```
   *All three must pass with exit code 0.*

3. **Deploy to Production**:
   ```powershell
   git push origin main
   ```
   Monitor the Vercel production build to completion.

---

### Step 4: Publish Course 8 Digital Transformation Release on Production

1. **Sync / Verify Approved Release Content on Production**:
   Ensure candidate release `rel_111663cf-ec52-4ae8-86ad-6383db42fd8b` (with its 35 approved terms, 14 MCQs, 4 Connections groups, and Crossword board) exists on the production database.
   
2. **Execute Publication Function on Production**:
   ```sql
   select publish_content_release(8, 'rel_111663cf-ec52-4ae8-86ad-6383db42fd8b');
   ```

3. **Confirm Course Active Pointer**:
   ```sql
   select id, name, active_content_release_id from courses where id = 8;
   ```
   *Expected*: `active_content_release_id = 'rel_111663cf-ec52-4ae8-86ad-6383db42fd8b'`.

---

### Step 5: Post-Deployment Production Verification

1. **Instructor Dashboard**: Open `/instructor/courses/8` on the production URL and verify that candidate release displays "Active release · Serving students" with all 6 game tiles marked "Playable".
2. **Student Verification**: Log in as a student enrolled in Course 8 on production and verify:
   - Dashboard renders all 6 enabled tiles.
   - All 6 tiles open, serve content, and submit scoring events without error.
