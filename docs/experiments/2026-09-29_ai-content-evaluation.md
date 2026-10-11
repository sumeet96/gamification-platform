# AI-generated learning content: evaluation research project

Created 29 September 2026. **Status: scoped; initial evidence review complete; benchmark not built or run.**
User requested an assessment of whether AI evaluation is needed and, if warranted, a research project.
This charter records that project. It does not claim supervisor approval or change the timer study.

## Recommendation and research question

Systematic evaluation is important for this artifact because generated questions, answers, clues and
groups become the material students learn from and the instrument producing research observations.
That is a project-specific risk judgment, not a claim that every use of AI needs an evaluation platform.
An AI judge is optional; a repeatable way to check output quality is necessary for credible quality claims.

**Research question:** Compared with the existing generation and validation pipeline, can a
source-grounded AI review pass detect more human-confirmed content defects while retaining usable
material and keeping human review effort practical?

Start with an offline feasibility study using saved outputs. Keep human content approval and active
release publication authoritative. A useful negative result is that AI review adds too little value,
or rejects too many good items, to justify integration.

Primary-source evidence and limits: [literature note](../literature/2026-09-29_ai-output-evaluation.md).
All sample sizes, time estimates and decision criteria below are proposed design choices, not findings
or thresholds established by that literature.

## What exists, and what needs measuring

Implementation inspected at Git revision `48f9d92`, 29 September 2026. This is local source inspection,
not verification of deployed code or current database contents.

- `scripts/lib/questions-validate.mjs:134` checks shape, self-containment, duplicate options,
  option-length balance and supplied page metadata, then shuffles answers. Passing these checks
  does not establish factual correctness or a uniquely defensible answer.
- `scripts/generate-questions.mjs` has glossary extraction, question writing and a separate cold
  answer-marking call. The marker can flag unanswerable questions. A separate call still uses the
  same configured client; it is not independent human validation.
- **The selected-release path differs:** `neon-functions/content-processor.ts:413` calls
  `processSource`; at lines 596–638 it asks the generator for MCQs including their answer keys.
  It invokes `validateQuestions` at line 763. This path does not use the offline script's cold marker.
  It inserts generated terms at lines 810–820 without invoking `validateTerms` in this function.
  Evaluate this actual path separately; do not infer its quality from the offline scripts.
- `scripts/lib/terms-validate.mjs`, `scripts/analyse-item-gap.mjs`, the difficulty simulation scripts
  and Connections controls provide reusable checks and experimental machinery. Their existence
  does not establish current release-wide evaluation coverage.
- `app/api/questions/route.ts:58` and `app/api/match/board/route.ts:258` enforce active-release and
  reviewed-content serving constraints. Evaluation must supplement these existing boundaries.
- `docs/architecture/generator-spec.md` records answer-length cues, over-rejection and a solver
  failing a trivially solvable Connections control. `docs/architecture/games-and-content-findings.md`
  records ambiguity and why ungrounded answerability is not a valid automatic rejection rule.
  These are historical observations to turn into regression cases, not current defect-rate estimates.

The inspection did not identify a unified, held-out, human-labelled benchmark comparing these
pipelines. Earlier generator specifications and parts of the project map describe historical states;
the implementation above controls this inventory. No out-of-scope code repairs were made.

## Scope and rubric

Prioritise the learning content. AI-written application code continues to require behavioral tests,
adversarial review and browser/database evidence; an AI quality score cannot replace those checks.
AI-written literature summaries still need direct citation verification. Neither becomes a second
large benchmark in this initial project.

Review these output families in their actual student-visible context:

1. **MCQs, shared by normal and rapid quiz:** correct key, exactly one defensible answer,
   plausible but incorrect distractors, self-contained wording, numerical consistency and answer cues.
2. **Term items, shared by Match and Choose the Word:** accurate definition, distinguishable
   distractors, no leaked answer, and no alternative valid match within the displayed option set.
3. **Connections boards:** defensible categories, valid membership and no alternative defensible
   complete partition. Review the complete 16-tile board, not just each group separately.
4. **Crossword boards and clues:** accurate clue-to-answer relation, accepted variants, legitimate
   entries and source support. Check grid construction deterministically; inspect final game context.

