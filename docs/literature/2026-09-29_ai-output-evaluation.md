# AI evaluation for generated educational content

Researched 29 September 2026. All web sources were accessed 29 September 2026.

## Question and bounded conclusion

Could an AI evaluator help assess the questions, terms, clues and game content generated for this
project? Yes, as a **screening and regression instrument calibrated against human judgments**. The
evidence does not support using an LLM judge as an autonomous approval gate, as a substitute for
subject-matter review, or as a source of item difficulty.

For this project, a small task-specific eval is justified. A general-purpose “AI quality” score is
not. The useful research question is whether a specified evaluator, rubric and source context can
reliably reproduce human labels for the project's actual defect classes while retaining valid
items. This conclusion is an application of the evidence below, not a result already established
by any source.

The repository already separates structural validation, human approval and empirical difficulty:
`docs/architecture/generator-spec.md` records factual/provenance defects that survived validators,
`docs/architecture/generator-spec.md` also records over-rejecting validators and failed capability
controls, and `DECISIONS.md` states that serving is approval-gated and difficulty is empirical. An
AI eval should supplement those controls, not collapse them.

## Primary sources and what they establish

### 1. OpenAI, *Evaluation best practices* — official guidance, not peer reviewed

Source: [OpenAI Developers: Evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices).

The guide recommends task-specific evals that reflect real-world distributions, human calibration
of automated scoring, a mixture of domain-specific, human-curated, production and synthetic cases,
and continuous expansion from observed failures. It explicitly lists generic metrics, unrepresentative
datasets, “vibe-based” evaluation and automated metrics without human calibration as anti-patterns.
For model graders it recommends specific criteria, pairwise or pass/fail decisions, and validation
against human labels before scaling. It also calls for typical, edge and adversarial cases.

**Application here:** create a project-specific rubric and labelled set rather than importing a
general benchmark. Keep ordinary generated content and deliberately seeded defects as separate
strata. Use held-out course sources when estimating performance so prompt or rubric iteration does
not train on the test set.

**Evidence limit:** this is provider guidance, not an independent experiment, and its examples are
not educational assessment items. It supports process design, not any expected accuracy in this
domain.

### 2. Zheng et al. (2023), *Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena* — peer reviewed

