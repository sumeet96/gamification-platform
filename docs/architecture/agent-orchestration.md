# Agent orchestration

Approved by the user, 8 September 2026. Project-scoped. Supersedes the Claude-primary
roster and API-billed review bridges described here on 28 July; history remains in git.

## Leadership and model selection

ChatGPT/Codex is primary. The orchestrator is always `gpt-6-astra`:

| Effort | Selection rule |
|---|---|
| high | Default: bounded work, clear requirements, planning and integration |
| xhigh | Interacting components, auth, scoring, DB contracts, attribution or study design |
| max | Expensive-to-reverse decisions, unresolved reviews, subtle concurrency or research validity |

Astra owns risk, architecture, scope, briefs and final acceptance. Workers make routine
in-scope choices but return contradictions and unsettled tradeoffs. Input size alone
does not justify max. A rule cannot change an already-running model: select the actual
effort using host controls or at launch. If unavailable, report the limitation, never
claim a switch or silently downgrade. Runtime constraints still apply.

Use native subscription/session agents. No API-billed CLI bridges, API-key logins,
new paid providers or paid fallback without explicit user authority. Do not change
machine-wide auth/config. Model availability is not proof of billing mode.

## Approved roster

Names map to `.codex/agents/<name>.toml`; model suffixes below mean `gpt-5.6-*`.
Instantiate only roles needed for the current task.

| Role | Model / effort | Responsibility |
|---|---|---|
| router | luna / low | Mechanical routing suggestions and verbatim delivery; Astra decides risk |
| scout | luna / medium | Locate files, patterns and docs; complex tracing escalates to Terra |
| docs-lookup | luna / medium | Official technical sources and exact supporting passages |
| builder | terra / high | One scoped application change and verification |
| frontend-engineer | terra / high | Responsive UI, accessibility and motion against approved direction |
| db-engineer | sol / high | SQL, additive migrations, transactions, concurrency and performance |
| ingestion-engineer | terra / high | Ingestion, provenance, jobs, validators and board composition |
| debugger | sol / high | Reproduce cross-layer failures; fix only when authorized |
| test-engineer | terra / high | Behavioral tests, failure injection, replay and capability controls |
| browser-verifier | terra / high | Full desktop/phone journeys and persisted evidence; no app edits |
| reviewer | terra / high | Independent read-only correctness review |
| security-reviewer | sol / xhigh | Auth, scoring, replay, leakage and concurrency review |
| data-auditor | sol / high | Event completeness, attribution, dedupe and reconstructible metrics |
| design-challenger | sol / xhigh | Unanchored approach first, critique of proposed design second |
| researcher | sol / high | Primary literature, contrary evidence and cited notes |
| study-analyst | sol / xhigh | Methods, measures, missingness, analysis plans and reproducible analysis |
| content-evaluator | sol / high | Correctness, ambiguity, provenance and validator yield; never human approval |
| bulk-processor | luna / medium | Extraction, tagging, formatting and provisional source-based drafts |
| scribe | terra / high | Current state, decisions, docs and evidence-backed paper drafts |
| release-verifier | terra / high | Checks, isolation, release ordering; execution under existing authority only |

Gemini CLI review is NOT installed: the live subscription check returned
UNSUPPORTED_CLIENT on 9 September 2026. Per the user's "if not, forget it", the
attempted bridge/helper were removed. No paid API fallback. A safe scoped diff can
still be reviewed manually in the user's normal Gemini chat. Evidence and limits:
`gemini-diff-review.md`.

## Workflow and escalation

Consequential change: scout -> Astra plan -> design challenge -> scoped implementation
-> independent review -> live verification -> Astra acceptance. Omit unnecessary stages
for trivial work. Do not spawn merely to restate a task.

Auth/scoring requires independent security review before commit. DB/research-event
changes require relevant specialist coverage. A reviewer cannot be the implementation's
author. Give the design challenger the problem and constraints without Astra's answer;
record its first answer before revealing the proposed plan. Independent OpenAI passes
are not claimed as cross-vendor diversity. Manual external reviews are supplementary;
their absence never waives required native review.

Material contradictions return immediately. After two failed implementation attempts,
Astra replans before retrying. Astra may escalate Luna to Terra or Terra to Sol within
this approved roster automatically; outside models/providers need user direction.
Never retry quota/auth failures through a paid API.

## Concurrency, authority and evidence

- Standing authorization for scoped delegation. Current ceiling: four active agents
  including Astra, or a lower host limit. No recursive fan-out without Astra assigning
  it. Sibling coordination is allowed; Astra retains scope and acceptance.
- One writer per file. Explicit ownership or sequential work. Never revert others.
  Inspect partial edits after an agent fails before handing its files to a replacement.
- Specify model and effort on every spawn. Current collaboration overrides require
  `fork_turns="none"` or a bounded numeric fork, not `"all"`; use a complete brief.
  Custom-agent file values may override spawn settings. For an escalated run use a
  generic agent with the role's COMPLETE instructions plus explicit model/effort,
  or a verified host-supported override. Confirm the resolved model; do not assume.
- Workers never commit/push. Astra does so only under existing task authority. Tooling
  approval is not a production deployment instruction. Main pushes deploy production:
  preserve Neon-before-app ordering and isolation preflight.
- Delegation does not authorize dependencies, migrations, live-data mutations, external
  messages or releases. Preserve the original task's permissions and data boundaries.
- Run `npx tsc --noEmit` for types; build ignores type errors. Run relevant tests and
  required browser/data checks. Record exact commands, results, coverage and limitations.
- No hard cap on important instructions or findings. Keep full evidence artifacts;
  return concise navigation summaries that do not replace them.

## Handoffs and continuity

Read `agent-handoff-contract.md` in full before dispatch or execution. Its verbatim
rule applies through routing and checkpoints. CURRENT_STATE.md is current status;
HANDOFF.md is chronology, DECISIONS.md is rationale, PROJECT_MAP.md is the status ledger.
Read current state on entry. Checkpoint before context pressure with ownership, partial
work, decisions, rejected approaches, evidence and next actions. Do not invent slash
commands the host lacks. Continue already-authorized work without repeated permission.

## Configuration boundary

`.codex/config.toml` selects Astra high by default. Agent TOMLs are persistent project
tooling, not scratch files. Keep versionable and stage by explicit names. Legacy
`.claude/agents/` are historical Claude-specific definitions, not the active roster;
CLAUDE.md supersedes the old Codex-review-only rules. Fresh sessions may be needed to
load roles. Validate TOML and host loading; parsing alone does not prove every model ran.

Sources checked 8 September 2026:
- https://learn.chatgpt.com/docs/agent-configuration/subagents
- https://developers.openai.com/api/docs/models/gpt-6-astra
- https://developers.openai.com/api/docs/models/gpt-5.6-sol
- https://developers.openai.com/api/docs/models/gpt-5.6-terra
- https://developers.openai.com/api/docs/models/gpt-5.6-luna
