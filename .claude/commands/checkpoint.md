---
description: Save session state to docs/CURRENT_STATE.md so a fresh session can pick up exactly where this one stopped
argument-hint: "[optional note about what you were mid-way through]"
---

Write a handoff checkpoint so this session can be closed and a brand-new one can resume with no loss.

Extra context from the user: $ARGUMENTS

**Write `docs/CURRENT_STATE.md` yourself — never delegate step 2.** You are the only one who knows
what was tried and abandoned, what a subagent reported versus what it actually wrote, and which
assumptions turned out wrong. A subagent would summarise the diff, which is the part git already
records. Step 3 has its own rule; see there.

1. Run `git status --short` and `git log --oneline -3` for ground truth.
2. Overwrite `docs/CURRENT_STATE.md` with the following. Be specific: names of files, functions, and
   exact next commands. Someone with zero memory of this conversation must be able to continue.

```markdown
# Current state — <absolute date>

## Where we are
<3-5 sentences: what is built and working, what is half-built>

## Working tree
<git status summary; branch; last commit hash + message; anything uncommitted and why>

## In progress right now
<the exact task that was interrupted, the files open on it, and the next concrete step>

## Decisions made this session
- <decision> — because <reason>

## Open questions / blocked on
- <question, and who or what unblocks it>

## Next 3 actions
1. <concrete, with the command or file to start from>
2.
3.

## Do not redo
<paths already explored and rejected, so the next session does not repeat them>
```

3. If anything in this session changed the project's direction, rules, or architecture, fold it into
   `HANDOFF.md` (chronology) and, if a rule or ruling changed, `AGENTS.md` / `DECISIONS.md`. Routine
   progress does not need this.

   **Delegate this step to `scribe` only when the session was routine** — a scoped build, a bug fix,
   work whose story survives being read off the diff. Give `scribe` the specifics; it cannot see your
   conversation.

   **Write it yourself when the session's value is in what is NOT in the diff:** a design decision and
   the option you rejected, a defect a review found and why it mattered, a subagent that died leaving
   partial work, a documented fact that turned out false, anything you got wrong and corrected. That
   is precisely the material a fresh session cannot recover, and summarising it second-hand loses it.

   **`AGENTS.md` and `CLAUDE.md` load on every session and are kept under ~195 lines combined — put
   detail in `docs/`, not there.** When an entry in `AGENTS.md` is overtaken by events, rewrite it to
   say what is true now; do not soften it and do not delete the history — that belongs in `HANDOFF.md`.
4. Reply with only: the path written, the "Next 3 actions" list, and whether HANDOFF.md was updated
   (and if so, whether by you or by `scribe`). Nothing else.
