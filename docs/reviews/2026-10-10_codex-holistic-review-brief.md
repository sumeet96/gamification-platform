# Codex Holistic Review Brief: Section-Based Timer Arms, Dedicated Section Leaderboards, and Connections 45s Timer

**Date:** 10 October 2026  
**Target Reviewer:** OpenAI Codex (Primary Reviewer per `AGENTS.md` and `docs/architecture/agent-handoff-contract.md`)  
**Repository Branch:** `main` (commit range `db80d64..HEAD`, currently 3 local commits ahead of `origin/main`)  
**Scope of Changes:** Full diff across 23 files (+1,063 lines, -212 lines) covering Section-Based Timer Controls, Dedicated Per-Section Leaderboards (`v6`), and Connections 45-Second Timer Enforcement.

---

## 1. Objective and Scope of Review

This review packet is prepared for an adversarial, holistic review of all schema, backend, API, and frontend changes implemented in the recent sessions. 

### Core Objectives for Codex:
1. **Adversarial Code & Logic Audit:** Verify that no scoring holes, replay vulnerabilities, client-spoofing vectors, or race conditions were introduced.
2. **Research Data Provenance & Integrity Audit:** Verify that event logging (`events` table) remains 100% immutable, that student arms are derived server-side only, and that alternating section timer conditions across 20 lectures (crossover design) functions without schema or data corruption.
3. **Database & Transaction Integrity:** Verify migration `db/055_section_timer_and_leaderboards.sql`, constraint alterations, foreign key relationships (`leaderboard_exposures`, `course_enrollments`), and snapshot natural keys (`leaderboard_snapshots`).
4. **Behavioral Invariants:** Verify that the 45-second Connections timer, section-partitioned leaderboards, and instructor controls behave correctly in all edge-case scenarios (tab suspend, network drop, clock drift, mid-round toggles).

---

## 2. Background and Verbatim Supervisor Directives

### 2.1 Supervisor Interaction (10 October 2026)
Following pilot testing of the student login experience where differing timer behaviors were observed between physical classmates in the same lecture hall (some students seeing timer countdowns, others untimed), **Prof. Harshit Singh (Supervisor)** instructed that individual random assignment within the same physical section causes spillover, cross-talk, and confusion. He directed that timer conditions must be split across non-interacting groups (the two class sections: `Section A` and `Section B`) with instructor portal controls, and confirmed dedicated separate leaderboards per section.

**Verbatim Transcript (`docs/meeting/2026-10-10_supervisor-section-timer-decision.md`):**
```text
[12:50 PM, 10/10/2026] Sumeet Mohanty:
Alright Professor, understood! Before I change the code, I just wanted to confirm the exact workflow:
- Are the two non-interacting groups our two class sections (Section A and Section B)?
- Do you want a control in the instructor portal where you can select whether Section A gets Timed or Untimed for a certain release, and similarly set Section B?
- This will apply across all the games so every student in a given section gets the exact same rules.
Let me know if this is what you'd like!

[1:03 PM, 10/10/2026] Sumeet Mohanty:
One quick follow-up on the leaderboard:
Currently, the leaderboard ranks timed and untimed players separately so no one has an unfair time advantage.
If we split the conditions by section, should each section have its own dedicated leaderboard?
- Section-specific leaderboard (Recommended): Section A students only compete against Section A, and Section B against Section B. This keeps rankings completely fair within each classroom, especially if one section is timed and the other is untimed.
- Single combined leaderboard: One overall board ranking all ~110 students across both sections together.
Which of the two do you prefer for the class?

[1:10 PM, 10/10/2026] Prof Harshit Singh XLRI:
Alright Professor, understood! Before I change the code, I just wanted to confirm the exact workflow:
Are the two non-interacting groups our two class sections (Section A and Section B)?
Do you want a control in the instructor portal where you can select whether Section A gets Timed or Untimed for a certain release, and similarly set Section B?
This will apply across all the games so every student in a given section gets the exact same rules.
Let me know if this is what you'd like!
This is correct.

[1:11 PM, 10/10/2026] Prof Harshit Singh XLRI:
One quick follow-up on the leaderboard:
Currently, the leaderboard ranks timed and untimed players separately so no one has an unfair time advantage.
If we split the conditions by section, should each section have its own dedicated leaderboard?
Section-specific leaderboard (Recommended): Section A students only compete against Section A, and Section B against Section B. This keeps rankings completely fair within each classroom, especially if one section is timed and the other is untimed.
Single combined leaderboard: One overall board ranking all ~110 students across both sections together.
Which of the two do you prefer for the class?
Seperate leaderboard is preferred - hence, separate leaderboard for 2 sections and timer toggle for both section A and section B individually
```

