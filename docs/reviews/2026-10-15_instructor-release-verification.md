# Instructor dashboard release verification

User request: make the professor-facing dashboard/report package ready and get it live. Release base: `68a6639`; feature branch `feat/instructor-performance-and-release-lifecycle`. This record supersedes earlier statements that production build, permanent report saving and archive concurrency were untested.

## Isolated environment

Neon branch `instructor-release-verify-20261015` (`br-withered-boat-axa4c9ah`), dedicated database `smoke_e2e_a514260c6be3`. It contains only synthetic application fixtures. The earlier `two-arm-release-verify` branch is archived and was not reused. Credentials are in gitignored local files and are not part of this package. The temporary verification branch is retained.

An independent build copy under `spike-data/instructor-release-verify/app` preserves the user's existing localhost:3000 server and `.next`. It uses existing dependencies and the isolated database. Normal `next build` passed; separate `npx tsc --noEmit` passed. A Webpack-specific build failed on the existing Connections `node:crypto` client import; the project's normal Turbopack production build passed. No production bundler setting changed.

## Observed evidence

- `archive.json`: eight checks passed, including active/nonterminal/queued/running/live-lease refusal, archive/restore, two independent connections and both archive/reactivate race orders. Retention trigger remains enabled.
- `publish-races.json`: valid publication capability control passed; both publication/archive race orders reached an observed PostgreSQL lock wait. Archive-first publication is rejected and its attempted status, timestamp and six-row manifest changes roll back. Restore preserves publication yield; archived published releases can still reactivate.
- Final `browser.json`: ten real Chrome flows passed against the final production build with no application mocks: dashboard for 111 roster entries, class and student preview/save/database HTML equality/saved-page reload, duplicate-save replay, PDF/mobile rendering, CSV with all 111 roster entries and reconciled student counts, foreign-instructor access refusal, actual Archive/Restore, and format-appropriate Connections/Crossword/Match/Choose Word views. The Connections positive fixture reconciles two starts, one solved ending and one open board. No uncaught page errors. Test fixtures and saved reports are isolated from production.
- Class/student PNGs were visually inspected. The existing 80:20 layout remains readable without overlapping statistical annotations. New reports are regenerated from the current layout; historical saved HTML is not rewritten.
- Read-only production preflight: report table and archive column exist; reactivation already clears the archive marker; retention trigger is enabled; zero active releases carry an archive marker. Migration060 must precede application release.

## Final review repairs

Independent archive review caught archive-first publication leaving an archived active pointer. Migration060 now also installs `courses_reject_archived_active_release`, a course active-pointer trigger that locks the target release and requires restore before activation. It preserves course-then-release lock order and is equivalent in fresh059/canonical schema. Final independent archive review passed.

Independent report review caught omitted class selection anomalies, student practice counts mixing response bases, irrelevant zero-board prose, and answer widgets in board-only dashboard scopes. Class detail now retains missing/invalid/keyed-marking anomalies; student practice counts use selected first/repeat/all submitted answers and distinct items, with singular/zero wording repaired. Connections/Crossword now use lifecycle cards and outcomes. MCQ review is only exposed for Quiz-compatible scopes and excludes all-correct questions. Final independent report/frontend review passed. Final `npm test`: **1,136 passed**, zero failed/skipped; final TypeScript and normal production build passed.

## Deployment status

Production migration060 was applied after all source/build/browser gates passed. `live-migration-after.json` confirms archive locking and the active-pointer guard, retention enabled, and zero archived active releases. The migration changes function/trigger definitions only; no production report, event, content or course rows were written.

Vercel project `gamification-platform` uses the normal Next.js build and production branch `main`. The exact application release SHA, READY state and production alias are tracked in `spike-data/instructor-release-verify/deployment.json`; production read-only health/browser evidence is recorded alongside it. No Neon Function source changed, so no function deployment is required for this package. No dependency or paid service was added.

Completion check, 16 October 2026: application commit `091c636ca9619263fbddcd22116a31aae09626f6` is on remote main, and deployment `dpl_8asrdMKVKJxJ6EbKN65wm16sKJ7g` is READY with `gamification-platform-six.vercel.app` assigned. Fresh public checks passed for login, three JavaScript assets, anonymous auth rejection and protected-page login redirect. Fresh database postflight passed every archive/retention check. `production-health.json` and `postflight-final.log` contain these results.

The authenticated **live** instructor check remains unverified. The local session signer does not match production, sensitive production environment values cannot be exported, and an existing authenticated browser session was unavailable. The failed attempt ended on the login page; it did not exercise or fail the dashboard itself. Its raw evidence remains in `production.json` and the production logs. Authenticated save/reload/export/archive evidence comes from the isolated production build, not the live account. No production application rows were written by the final checks. The temporary environment export was removed and the test-only server3015 was stopped. Subsequent documentation-only commit does not change the released application code.

Evidence scripts, logs, JSON, screenshots and PDFs are under `spike-data/instructor-release-verify/` (gitignored). Historical verification failures are retained in their logs and are distinguished from final exercised-flow results.
