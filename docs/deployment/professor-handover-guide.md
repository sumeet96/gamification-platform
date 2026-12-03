# Gamified Learning Platform — Professor Handover & Operations Guide

**Live Platform URL:** `https://gamification-platform-six.vercel.app`  
**GitHub Repository:** `https://github.com/sumeet96/gamification-platform`  
**Neon Project ID:** `withered-lab-66603855` (branch: `main`)

This guide covers everything needed to operate the platform independently: plugging in your own paid Google Gemini API key, viewing or rotating every admin secret, and running a course end to end.

---

## 1. One-Time Access Handover (Required Before You Start)

Before you can rotate keys or deploy changes independently, the current maintainer must grant you access to three accounts (you already own the fourth):

| Service | Access Needed | What It Controls |
|---|---|---|
| **Google AI Studio** (`aistudio.google.com`) | **Your own Google account** (billing enabled) | Your paid `GEMINI_API_KEY`, monthly spending cap, and usage dashboard. |
| **Neon** (`console.neon.tech`) | **Collaborator / Admin** on project `withered-lab-66603855` | Postgres database (courses, rosters, research `events`), private `lectures` PDF storage, and the AI Compute Function that calls Gemini. |
| **Vercel** (`vercel.com`) | **Member / Owner** on project `gamification-platform` | Web app hosting and all web-app secrets (`PROFESSOR_INVITE_SECRET`, `SESSION_SECRET`, `CONTENTPROCESSOR_TOKEN`, `CRON_SECRET`). |
| **GitHub** (`github.com`) | **Collaborator** on `sumeet96/gamification-platform` | Pulling code to deploy the Neon Compute Function and pushing any future edits. |

**Important architecture note:** The Next.js web app on Vercel makes **zero** Gemini API calls (gameplay, scoring, leaderboards, CSV exports, and diagnostic report cards are 100% database-driven and free of LLM charges). **100% of Gemini billing happens inside the Neon Compute Function** (`neon-functions/content-processor.ts`) and only runs when you click **Generate** on a content release.

---

## 2. Plugging In Your Own Paid Gemini API Key

### Prerequisites on Your Computer
- **Node.js 20+** (includes `npm` and `npx`)
- **Git**

