# Model fallback options — spike, not a decision

_Written 9 Aug 2026. Nothing here was installed, no account was created, and no dependency was
added. This is a survey to read from when Claude credits run out mid-project; the actual choice is
deferred to a later session (see Open decisions, below)._

## Why this exists

Claude Code is the primary builder for this project. If credits are exhausted mid-session, work
needs a way to continue without losing the project's conventions — `AGENTS.md`, the review
discipline, the migration rules. This note records what exists to fall back to, gathered by web
search on 9 Aug 2026, using only what was found there.

## The four candidates sit in three different layers

They are not alternatives to each other — comparing them head-to-head is the wrong frame.

**OpenRouter — a routing and billing layer, not an agent.** Provider-level failover within one
model is automatic and on by default (`allow_fallbacks: true`). Model-level fallback is opt-in:
pass a `models` array in priority order; it triggers on rate limits, downtime, context-length
errors, and moderation flags. An `openrouter/free` auto-router, introduced Feb 2026, picks an
available free model, but its pick varies between requests, so most developers still pin exact
model IDs. Free tier: 14 zero-cost `:free` model IDs live on 3 Aug 2026, down from 15 a week
earlier and ~20 before that; 20 requests/minute. Free supply visibly fluctuates.

**OpenCode — an open-source coding agent.** Terminal TUI, desktop app (macOS/Windows/Linux), and
an IDE extension; LSP integration; multi-session; 75+ model providers. Terminal and desktop read
the same `opencode.json` and the same stored credentials. Integrates with OpenRouter for unified
multi-model access via one API key. Reads `AGENTS.md`.

**Hermes Agent — Nous Research, released Feb 2026.** Self-hosted (from a ~$5 VPS up), persistent
cross-session memory, writes its own reusable skills after completing tasks, works with 200+
models, reachable from CLI or 20+ messaging platforms (Telegram, Discord, Slack, WhatsApp). ~175,000
GitHub stars and close to a thousand contributors within four months; overtook OpenClaw in May
2026 as the most-used open-source agent on OpenRouter's daily inference rankings. Its own
positioning states coding "is one of the many things it does, not the thing it's for."

**OpenClaw — general-purpose self-hosted agent runtime.** Started Nov 2025 as "Clawdbot"; renamed
27 Jan 2026 following an Anthropic trademark request. The creator joined OpenAI on 15 Feb 2026 and
the project moved to an independent foundation with community governance. Has a public skills
marketplace (ClawHub) and connects to 50+ messaging platforms, calendars, browser automation, home
automation.

## Recommendation (not a ruling)

**OpenRouter as the routing substrate + OpenCode as the standby builder harness.** Hermes Agent
and OpenClaw are general-purpose assistant runtimes — capable, but the wrong shape for a repo with
a strict `AGENTS.md` contract, mandatory adversarial review before commit, and additive-only
migration discipline.

## Two findings that matter more than the tool choice

**1. Most of the failover already exists, and it is not a router.** `AGENTS.md` is already
tool-agnostic by design ("Codex and others read this file directly"), and OpenCode reads
`AGENTS.md` natively. `/checkpoint` already writes `docs/CURRENT_STATE.md` as a resumable handoff.
Stated plainly: **there is no live hot-swap for the orchestrator.** Claude Code *is* the
orchestrator (`docs/architecture/agent-orchestration.md`), so if credits run out mid-session it
stops. The realistic model is checkpoint-then-switch-harness, not automatic failover.

**2. A compliance constraint that could be violated silently.** `AGENTS.md` binds: student-derived
data never goes to Chinese-hosted endpoints, while non-student calls may use cheap open-model
providers. Most free OpenRouter models are Chinese-hosted. Coding work on this repo is a
non-student call and is therefore fine — **but agents in recent sessions repeatedly queried the
live `events` table, which holds student data.** A fallback builder doing that on a free
Chinese-hosted model would break the rule without anyone noticing. OpenRouter's available
enforcement: `provider.data_collection: 'deny'` (excludes providers that store or train on
inputs), `provider.zdr: true` (Zero Data Retention endpoints only), and `allow_fallbacks: false`
(error rather than route outside the given list); these are also settable account-wide in privacy
settings. EU in-region routing via `eu.openrouter.ai` exists for enterprise accounts.

## Open decisions to leave for a later session

- Does OpenCode supersede Antigravity, which `CLAUDE.md` currently designates as "free overflow"?
- `CLAUDE.md` rules that Codex is "diffs-only review, never the builder" — does that restriction
  extend to an OpenRouter-backed OpenCode builder, or is a fallback builder a deliberate exception
  needing a `DECISIONS.md` entry?
- Which subagents, if any, may query the live database while running on a non-Claude provider?
- Cost posture: the project budget is near-zero cash. The free tier is unstable; a cheap paid tier
  on OpenRouter is the realistic "cheaper" rung.

## Sources

- https://openrouter.ai/blog/insights/model-routing/
- https://openrouter.ai/blog/insights/reliability-failover/
- https://openrouter.ai/docs/cookbook/coding-agents/opencode-integration
- https://openrouter.ai/docs/guides/privacy/provider-logging
- https://openrouter.ai/blog/insights/ai-data-residency/
- https://opencode.ai/docs/providers/
- https://hermes-agent.nousresearch.com/
- https://en.wikipedia.org/wiki/OpenClaw
