# Agent handoff contract

Approved 8 September 2026. Read fully by the orchestrator and every worker.

## Preserve instructions verbatim

User requirements, binding rules, accepted decisions and essential source passages
must be delivered verbatim, or referenced in a file the recipient reads completely
before acting. No word limit or routing shortcut may truncate, paraphrase, weaken or
omit them. Preserve exceptions and negations. A summary is navigation, never a
substitute for the complete instructions. Read truncated output through to EOF.

Use literal files for long instructions, not shell-interpolated strings. Identify
the path and version/commit or snapshot. Notify recipients if instructions change;
they must read changes before dependent work. If a packet cannot fit, split it into
numbered complete parts with an index; read all required parts before acting.
This does not authorize sending secrets or student data to a prohibited destination.
Report that conflict rather than silently dropping instructions and claiming completeness.

## Dispatch packet

1. Objective and authorized scope: distinguish diagnosis, implementation and release.
2. Role, model/effort, owned files and concurrent owners.
3. Required readings: AGENTS.md, current checkpoint, this contract, orchestration
   policy and relevant topic documents. Binding text is verbatim or fully referenced.
4. Existing behavior and reusable implementation patterns with code references.
5. Settled design: changes per file, interfaces, invariants, failure cases and non-goals.
   Mark assumptions separately from verified facts.
6. Acceptance checks and expected outcomes, including capability controls and required
   browser/data evidence. Include environment/cleanup constraints for authorized live tests.
7. Escalation: contradictions immediately; two failed attempts trigger replanning.
   Workers may make routine choices within the brief without requesting user permission.
8. Return destination: changes, all findings, commands/results, coverage gaps, partial
   edits, unresolved questions and evidence artifact paths.

Workers may inspect enough code to challenge the brief. Do not implement a known-wrong
design to comply with a spec. Astra adjudicates material changes.

## Evidence and checkpointing

Separate observed results, reasoned expectations and unverified claims. API success
does not prove UI behavior; build success does not prove types. Reviewers state what
they did and did not inspect and provide concrete failure scenarios. No finding cap.
Preserve full external review output; Astra or a capable reviewer adjudicates, not
the cheap courier. Concise summaries never replace full instructions or findings.

Checkpoint the objective, latest steering, instruction paths, approved model roster,
decisions/rejected approaches, file ownership, partial writes, verification, remaining
risks and next actions. Keep original instruction artifacts accessible after compaction.