### 2.2 Connections 45-Second Timer Directive
The user subsequently directed:
> "let's Make connections as tight as well. Since there are four groups of four, I think 45 seconds should be more than enough"

Connections, which previously operated with `lever: 'none'`, was updated so that students in the `time-tight` arm receive a strict 45-second timer (`CONNECTIONS_TIME_LIMIT = 45`), while students in the `time-off` arm remain untimed (`lever: 'none'`).

---

## 3. User Inquiries & Research Design Questions Under Review

Codex must specifically evaluate and provide clear technical answers to the following three concerns raised by the user:

### Concern 1: What happens to existing student logs created prior to this change?
- **Context:** The user tested student logins using dummy accounts in Section A (and possibly Section B) under the previous individual-assignment schema.
- **Questions for Codex:**
  - Are historical rows in `events` modified, deleted, or shifted by migration `db/055`?
  - How does `course_enrollments.experimental_arm` align with the new section setting?
  - Does the database or application schema exhibit any mismatch or dangling foreign key when querying past events versus newly generated events?

### Concern 2: Can the professor alternate timer settings across 20 lectures (Within-Subject Crossover Design)?
- **Context:** The course has 20 lectures. For Lecture 4, the professor sets Section A to Timed and Section B to Timed. For Lecture 7, the professor toggles Section A to Untimed and keeps Section B Timed.
- **Questions for Codex:**
  - Can the instructor freely switch timer settings back and forth via the instructor portal?
  - Does switching section settings cause data corruption, race conditions with in-flight games, or invalidate past event logs?
  - How are telemetry events (`events.lever`, `events.time_limit`, `events.occurred_at`) recorded across multiple switches? Does this support clean econometric / statistical crossover analysis?
  - How does the leaderboard respond when section settings change mid-semester or between refresh boundaries?

### Concern 3: Connections 45s Timer Hardening & Scoring Invariants
- **Questions for Codex:**
  - Is the 45-second timer strictly enforced server-side? Can a client submit guesses or claim board completion after deadline expiration?
  - Does an expired Connections board award 0 leaderboard points under all circumstances?
  - How does the system handle edge cases: network latency, client clock skew, tab sleep, auto-abandon on expiry, and replay/reconnection?

---

## 4. Comprehensive Inventory of Changes

### 4.1 Database Layer & Migration `db/055_section_timer_and_leaderboards.sql`
- **Table `course_section_settings`:**
  ```sql
  create table if not exists course_section_settings (
    course_id bigint not null references courses(id) on delete cascade,
    section text not null,
    timer_arm text not null default 'time-tight',
    updated_at timestamptz not null default now(),
    constraint course_section_settings_pkey primary key (course_id, section),
    constraint course_section_settings_timer_arm_check check (timer_arm in ('time-tight', 'time-off')),
    constraint course_section_settings_section_not_empty check (btrim(section) <> '')
  );
  ```
- **Seeding:** Pre-populates existing course sections from `course_roster` (Section B -> `time-off`, others -> `time-tight`).
- **Foreign Key Relaxation on `leaderboard_exposures`:**
  - Dropped old FK `leaderboard_exposures_enrollment_fkey` which pointed to `course_enrollments(student_id, course_id, experimental_arm)`.
  - Re-added FK pointing to `course_enrollments(student_id, course_id)` and added column `section text`.
  - *Rationale:* Updating `course_enrollments.experimental_arm` when an instructor toggles a section timer previously caused FK violation `23503` if exposures were already recorded.
- **Backfill `course_enrollments`:** Synchronized existing student enrollments to their section's configured setting.
- **`leaderboard_snapshots` Natural Key & Schema:**
  - Added `section text` column.
  - Widened natural key constraint:
    `unique nulls not distinct (course_id, section, experimental_arm, boundary_at, scoring_version)`.
  - Added index `leaderboard_snapshots_course_section_latest_idx` on `(course_id, section, boundary_at desc)`.