Across families, check fidelity to the actual selected source pages, instructional relevance and
coverage of teachable concepts. A title page producing zero questions can be correct. Check original
page images when meaning depends on diagrams: a generated `source_excerpt` cannot certify itself.

Use categorical judgments with evidence, rather than a single vague 1–10 quality score:

- **Acceptable:** supported, answerable and usable as presented.
- **Minor revision:** wording/presentation needs work without changing the defensible answer.
- **Major defect:** ambiguity, wrong key, unsupported claim, invalid grouping or other defect
  affecting correctness or interpretation. Tag wrong keys and unanswerable tasks as critical.
- **Unresolved:** source missing, unreadable or insufficient; reviewer cannot establish a verdict.

Record dimension-specific labels, severity, source page and a short justification. A factual source
error is itself flagged for a human; source fidelity and factual correctness are distinct checks.

## Initial benchmark and human reference

Target **100 naturally generated evaluation units**: 40 MCQs, 40 term items, 10 Connections boards
and 10 crossword boards. A board is one unit; its component items are nested observations. Assess
term items with their displayed alternatives and sample Match board contexts too. These are feasibility
targets; report actual counts and missing families if available material falls short.

Sample ordinary outputs before filtering, including both accepted and rejected cases where recoverable;
do not select only polished examples. Preserve actual stage counts. The fixed family quotas are for
diagnosis, not a representative estimate of the platform's overall error rate: report families separately
and use known production proportions only if a weighted aggregate is justified. Label archived curated
samples as convenience samples; they cannot establish current pipeline defect prevalence.

Maintain a **separate 20-case challenge suite**: eight trivially valid controls (two per family) and
12 human-verified seeded or historical defects. Cover wrong keys, ambiguous options, misleading
provenance, answer leakage, arithmetic and overlapping groups. Keep mutated variants with their parent
case. Artificially enriched challenge results must never be reported as natural production defect rates.

Use available Digital Transformation artifacts to develop the instrument. The checkpoint reports a
production wipe; do not assume old database records survive. Inventory local artifacts and their source
PDFs first, recording missing evidence. Do not regenerate through production just to populate this study.
When Business Gamification material arrives, use a fresh source-held-out batch to test transfer before
claiming that the instrument works for the pilot course. Vault ingestion remains future scope.

Split the natural set approximately 60/40 into development and locked evaluation cases before tuning.
Prefer source-disjoint splits. Partition sources before composing cross-deck boards; keep shared items,
near-duplicates and their boards in the same split. If sources are too few, use grouped item splits and
explicitly limit conclusions to within-corpus performance. Never silently claim source generalisation.

A domain-competent human labels all natural and challenge cases against the original sources, blind
to AI verdicts. A second human independently labels at least 25 stratified natural cases and adjudicates
disagreements; expand double review for disputed criteria. Record agreement and disagreements before
adjudication. AI labels can assist preparation but cannot be recorded as either human's labels. Until
human reviewers are available, outputs remain provisional and judge accuracy is unmeasured.

## Comparison and instrument controls

Evaluate the same frozen cases under two configurations:

- **A: actual baseline**, with the checks currently applied by that generation path.
- **B: A plus a source-grounded AI reviewer**, with a fixed rubric, prompt and recorded model version.

Use human labels as the reference for both; baseline human publication review stays in place. Judge
whether a key is valid by first having the reviewer solve the task without seeing that key, then compare.
The reviewer should return evidence and be allowed to abstain. Treat source text as data, not instructions.
Hide generator identity, human labels and previous judge results. Remap shuffled options correctly and
recheck a subset under changed presentation order. Repeat a small fixed subset three times to measure
verdict stability; repeated calls are not independent new items. Additional judge families are optional
only if initial disagreement justifies the cost; different models do not guarantee independent errors.

Run capability controls first, on the same model, prompt and input format as the substantive evaluation.
Require all easy controls to be classified correctly and their solutions justified. A failed control,
zero usable responses or pervasive missing source evidence makes that run inconclusive. Separate
timeouts, malformed responses and abstentions from content failures and retain them in coverage counts.

Lock the rubric and judge prompt after development. Do not tune on the 40-case holdout. Reusing that
holdout for tuning converts it to development data and requires a new evaluation set.

## Measures and decision

Report natural and challenge sets separately, with raw numerators/denominators and results by family:

