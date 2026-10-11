# Repair scope and effort estimate — 10 October 2026 review

Source: [complete adversarial issue record](2026-10-10_codex-holistic-review.md), reviewing `db80d64a9a3deca722ac47778c32699081a9e011..079c3fd2c5230dcf883a9ed3f96990a1754e17cd`.

This is a planning estimate, not measured implementation time or a completion promise. No fixes have been implemented. Hours mean focused engineering effort for a developer familiar with this repository, using the existing tools and AI assistance. They include implementation, meaningful regression tests, browser/database verification and an independent review. They are not model execution time.

## Scope choices

| Scope | Included work | Budget including contingency | Approximate working days at 8 focused hours/day |
| --- | --- | --- | --- |
| Production bug repair | F1–F7 and F9–F13: inconsistent section updates/enrollment, false Connections treatment labels, completion/reload races, leaderboard availability/isolation, quiz failures, timer latency/sleep/validation, and the identified Connections event rewrite | **35–55 hours** | **5–7 days** |
| Production repair plus crossover provenance | Above, plus F8: immutable treatment-change history, period/version linkage on served content, explicit transition semantics and their tests | **45–75 hours total** | **6–10 days** |
| Complete review follow-through | Above, plus broader inherited event-immutability work across games, telemetry provenance, exposure-section database enforcement, an agreed strict boundary policy if required, schema parity and documentation/obsolete-code advisories | **65–110 hours total** | **9–14 days** |

These are alternative cumulative scopes, not amounts to add together. The first scope repairs the identified production behavior but does not certify the complete research dataset as append-only or provide a complete 20-lecture crossover history. For the proposed research use, the second scope is the minimum recommended budget. The full scope is necessary if acceptance requires all inherited research-invariant/advisory gaps in the review to be closed as well.

## Production repair breakdown

The groups below share code and tests; estimating every issue independently would double-count work.

| Work package | Finding IDs | Implementation and targeted verification |
| --- | --- | --- |
| Atomic section switching and serialized signup/join, additive database change, canonical schema update, failure injection and opposite-writer barriers | F1, F2 | 5–9 hours |
| Authoritative treatment metadata on Connections events and client lifecycle attribution, including resumed/mid-toggle attempts | F3; related lifecycle advisory | 2–3 hours |
| Connections latest-state finalization, valid duplicate responses, closed-attempt recovery, exactly-once cursor reconciliation and removal of the identified post-commit points rewrite | F4, F5, Connections portion of F11 | 7–11 hours |
| Complete section snapshot batches and exact-section serving, including startup and later-section controls | F6, F7 | 2–3 hours |
| Quiz reconciliation with authoritative served treatment, including timed/untimed transitions and recovery of old anchors | F9 | 3–5 hours |
| Correct timer response/elapsed-time contract, resume/expiry behavior and payload validation; audit other consumers of the shared timer helper | F10, F12, F13 | 3–5 hours |
| Integrated regression pass, actual database concurrency and API/browser exercises, standalone TypeScript, independent adversarial review and one corrective pass | All above | 5–8 hours |
| **Subtotal before contingency** | | **27–44 hours** |

Allow approximately 25% contingency for unresolved race reproductions, database setup, cross-game integration and review corrections: rounded production budget **35–55 hours**. Targeted checks are included in each package; the final row covers end-to-end integration and review rather than repeating those checks mechanically.

F7, F10 and F13 are P2 but should be included in this repair batch: they share the same leaderboard/timer changes, and leaving them open would preserve section disclosure, misleading recovery and a broken response contract.

## Research provenance and full-scope additions

- **F8 treatment history and period/version linkage:** approximately 8–14 additional engineering hours before contingency, rounded incremental budget 10–20 hours. Assumes the study supplies a definite period identifier and transition rule. A software implementation cannot supply undocumented supervisor approval or invent the crossover schedule. Missing past transition history may be irrecoverable.
- **Broader event immutability:** audit and replace inherited Match/Crossword mutable event designs, reconcile scoring versus research facts, and add compatible enforcement where appropriate. This is additional to removing the specific Connections rewrite. Do not install a blanket trigger first and break existing games.
- **Additional advisories:** bind authoritative board telemetry to attempts, enforce exposure-section provenance while preserving legacy nulls, decide/test lock-acquisition versus statement-arrival deadline semantics, align canonical schema/index definitions, update superseded comments and control copy, and remove or mark obsolete assignment machinery.
- **Integration and review of those additions:** repeat relevant game flows and research-row checks after the wider changes. The broader immutability/advisory work together with this integration accounts for approximately 15–35 additional budgeted hours beyond the crossover scope, yielding **65–110 hours total** for complete follow-through.

## Recommended sequence

1. Define the authoritative treatment/version contract and outstanding-attempt policy. If crossover provenance is in scope, design F8 alongside F1/F2 so the toggle transaction is implemented once.
2. Fix section transaction/enrollment races and leaderboard batch/selection behavior.
3. Fix Connections finalization, replay recovery, event metadata and timer contract together; verify persisted outcomes and cursor state rather than only HTTP status.
4. Fix quiz condition reconciliation and inspect shared timer consumers for regressions.
5. Run capability-first multi-connection tests and browser journeys, including slow responses, sleeping tabs, lost completion responses and switches in both directions. Obtain the required scoring/auth adversarial review before commit.
6. Address remaining inherited immutability and advisory work if full scope is selected. Plan release separately under the repository's isolation and deployment rules.