- **Function `assign_timer_arm_for_roster`:**
  - Replaced the random coin-toss logic with a lookup into `course_section_settings`. If missing, defaults Section B to `time-off`, others to `time-tight`, and inserts the setting row.

### 4.2 Instructor Portal Controls & Server Actions
- **`app/instructor/courses/[id]/roster/roster-actions.ts` (`updateSectionTimerSetting`):**
  - Authenticates instructor via `getCurrentInstructor()`.
  - Verifies course ownership (`where id = courseId and instructor_id = instructor.id`).
  - Validates `timerArm in ('time-tight', 'time-off')` and non-empty `section`.
  - Upserts into `course_section_settings`.
  - Synchronizes `course_enrollments.experimental_arm` for all students currently enrolled under that section:
    ```sql
    update course_enrollments ce
    set experimental_arm = ${timerArm}
    from course_roster cr
    where cr.course_id = ce.course_id
      and cr.claimed_by = ce.student_id
      and ce.course_id = ${courseId}
      and cr.section = ${section}
    ```
  - Revalidates `/instructor/courses/${courseId}` and `/instructor/courses/${courseId}/roster`.
- **`app/instructor/courses/[id]/section-timer-toggle.tsx` (`SectionTimerControls`):**
  - Renders interactive toggle cards for Section A and Section B.
  - Displays student count, claimed count, active condition ("Timed" vs "Untimed"), and descriptive helper text.
  - Placed on both the Course Management dashboard (`app/instructor/courses/[id]/page.tsx`) and the Roster page (`app/instructor/courses/[id]/roster/page.tsx`).

### 4.3 Section-Partitioned Leaderboard Engine (`v6`)
- **Scoring Version:** Bumped `LEADERBOARD_SCORING_VERSION` to `v6` in `lib/leaderboard/score.ts`.
- **Snapshot Capture (`lib/leaderboard/snapshot.ts`):**
  - `captureLeaderboardSnapshot` queries `course_section_settings` and distinct sections from `course_roster`.
  - If sections exist:
    - Filters events by `e.section === sec`.
    - Computes `secScores` via `scoreLeaderboardEvents`.
    - Filters roster by `r.section === sec && secScores.has(r.studentId)`.
    - Computes `topFiveWithTies`.
    - Inserts separate rows into `leaderboard_snapshots` for each section, tagged with `section: sec` and `arm: secArm`.
  - Fallback: Preserves arm-partitioned fallback if no roster sections exist.
  - Lookup helper `savedResult` finds matching snapshot by `studentSection` or fallback.
- **API Serving (`app/api/leaderboard/route.ts`):**
  - Resolves course and authenticated student.
  - Returns `snapshotId`, `boundaryAt`, `capturedAt`, `arm`, `section`, and ranked `entries` with `isYou` flags.
  - Exposure acknowledgement (`POST`) validates `s.course_id = courseId` and `(s.section is null or s.section = cr.section)`.
- **Student Dashboard UI (`app/dashboard/leaderboard-panel.tsx`):**
  - Header displays dynamic section branding: `{data.section ? `${data.section} Standings` : 'Standings'}`.
  - Subtitle specifies: `"Your section's course points across released content."`.
  - Renders last updated boundary time and next scheduled refresh time.

### 4.4 Connections 45-Second Timer Enforcement
- **Registry & Constants (`lib/games/registry.ts`, `lib/games/connections.ts`):**
  - Exported `CONNECTIONS_TIME_LIMIT = 45`.
  - `GAME_REGISTRY['connections'].lever` changed from `'none'` to `'time'`.
- **Board Serve Route (`app/api/connections/board/route.ts`):**
  - Reads student enrollment arm via `getCurrentStudentArmResult()`.
  - Computes `effectiveLever = resolveArmLever(armResult.arm)`.
  - Sets `timeLimit = effectiveLever === 'time' ? CONNECTIONS_TIME_LIMIT : null`.
  - Calls `createBoardAttempt` passing `lever: effectiveLever`, `timeLimit`, and `deadlineInSeconds: timeLimit`.
  - On replay of an existing attempt, checks `isAttemptTerminalExpired(openAttempt)`. If active, calculates `remainingTimeSeconds` directly from database clock:
    ```sql
    select case when deadline_at is null then null
           else greatest(0, ceil(extract(epoch from (deadline_at - now())))::int) end as remaining_seconds
    from board_attempts where id=${openAttempt.id}
    ```
  - Returns `remainingTimeSeconds` and `lever`.