### Step 1 — Create Your Paid Gemini API Key & Spending Cap
1. Go to [Google AI Studio](https://aistudio.google.com/apikey) signed into **your** Google account and enable paid billing.
2. Click **Create API Key** and copy the key (`AIza...`).
3. Go to [ai.studio/spend](https://ai.studio/spend) and set a **monthly spending cap** (recommended so you stay in full control of costs; hitting a cap pauses generation cleanly with a `429` error rather than overcharging).

### Step 2 — Clone the Repository & Prepare `.env.local`
```bash
git clone https://github.com/sumeet96/gamification-platform.git
cd gamification-platform
npm install
cp .env.local.example .env.local
```

Open `.env.local` (this file is gitignored and stays only on your machine) and set these three values for the Neon Compute Function:

```env
GEMINI_API_KEY=<paste-your-paid-AIza-key>
GEMINI_MODEL=gemini-4-hydrogen
CONTENTPROCESSOR_TOKEN=<current-token-from-Vercel-or-new-rotated-token>
```

> **Choosing the model:**
> - `GEMINI_MODEL=gemini-4-hydrogen` uses Google's Gemini 4 Hydrogen workhorse model (native PDF input, 1M context, same price tier as Flash).
> - Leaving `GEMINI_MODEL=` **blank** automatically falls back to Google's rolling `gemini-flash-latest` alias (tracks the latest Flash-line release without editing code).
> - To switch models in the future (e.g., to a cheaper Flash-Lite tier or a newer Gemini release), change only `GEMINI_MODEL` in `.env.local` and repeat Step 3 below—no code edits needed.

### Step 3 — Deploy Your Key to the Neon Compute Function
Updating `.env.local` or Vercel does **not** update the live AI pipeline—the key is bound to the Neon Compute Function when you deploy it via `neon.ts`.

1. Log in to Neon CLI (opens browser once):
   ```bash
   npx neonctl auth
   ```
2. Verify `.neon` in the repo root targets branch `main` and project `withered-lab-66603855`:
   ```bash
   node --env-file=.env.local scripts/check-isolation.mjs
   ```
3. Deploy the Compute Function with your `.env.local` values:
   ```bash
   node --env-file=.env.local -e "require('child_process').spawnSync('npx neonctl deploy --project-id withered-lab-66603855', { env: process.env, stdio: 'inherit', shell: true })"
   ```
4. **Post-deploy check:** `neonctl deploy` refreshes some local entries in `.env.local`. Confirm `DATABASE_URL` in `.env.local` still uses the **pooled** Neon URL (contains `-pooler` in the hostname) if you plan to run the app locally.

### Step 4 — Verify Billing Routes to Your Account
Open `https://gamification-platform-six.vercel.app`, select a course release, and run one generation. Confirm usage appears under **your** Google AI Studio usage dashboard.

---

## 3. Accessing & Changing Admin Secrets (Full Control Reference)

All secrets live in **either** the **Vercel Dashboard** (`Project → Settings → Environment Variables → Production`) **or** the **Neon Compute Function** (set via `.env.local` + `npx neonctl deploy`).

### How to Generate a New Strong Secret
Run this command whenever rotating any secret below, and save the value in a password manager before pasting it into Vercel:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

> **Vercel gotchas:**
> 1. **Write-only sensitive values:** Once saved as *Sensitive* in Vercel, a value cannot be revealed later. Keep `PROFESSOR_INVITE_SECRET` and `CONTENTPROCESSOR_TOKEN` in a password manager (or add them via CLI with `--no-sensitive`).
> 2. **Redeploy required:** Editing an environment variable in Vercel does **not** take effect until you trigger a **Redeploy** of the latest Production deployment (`Vercel → Deployments → ⋯ → Redeploy`).

### Secret-by-Secret Rotation Guide

| Secret / Variable | Where It Lives | What It Controls | How to Change It Safely |
|---|---|---|---|
| **`PROFESSOR_INVITE_SECRET`** | **Vercel** (Production) | Passphrase required on `/signup` (Instructor tab) to create a new instructor account. Fails closed if empty. | 1. Edit in Vercel Production env.<br>2. Click **Redeploy** in Vercel.<br>*(Existing instructor logins are unaffected; new instructor signups must use the new secret.)* |
| **`GEMINI_API_KEY`** | **Neon Function** (`neon.ts`) | Paid Google AI Studio key billed for PDF → MCQ/board generation. | 1. Update in local `.env.local`.<br>2. Run `npx neonctl deploy` (Section 2, Step 3).<br>*(No Vercel redeploy needed.)* |
| **`GEMINI_MODEL`** | **Neon Function** (`neon.ts`) | Gemini API model ID (e.g., `gemini-4-hydrogen`, or blank for `gemini-flash-latest`). | 1. Update in local `.env.local`.<br>2. Run `npx neonctl deploy`. |
| **`CONTENTPROCESSOR_TOKEN`** | **BOTH** Neon Function **and** Vercel Production *(must match identically)* | Shared bearer token authenticating Vercel when it triggers PDF confirmation or release generation on Neon. Never reuse `SESSION_SECRET`. | 1. Generate a new 32-byte secret.<br>2. Put it in `.env.local` and run `npx neonctl deploy` **first**.<br>3. Update `CONTENTPROCESSOR_TOKEN` in Vercel Production and **Redeploy** Vercel. |
| **`SESSION_SECRET`** | **Vercel** (Production) | Signs student & instructor login cookies (stateless 24-hour cookies). | **Caution:** Changing this immediately logs **every** student and instructor out. Keep it unchanged during an active course; rotate only between terms or if compromised, then **Redeploy** Vercel. |
| **`CRON_SECRET`** | **Vercel** (Production) | Authorizes Vercel's daily stale-board expiry cron job (`/api/cron/stale-board-expiry` in `vercel.json`). | Edit in Vercel Production env → **Redeploy** Vercel. |
| **`CONTENTPROCESSOR_URL`** | **Vercel** (Production) | Endpoint URL of the Neon Compute Function. Must end with `/process` (e.g., `https://<host>/process`). | Only changes if the Neon project/function is recreated. Update in Vercel Production → **Redeploy**. |
| **`DATABASE_URL`** & **`AWS_*`** | **Vercel** (Production); auto-injected on Neon Function | Neon Postgres (**pooled** connection string) and Neon Object Storage (`lectures` private bucket credentials). | Managed in the Neon Console. If database password or S3 keys are rotated in Neon, update the matching values in Vercel Production → **Redeploy**. |

---

## 4. Classroom Operating Checklist (Day 0 to End of Term)

1. **Create Instructor Account:** Visit `/signup` → choose **Instructor** → enter your details and `PROFESSOR_INVITE_SECRET`. *(Log out and log back in once to verify.)*
2. **Create Course:** On `/instructor`, create a course and set a simple **Join Code** (e.g., `BG-2026`).
3. **Upload Class Roster (Required Before Students Sign Up):** Open **Roster** (`/instructor/courses/[id]/roster`). Enter each section name (e.g., `Section A`, then `Section B`) and paste one student per line as `RollNumber, Full Name` (comma- or tab-separated, e.g., `G25111, Asha Menon`). Students cannot register unless their roll number is on the roster.
4. **Configure Section Timers:** On the course or roster page, assign each section to **`time-tight`** (timed games) or **`time-off`** (untimed games). Leaderboards automatically stay isolated per section and refresh every 2 hours (08:00–22:00 IST).
5. **Upload Lecture PDFs:** Upload slide decks on the course page. Uploads store privately in Neon Object Storage (`pending → processing → ready`) with **$0 Gemini cost**.
6. **Generate a Content Release:** Select **at least 2 ready PDF decks** (required for Crossword pooling) and click **Generate**. This calls Gemini using your paid `GEMINI_API_KEY`.
7. **Review, Approve & Publish:** Open the **Review Queue** to approve, edit, or reject draft MCQs, terms, and boards (optionally assemble Connections boards on `/instructor/courses/[id]/connections`). Click **Publish Release**—students never see unreviewed drafts.
8. **Launch to Students:** Share the URL (`https://gamification-platform-six.vercel.app/signup`) and **Join Code**. Students sign up with Name, Email, Password (8+ chars), Institutional Roll Number, Join Code, DOB, Gender, and Research Consent.
9. **Analytics & Research Data:**
   - Open `/instructor/courses/[id]/performance` for cohort KPIs, section breakdowns, distractor misconception analysis, CSV export, and printable class/student diagnostic reports (**$0 Gemini cost**).
   - The full de-identified research dataset lives in the Neon Postgres `events` table (exportable via the Neon Console SQL Editor or `psql`).

---

## 5. Two Operational Safety Rules

- **Always deploy Neon before Vercel when changing pipeline code:** Because Vercel auto-deploys on `git push origin main`, if `neon-functions/content-processor.ts` or `neon.ts` is ever modified, run `npx neonctl deploy` **before** pushing to `main`.
- **Never hard-delete courses, releases, items, or events in SQL:** Use the **Archive / Restore** controls in the instructor UI so the per-question research event log remains intact and free of broken references.
