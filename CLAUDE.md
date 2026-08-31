@AGENTS.md

# Claude Code specifics

Everything project-wide is in `AGENTS.md` above. This file holds only what is specific to Claude
Code. **Keep the pair under 200 lines** — both load into context on every session.

**Code comments citing `CLAUDE.md` for a project rule predate the 7 Aug split**, when this file was
749 lines and held everything. They were left as written rather than churning 40-odd source files;
resolve one by searching the rule text in `AGENTS.md` or `DECISIONS.md`, not by looking here.

## Orchestration

Two sessions have died of context exhaustion. The main session is an **orchestrator**: it holds the
plan, delegates bulk work to the subagents in `.claude/agents/`, and reads their short reports.
Full rationale: `docs/architecture/agent-orchestration.md`.

| Agent | Use for |
|---|---|
| `scout` (haiku, read-only) | "where is X / what does Y do" — **use instead of grepping and reading files in the main conversation** |
| `builder` (sonnet) | one scoped code change, verified, reported in <300 words |
| `reviewer` (sonnet, read-only) | adversarial defect hunt on a diff |
| `codex-review` (bridge → `gpt-5.6-terra`) | second opinion from another model family, diffs only, never a builder |
| `db-engineer` (sonnet) | schema, migrations, event-log design |
| `gemini-bulk` (haiku bridge) | bulk generation from course material — **never student data** |
| `researcher` (sonnet) | cited notes into `docs/literature/` |
| `scribe` (sonnet) | `HANDOFF.md` and `docs/` updates |
| `sol-consult` (bridge → GPT-5.6 Sol) | expensive-to-reverse design questions. Premium spend — **only when the user approves** |

**The orchestrator does the reasoning; the agents do the work.** Every agent in that table runs on a
weaker model than this session on purpose, and that works only if the brief carries the thinking. A
builder brief names the files, the change per file, the acceptance check, and the rule that bites.
A reviewer brief names the diff, what it was meant to do, and the one risk to hunt first. An agent
told to "figure out the right approach" is an agent set up to fail — if the design is not settled
enough to write down, it is not ready to delegate.

One agent, one job. Spawn independent agents in parallel in a single turn; never run two writing
agents on the same files. Architectural decisions and anything needing the user stay here.
**Standing authorisation:** do not ask whether to delegate — dispatch, parallelise, and carry a
package through build → review → commit → push without pausing for permission at each step.

**Known limitation:** codex-cli 0.145.0 rejects a steering prompt in every form tested, so a codex
review is always unsteered and picks its own focus. Treat topics it does not mention as unreviewed,
not cleared. `--title` is the only way to give it context.

**A subagent can die mid-edit.** One was killed by a session limit on 7 Aug after a single edit,
leaving a dangling forward reference that was worse than the stale text it replaced. When an agent
reports partial completion or dies, check what it actually wrote before assuming nothing changed.

## Session lifecycle

`/resume` at the start; `/checkpoint` before context gets tight. Checkpoint writes
`docs/CURRENT_STATE.md`, which is the single "read me first" entry point —
`docs/NEXT_SESSION_BUILD_BRIEF.md` is a task-scoped brief that CURRENT_STATE points to, not a rival
entry point.

## Dev tooling

Claude Code is the primary builder. v0 for frontend scaffolds; Antigravity as free overflow.
Codex is diffs-only review, never the builder. Cursor and Emergent are deliberately excluded.
Playwright is installed as a CLI, not an MCP server — an MCP server loads its tool schemas every
session; a CLI costs nothing until called.