## Assumptions and exclusions

- One developer already familiar with the code; parallel agents can reduce elapsed time but do not eliminate review and integration effort. The estimate is not a promise of a single unattended session.
- An approved isolated test database and working browser environment are available. No live student data needs to be modified to prove the fixes.
- Existing dependencies and architecture are sufficient. No paid service or dependency purchase is assumed.
- Existing tests pass, but many are source-string assertions. New behavioral coverage is part of the estimate, not optional overhead.
- Historical data reconstruction, manual content review, new game development, study power analysis and redesign of the research protocol are excluded. Any historical correction should preserve original events and produce separately documented derived facts; do not silently rewrite history.
- Production deployment, waiting for approvals/credentials and post-release monitoring are excluded from the engineering-hour totals. Isolated migration preflight and verification are included.
- Several race findings were established from source, not reproduced with concurrent database mutations during the read-only review. Initial repair work should establish those reproductions. Findings or scope may change if new evidence contradicts the analysis.
- The second scope supports recording the agreed crossover schedule; it does not by itself validate the statistical design. Section controls and separate standings are documented supervisor decisions, while the supplied transcript does not establish the requested counterbalanced 20-lecture protocol.

Estimate prepared from the completed review, not from timed repair prototypes. No repair, production migration or release is authorized by this document.

## Token budgets and Plus five-hour windows

Added in response to the user's model/usage question. These are low-confidence planning ranges, not measured model benchmarks. The engineering-hour totals above cannot be divided by five to determine subscription windows.

For planning, reserve approximately the following combined **uncached input plus generated tokens, including reasoning**, summed across implementation, test/debug, independent review and documentation passes:

| Predominant repair model | Production bugs | Production plus crossover provenance | Complete follow-through |
| --- | --- | --- | --- |
| GPT-6.1 Sol | 300k–700k | 450k–1.0M | 700k–1.6M |
| GPT-6 Sol | 300k–700k | 450k–1.0M | 700k–1.6M |
| GPT-5.6 Sol | 300k–700k | 450k–1.0M | 700k–1.6M |
| GPT-5.6 Terra | 300k–700k | 450k–1.0M | 700k–1.6M |

Identical ranges mean there is no repair-specific benchmark to support a numerical efficiency ranking; they do not mean the models actually consume identical tokens. Assume high reasoning for difficult work, selective escalation for concurrency/security, bounded file context, and one or two corrective review passes. Mandatory independent reviews are included, using the approved project roles. A predominantly Terra implementation still needs specialist database/security coverage. This estimate does not change the orchestration policy or any running model.

Cached/replayed input is excluded from these planning totals. The sum of every request's input and output, including repeated cached conversation/tool context, can be several times larger. Cached input still contributes to usage under applicable rates; these bands are not a complete subscription charge calculation. Hidden reasoning consumption and cache behavior were not measured in this review. Repeated full-context reads, uncontrolled delegation or extra failed repair passes can exceed these ranges.

The current [official ChatGPT/Codex pricing documentation](https://learn.chatgpt.com/docs/pricing) lists estimated local messages per five-hour Plus period of 15–160 for GPT-6.1 Sol and 15–150 for GPT-6 Sol. It explicitly says that these are not fixed message limits; context, reasoning, tools and caching affect consumption. It does not currently list equivalent five-hour message ranges for GPT-5.6 Sol/Terra. Credit/API prices must not be treated as a conversion to included Plus windows. Local/cloud usage is shared and weekly limits may also apply.

Consequently, actual per-model five-hour window counts cannot be determined from the public rate card. The following is **only a sensitivity example**, assuming the account's measured allowance could support the specified amount of comparable workload per fresh window, with other usage absent and cache/reasoning mix similar:

| Assumed usable budget per window; not a published Plus allowance | Production bugs | Plus crossover provenance | Complete follow-through |
| --- | --- | --- | --- |
| 100k comparable tokens | 3–7 windows | 5–10 windows | 7–16 windows |
| 250k comparable tokens | 2–3 windows | 2–4 windows | 3–7 windows |
| 500k comparable tokens | 1–2 windows | 1–2 windows | 2–4 windows |

Calculation: ceiling of workload divided by assumed comparable budget. These examples apply conditionally to each model; no assumption about the real account allowance or model quota multiplier is established. They are quota-capacity equivalents, not guaranteed elapsed five-hour blocks. A partially used current window, other tasks, weekly limits or speed modes can change actual completion/reset count.

Best calibration: finish one bounded repair package with a fresh allowance, record token categories where exposed and five-hour/weekly usage changes, then estimate remaining packages from that observed consumption. The account's usage dashboard or CLI `/status` can report current limits; this review has not accessed the user's quota meter. The official page states Fast mode consumes included usage at 2.5 times Standard, so the conditional table assumes Standard speed. Current credit prices alone do not establish how the four models compare on included Plus usage.

For a new model choice, GPT-6.1 Sol is the reasonable starting point among the four: [official model guidance](https://developers.openai.com/api/docs/models/gpt-6.1-sol) describes it as near-Astra for complex coding and professional work, while [GPT-6 Sol guidance](https://developers.openai.com/api/docs/models/gpt-6-sol) identifies GPT-6.1 Sol as its newer counterpart. This supports a selection preference, not a promise of fewer tokens or windows on these repairs.