Source: [NeurIPS 2023 Datasets and Benchmarks paper](https://proceedings.neurips.cc/paper_files/paper/2023/hash/91f18a1287b398d378ef22505bf41832-Abstract-Datasets_and_Benchmarks.html)
and [paper PDF](https://proceedings.neurips.cc/paper_files/paper/2023/file/91f18a1287b398d378ef22505bf41832-Paper-Datasets_and_Benchmarks.pdf).

On chat-response preferences, a strong judge exceeded 80% agreement with humans after the authors
addressed known limitations. The same study demonstrated position bias, susceptibility to verbosity,
possible self-preference, and failures on reasoning questions. Reversing pair order exposed judgment
flips; requiring the same winner in both orders was the conservative mitigation. Reference-guided
grading reduced a reported reasoning-judgment failure rate from 70% to 15% in their setting.

**Application here:** blind the evaluator to generator identity, use source-grounded/reference-guided
checks for factual correctness, randomize or reverse order for pairwise comparisons, and treat
inconsistent reversals as abstentions rather than forced verdicts.

**Evidence limit:** the agreement figure is for chatbot preferences on MT-Bench/Chatbot Arena. It
must not be transferred to business-education MCQs, terms or puzzle boards. The study itself notes
that consistency does not establish accuracy and that judge quality varies by capability and task.

### 3. Liu et al. (2023), *G-EVAL: NLG Evaluation using GPT-4 with Better Human Alignment* — peer reviewed

Source: [EMNLP 2023 paper](https://aclanthology.org/2023.emnlp-main.153/)
and [paper PDF](https://aclanthology.org/2023.emnlp-main.153.pdf).

G-EVAL used task definitions, explicit criteria and structured form filling. On summarization it
reported Spearman correlation 0.514 with human judgments. The paper also found a potential preference
for LLM-generated text and warned that evaluator models change over time, threatening reproducibility.

**Application here:** score one criterion at a time with explicit labels such as supported,
unsupported or abstain; preserve the evaluator model/version, rubric and evidence returned for each
verdict; and re-check human agreement when any of those change. Do not reward polished style as a
proxy for factual or pedagogical quality.

**Evidence limit:** the evaluated tasks were summarization and dialogue, not assessment-item review.
The reported correlation is moderate and task-specific. It does not establish that chain-of-thought
or form filling will validate educational content.

### 4. Law et al. (2025), *AI versus human-generated multiple-choice questions for medical education* — peer reviewed

Source: [BMC Medical Education, DOI 10.1186/s12909-025-06796-6](https://doi.org/10.1186/s12909-025-06796-6)
and [open full text](https://pmc.ncbi.nlm.nih.gov/articles/PMC11806894/).

Six expert reviewers evaluated 100 AI-generated and 100 human-generated high-stakes medical MCQs;
both sets were revised until approved, then 24 participants answered both sets. After that human
review, AI items were empirically easier (mean proportion correct 0.78 versus 0.69, p < .01) and had
similar mean discrimination (0.22 versus 0.26). Before revision, reviewers found more factual
incorrectness (6% versus 4%), irrelevance (6% versus 0%), inappropriate difficulty (14% versus 1%)
and multiple/no-correct-answer flaws (11% versus 1%) among AI items. AI items also concentrated more
on lower cognitive levels.

**Application here:** human labels should cover factual support, course relevance, single-answer
validity, distractor quality, ambiguity and intended cognitive operation as separate fields. Student
facility and discrimination remain later empirical outcomes, not judge labels.

**Evidence limit:** the sample was only 24 and the reviewers were not blinded to item origin. The
student study evaluated content after expert review and revision, so it supports an AI-plus-human
workflow rather than the safety of raw AI output. Medical licensing items do not establish transfer
to management education.

### 5. Isley et al. (2026), *Assessing the Quality of AI-Generated Exams: A Large-Scale Field Study* — peer reviewed

Source: [AAAI-26 paper PDF](https://ojs.aaai.org/index.php/AAAI/article/download/41205/45166)
and [paper/dataset record](https://ojs.aaai.org/index.php/AAAI/article/view/41205).

The study used iterative generation and AI judging, then analyzed responses from 1,686 students in
91 college classes with a two-parameter IRT model. The AI-generated items were somewhat easier but,
on average, more discriminating than the standardized comparison items. The authors describe the
psychometric performance as comparable in their sample. Crucially for this project, the pipeline
selected the ten items an AI judge rated hardest from a pool of twenty, yet the selected AI exams
were still easier on average than the standardized comparison. This is not a direct correlation
test between judge-rated and observed difficulty, but it shows why a model's difficulty ranking
cannot replace student-response calibration.

**Application here:** use the project's event data to estimate item facility and, only with adequate
responses, discrimination. Compare those observed measures with any pre-use evaluator labels as a
separate validation analysis. Keep cognitive target and observed hardness as different variables.

**Evidence limit:** comparison with human-authored questions was confined to statistics courses;
exam type was not randomized; the standardized questions were themselves matched to courses using
an LLM; tests contained only ten items; and the model assumed stable latent ability across the two
assessment occasions. The paper also flags possible differential item functioning as future risk.

## What the evidence supports for this project

The sources jointly support a **small evaluator-validation study**, not a platform-wide eval
programme. The evaluator would answer bounded review questions against the source material and a
human rubric. Its output would prioritize human review and detect regressions; it would not approve
content or assign difficulty.

A defensible first study has two labelled sets:

1. A representative sample of real candidates, stratified by content type, source and generator
   run. This estimates performance on the actual output distribution.
2. A separate seeded-defect challenge set containing known factual contradictions, unsupported
   provenance, multiple/no-correct-answer MCQs, giveaway options, ambiguous clues, overlapping
   Connections groups and valid near-boundary items. This tests capability and over-rejection but
   must not be mixed into the prevalence estimate for ordinary outputs.

Human reviewers should label the items before seeing the automated verdict, use the same operational
definitions, and adjudicate disagreements. Reserve sources/decks for a held-out final evaluation;
otherwise repeated rubric and prompt changes will overfit the benchmark. Record model/version,
rubric version, source context, raw label, rationale/evidence and abstention for reproducibility.

Report a confusion matrix per criterion and content type. At minimum report:

- bad-item catch rate (recall);
- rejection precision (how many AI-rejected items humans also judge defective);
- good-item retention (how many human-accepted items survive the AI screen);
- abstention and reversal-inconsistency rates;
- human-human agreement and human-judge agreement; and
- yield before and after screening.

Precision without good-item retention would repeat the repository's known over-rejection failure.
Aggregate accuracy can also conceal a judge that performs well on common easy cases while missing a
rare, high-consequence defect, so results should remain separated by defect class.

## Mixed findings and unanswered questions

- LLM judges can align usefully with human preferences, but their published agreement varies by
  task and is vulnerable to ordering, verbosity, self-preference and reasoning failures.
- Educational studies show useful AI-generated items after iterative or expert review, but quality
  is not uniformly equivalent to human work. One study found more factual and answer-key flaws in
  AI items; another found favorable discrimination at scale. These results are compatible because
  domains, generators, review processes, comparison items and cohorts differ.
- None of the five sources validates an LLM judge for Business Gamification content, Connections
  groups, crossword clues or this repository's exact rubrics. Local human calibration is therefore
  part of the method, not an optional final check.
- No source establishes a universal sample size or release threshold for this use case. Those values
  should be chosen from the cost of false acceptance versus false rejection and pre-specified before
  the held-out run.
- “Difficulty” remains an observed learner-item relationship. Expert or AI judgments may describe
  intended cognitive demand, but the project must keep those labels separate from empirical facility
  and discrimination.

## Recommendation

Treat the eval as a bounded research project with the question: **How accurately and with what
yield cost can a source-grounded LLM reviewer reproduce human defect labels on this platform's
generated educational content, including held-out sources and seeded defects?**

Until that study passes pre-specified human-agreement and retention criteria, use AI evaluation only
to flag and prioritize candidates. Preserve the existing human publication gate. After student use,
validate any item-difficulty claims from observed responses rather than from the evaluator.
