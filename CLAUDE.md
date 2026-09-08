@AGENTS.md

# Claude compatibility

As of 8 September 2026, ChatGPT/Codex is primary. The user-approved Astra roster is in
`docs/architecture/agent-orchestration.md`. Read it and
`docs/architecture/agent-handoff-contract.md` before delegated work.
This supersedes former Claude-primary, Codex-diffs-only and API-billed bridge rules.

`.claude/agents/` contains legacy Claude-specific definitions retained for reference,
not the active Codex roster. Do not import their old model restrictions, hard report
caps or build-as-typecheck guidance into Codex. Native roles live in `.codex/agents/`.
Gemini CLI review failed the live subscription check and is not installed;
never fall back to API billing.

Current checkpoint: `docs/CURRENT_STATE.md`; history: `HANDOFF.md`; rationale:
`DECISIONS.md`. Old code comments citing CLAUDE.md for project rules refer to material
moved to AGENTS.md and DECISIONS.md on 7 August; resolve them there.