- **Board Submit Route (`app/api/connections/submit/route.ts`):**
  - On `guess`:
    - Checks `isAttemptTerminalExpired(attempt)`; rejects expired attempt.
    - SQL CTE locks attempt with `(a.deadline_at is null or a.deadline_at > now())`. If deadline passed, returns 409 stale/superseded.
  - On `complete`:
    - Checks deadline: `finalizeConnectionsAttempt` locks attempt where:
      `($6='expiry' and (expires_at <= now() or (deadline_at is not null and deadline_at <= now()))) or ($6 <> 'expiry' and expires_at > now() and (deadline_at is null or deadline_at > now()))`
    - If client submit arrives after deadline, falls back to `terminalSource: 'expiry'`.
    - Persists attempt's `mode`, `lever`, and `time_limit` into `events.board_complete`.
- **Connections Client (`app/games/connections/page.tsx`):**
  - Setup screen shows 45s Speed Challenge card when student arm is `time-tight`.
  - Header renders live Clock badge with pulse under 10 seconds.
  - When timer reaches 0, triggers `completeBoardRef.current('abandoned', { timedOut: true })`.
  - Renders clear "Time ran out!" board outcome.
  - Does NOT call `abandonRound()`; preserves server-owned round lifecycle invariants.

---

## 5. Settlement Ledgers & Non-Goals

1. **Non-Goals:**
   - Wordle and Strands remain disabled (`enabled: false`).
   - Fill-in-the-blanks remains unbuilt.
   - We do not allow client-supplied timer values or client-reported scores.
   - We do not hard-delete historical events or retirements.
2. **Settled Invariants:**
   - Standings are server-scored points across published releases.
   - Only fully solved Connections boards (`groups_solved = 4` and `terminal_reason = 'solved'`) contribute points to standings. Timed-out/abandoned boards contribute 0 points.
   - `events` table is append-only research data.

---

## 6. Acceptance Checks and Quality Gates Already Passed

1. **Type Checker:** `npx tsc --noEmit` exits with **0 errors**.
2. **Automated Test Suite:** `npm test` runs `node --test tests/*.test.ts` with **922/922 passing tests**, including:
   - `tests/connections-server-deadline.test.ts` (Registry lever, board serve deadline, submit deadline check, client countdown).
   - `tests/section-timer-settings.test.ts` (Instructor auth, ownership check, arm validation, enrollment sync, path revalidation).
   - `tests/section-leaderboard-partition.test.ts` (Snapshot capture with section partitions, Section A isolated from Section B, saved snapshot lookup).
   - `tests/registry.test.ts` (Registry invariants, connections lever = 'time').
   - `tests/serve-response.test.ts` (Payload classification and validation).
3. **Database Migration Verification:** Applied cleanly to live Neon `main` with verified read-only preflight and post-apply queries.

---

## 7. Review Deliverables Expected from Codex

Codex should conduct a thorough adversarial inspection and report back with:

1. **Executive Verdict:** (Approved / Approved with Advisory / Rejected with Critical Defects).
2. **Specific Answers to the 3 User Concerns:**
   - Impact on pre-existing dummy/student logs.
   - Viability and integrity of lecture-by-lecture section timer alternation (20 lectures).
   - Connections 45s timer edge cases and scoring invariants.
3. **Adversarial Security & Exploitation Analysis:**
   - Replay attacks on `/api/connections/board` or `/api/connections/submit`.
   - Bypassing the 45-second timer via network manipulation, paused tabs, or manipulated payloads.
   - Leaderboard pollution or cross-section score leakage.
   - Privilege escalation in `updateSectionTimerSetting`.
4. **Race Conditions & Concurrency Risks:**
   - Submissions right at the 45.000s boundary.
   - Concurrency during leaderboard snapshot capture across multiple sections.
   - Instructor toggling section timer while students in that section are actively playing a board.
5. **Concrete Failure Scenarios / Gaps Identified (if any):** Provide file names, line numbers, exact mechanism of failure, and recommended fixes.