For the primary comparison, a positive defect label means **major defect**, including critical defects;
report minor revisions separately. Good-content retention uses the **acceptable** human category.
Human-unresolved cases cannot supply an accuracy reference: retain and count them, report why, and
exclude them explicitly from reference-dependent denominators. AI abstention on a human-labelled case
is not a correct detection or an acceptance; keep it visible in recall and coverage reporting.

- **Defect recall:** human-confirmed defective cases flagged / human-confirmed defective cases.
- **Flag precision:** human-confirmed defective cases flagged / all cases flagged as defective.
- **False acceptance:** human-confirmed defective cases marked acceptable / human-confirmed defects.
  Also report residual defects among accepted cases; these have different denominators.
- **Good-content retention:** human-acceptable cases retained / all human-acceptable cases.
- **Coverage:** usable verdicts / all attempted cases; show abstentions and technical failures separately.
- **Yield:** human-acceptable retained units / raw generated units, plus usable units and concept coverage
  per source. If rejected raw outputs were not saved, this denominator is unavailable, not zero.
- **Effort:** timed human review minutes, model calls/tokens, latency and attributable cost when known.

Use paired case-level comparisons for A versus B. Show uncertainty intervals where estimable; group
by source and avoid treating shared board tiles as independent evidence. With few source groups,
prefer descriptive results over unstable significance claims. The small per-family holdout cannot
establish rare-error safety. Zero observed critical misses does not prove the true rate is zero.

Proposed feasibility rule, to freeze before the holdout: B must catch additional major defects, retain
at least 90% of human-acceptable cases, pass every capability control, and have manageable review cost.
Report whether each family has enough cases to support any recommendation. If no additional defects
exist in the holdout, improvement is inconclusive; challenge success alone cannot establish real-world
benefit. A critical miss prevents treating AI acceptance as a trustworthy gate and requires error analysis.
These criteria justify, at most, an **advisory triage tool**. Automatic approval is outside this project.

Do not claim time savings from merely counting fewer flagged items. To test savings later, compare
blinded review sessions on matched, disjoint batches with and without AI assistance and check review
accuracy as well as time. Until then, report review time descriptively.

## Work packages, boundaries and deliverables

1. **Inventory and rubric** — locate usable artifacts and sources; map exact generation paths;
   prepare the rubric, control cases and provenance manifest. First next action.
2. **Human reference and split** — label, double-review the subset, resolve disagreements and lock
   held-out cases. Human reviewer availability is the principal dependency.
3. **Offline replay and comparison** — reuse existing validators; record baseline and judge outputs,
   coverage, failures, yield and resource use. Design any runner to avoid DB writes by default.
4. **Decision report** — document false accepts and false rejections, evidence limits, whether AI
   review adds value, and a bounded integration proposal only if the results support it.

Planning allowance: roughly 12–20 person-hours for the first feasibility cycle, highly dependent on
source availability and human board-review time; this is an estimate, not a measured effort or deadline.
Start with saved material and existing permitted subscription/local capabilities. No new service,
dependency, API spend, database migration or production change is authorised by this charter.

Deliverables are a versioned rubric and dataset manifest, human labels/adjudications, separate controls,
reproducible run records and an error-analysis/decision report. Record source hashes, source IDs/pages,
pipeline commit, prompts/hashes, generation and judge model identifiers, configuration, timestamps,
raw responses and tool failures. Keep source PDFs and answer keys out of public/client artifacts;
stage files by name. Student records are not needed and must not be included.

Research ownership: Codex can prepare the dataset, tooling and analysis; the user selects or supplies
domain-competent human review. No new Codex chat, background schedule or experimental run has been
created by this document. The current deliverable is the research setup and evidence review.

## Relationship to the pilot and paper

This evaluates content-generation quality, not the causal effect of timer assignment or whether the
platform improves learning. Preserve the two timer arms, their assignment and the student event log.
Retain release/item provenance if content changes later. Never silently edit historical items to make
evaluation scores improve. AI solver accuracy and AI-rated cognitive level are not empirical student
difficulty; preserve the existing `simulated_p` / `empirical_p` distinction.

A supported paper claim could eventually describe human-measured content defects and the observed
effect of adding review on this corpus. It cannot yet claim that generated material is validated, that
AI review works for Business Gamification, or that the system improves learning. Link empirical results
and the literature note before making any such claim; novelty and publishability remain unassessed.
