# Serving failures and recovery — 9 September 2026

Status: implemented and verified locally on 9-10 September 2026. This is one
pilot-readiness slice, not authorization to deploy or change study conditions.

## Scope and invariants

Five serving GETs and their clients: questions/quiz, word/question, match/board,
connections/board, crossword/board. Infrastructure failure must not claim content
shortage. No scoring, token, selection, schema, generation, event-vocabulary or
experimental-condition changes. Preserve approval gating and server-resolved course_id.
Preserve deliberately fail-open optional history queries; never retry a whole serving
handler or token/marker write automatically. No new dependencies.

Read AGENTS.md, CURRENT_STATE.md, DECISIONS.md, agent-orchestration.md and
agent-handoff-contract.md before execution. Their complete instructions control this brief.

## Server contract

- Use existing resolveCurrentStudentCourseId, not its collapsed-null wrapper.
  Its error outcome returns HTTP 503; no-session returns 401. Preserve the existing
  no-enrollment 409 outcome in this slice, never broaden the content pool.
- Mandatory query/dependency failures return HTTP 503 with
  `{ ok: false, error: 'service unavailable', retryable: true }`.
  Include word index readiness gates and fail-closed history/marker failures, and
  board mandatory content/marker failures. Keep guards intact.
- Successfully established insufficient/empty approved pools remain 409 with existing
  shortage strings. Word `round exhausted` remains a distinct 409.
- Four DB-only games with no configured DB return service unavailable. Quiz alone keeps
  its explicit successful `source: 'seed'` local-dev response when no DB is configured.
- Deterministic validation/auth/invariant/signing failures retain 400/401/500 semantics.
  Do not change failure policy inside token/anchor helpers to expand this slice.

## Client contract

- Shortage/exhaustion text requires the corresponding 409 response, never just a matching
  error string on a 5xx response. Missing/malformed responses are not shortage evidence.
- Quiz failure happens before round_start. Show separate service-error copy and an
  explicit Retry action; re-run initialization without emitting a stop/start on failure
  or falling back to seed content. Successful seed payloads must also have res.ok.
- Word temporary (5xx), network and parse failures enter a recoverable load-error phase.
  Save the exact fetchQuestion(cfg, state, round, answeredThisRound) inputs for manual
  Retry. Do not call beginRound/registerContinue/abandonRound on temporary failure.
  Preserve tally, roundNetRef, applied-item set, round number and lever progression.
  No timer runs while loading/error; start a new question clock only on successful serve.
  Keep stale-response protection and invalidate pending requests on exit/unmount.
  Loading/error must expose Exit, which stops a started round once. True 409 exhaustion
  and shortage retain existing terminalization; auth/validation failures are not
  automatically retried. Never retain an old question as playable during recovery.
- Match, Connections and Crossword keep current failure -> abandonRound -> setup behavior.
  Display accurate service-error copy. Explicit Start uses the next round number. Do not
  add same-round retries or automatic GET retries to these token-issuing handlers.
- Existing answer/submission recovery and scoring behavior stay unchanged.

## Acceptance

Baseline: npm test 798/798 and npx --no-install tsc --noEmit passed before edits.
Tests must distinguish successful empty pools, exhaustion, service failure, auth and
malformed responses; pin all mandatory route failure sites and lifecycle guards.
Review independently before acceptance; sensitive token/scoring invariants need an
independent security pass despite being intentionally unchanged.

Browser: run real successful serve controls before injecting 503, network and malformed
responses. Quiz retry must produce no phantom starts/stops. Word: score an answer,
fail the next GET, retry, then score another; preserve round/tally and one round_start,
no invented round_offer/continue/stop. Check zero-answer exhaustion and genuine shortage
separately. Each board failure must return setup with temporary copy; explicit next Start
must work under a new round. Include desktop and phone emulation; do not claim real-device
coverage. Verify exit during pending/error cannot resurrect gameplay.

Use existing reserved synthetic pupil T808C8 in course 8 only after isolation and read-only
baseline checks. No real student mutations. Inspect exact run ownership before cleanup,
preserve pre-existing anonymous rows, and verify before/after counts. No production push.

## Review record

Scout traced all five lifecycles and the vault's prior 8fe2c94 fix read-only; no vault code
was merged. Sol/xhigh reviewed the approach. Its first recorded assessment was partially
plan-aware because primary messages arrived during inspection; it is not claimed as a
fully blind design challenge. It identified word's midround tally loss, cached resolver
retry hazard and mandatory preflight failures. The brief adopts those findings.

Terra/high then reviewed the implementation twice. Its first pass found two P1s: Word's
loading state had no Exit while a request hung, and successful-response validation still
accepted unanswerable payloads. It also found a P2 where a body retry flag could override
400/401 status semantics. The second pass cleared those fixes and found two narrower
validator issues: Match legitimately supports duplicate display strings, while quiz
question ids must be unique. Both were corrected. The final reviewer result had no
blocker/P1; its remaining P2s are resolved in the final tested tree. A separately requested
Sol security reviewer did not run because the account hit its usage limit; no findings are
claimed from it. The completed adversarial review explicitly checked answer-key exposure,
server scoring authority, course scoping and board token/marker invariants and found no
weakening.

Final static gates: 806/806 tests, `npx --no-install tsc --noEmit`, `npm run build`, and
`git diff --check` pass. Pure fixtures cover exact shortage/exhaustion classification,
400/401 despite a forged retry flag, option cardinality/identity, duplicate board
identities, and full crossword render geometry.

Two Playwright runs used a real reserved-pupil signup after a successful capability
control. They covered all five clients, desktop and 390x844 phone emulation, 503 responses,
invalid JSON, an aborted network request, a request held pending until Exit, a late
response after navigation, exact quiz/Word shortages, and zero-answer Word exhaustion.
Quiz emitted no phantom round. Word preserved its same round, answer tally and points
through temporary failure, and pending Exit produced exactly one `round_stop` with no
late gameplay resurrection. Each board returned to setup and a later explicit Start
served real content. This is browser emulation, not real-device coverage.

Both synthetic runs were removed with the exact reserved-pupil cleanup. Final live
baseline: 3 students, 297 events, 14 pre-existing anonymous rows, and zero claimed test
rolls. No `neon-functions/`, migration, dependency, scoring, answer route or production
deployment changed.
