# DSR evaluation requirements, and where a randomised contrast fits

_Compiled 31 Aug 2026_

## Question
Does Design Science Research (DSR), as a methodology, require a randomised controlled comparison to
count as a legitimate evaluation, or is a naturalistic/summative field evaluation of a deployed
artifact sufficient on its own? If a randomised contrast is available (as the project's
`experimental_arm` split is), how does it strengthen the paper, and how should the write-up keep the
artifact-evaluation question ("does the platform work / is it useful") separate from the behavioural
question ("does time pressure change engagement")? What do classroom-research ethics norms require
when every student gets the tool and only a parameter varies?

## What the evidence says

### 1. DSR does not require an RCT

None of the four canonical methodology sources make a controlled experiment mandatory.

Hevner, March, Park & Ram (2004) set seven guidelines for IS design science, of which Guideline 3
("Design Evaluation") requires only that the artifact be "rigorously demonstrated via well-executed
evaluation methods," and their own summary table of evaluation methods lists observational
(case study, field study), analytical, experimental, testing, and descriptive methods side by side,
with no ranking that privileges experiments over the others (Hevner, March, Park & Ram, 2004,
*MIS Quarterly*, 28(1), 75–105, DOI: 10.2307/25148625).

Peffers, Tuunanen, Rothenberger & Chatterjee (2007) fold evaluation into step 5 of their six-step
DSRM process model and describe it as observing and measuring "how well the artifact supports a
solution to the problem," using "any appropriate empirical evidence or logical proof," explicitly
naming case studies, simulations, and field studies as valid alongside experiments (Peffers,
Tuunanen, Rothenberger & Chatterjee, 2007, *Journal of Management Information Systems*, 24(3),
45–77, DOI: 10.2753/MIS0742-1222240302).

Gregor & Hevner (2013) place most published DSR work — in their own survey of exemplar papers, 10 of
13 — in the "Improvement" quadrant of their problem/solution-maturity framework (existing, known
problem; new or improved solution), and treat field deployment and demonstrated utility, not
controlled experimentation, as the standard evidentiary bar for that quadrant (Gregor & Hevner, 2013,
"Positioning and Presenting Design Science Research for Maximum Impact," *MIS Quarterly*, 37(2),
337–355, DOI: 10.25300/MISQ/2013/37.2.01).

Venable, Pries-Heje & Baskerville's FEDS is the most direct answer. It frames evaluation choice along
two independent axes — **functional purpose** (formative: improve the artifact while building it, vs.
summative: judge the finished artifact) and **paradigm** (artificial: lab/simulated setting, vs.
naturalistic: real users, real tasks, real environment) — and proposes four named strategies chosen
by *where the project's biggest risk sits*, not by a fixed rigor hierarchy: **Quick & Simple** (low
risk, minimal formative testing), **Human Risk & Effectiveness** (risk is social/adoption-related —
start artificial-formative, move quickly to naturalistic-formative, and finish naturalistic-summative
in the field), **Technical Risk & Efficacy** (risk is technical — stay artificial longer before any
naturalistic test), and **Purely Technical Artefact** (little need for naturalistic evaluation at
all). A naturalistic, summative field evaluation is one of the four legitimate endpoints the
framework itself recommends when the deployment risk is about whether real users adopt and benefit
from the artifact — which is this project's risk profile (Venable, Pries-Heje & Baskerville, 2016,
"FEDS: A Framework for Evaluation in Design Science Research," *European Journal of Information
Systems*, 25(1), 77–89, DOI: 10.1057/ejis.2014.36).

**Bottom line: a well-executed naturalistic/summative field evaluation of the deployed platform with
~110 students is, on its own, a legitimate and expected DSR evaluation. It does not need an RCT to
count.**

### 2. What makes a field evaluation credible without an RCT

Credibility comes from being explicit about what is being demonstrated, not from imitating an
experiment. Peffers et al. (2007) frame this as matching evaluation evidence back to the stated
"objectives for a solution" from step 2 of DSRM — utility is judged against criteria the researcher
committed to before building, not post hoc. Hevner et al. (2004) similarly require the evaluation
method to fit the artifact type (a constructed IT artifact, tested via demonstrated use, is different
evidence from a design theory tested via argument). Mettler, Eurich & Winter (2014) reviewed how DSR
papers actually use experiments and found the field is heterogeneous in rigor: their review reports
that a large share of published "experiments" in DSR are quasi-experiments without controlled
scheduling or randomisation, and only a minority meet the criteria for a "true" experiment — meaning
naturalistic, non-randomised field evidence is not an outlier practice in this literature, it is close
to the norm (Mettler, Eurich & Winter, 2014, "On the Use of Experiments in Design Science Research: A
Proposition of an Evaluation Framework," *Communications of the Association for Information Systems*,
34, article 10, DOI: 10.17705/1CAIS.03410 — the specific proportions are reported secondhand via
search summaries and were not confirmed against the paper's full text; see Unverified section).

### 3. Where a randomised contrast strengthens the paper, and published precedent

Where available, a randomised element upgrades one specific evaluation cell from naturalistic-
summative-descriptive to naturalistic-summative-causal — it lets the paper claim more than
correlation for whatever it randomises, while everything else in the artifact evaluation stays
descriptive/utility-based. Two published examples combine a deployed learning artifact with a
randomised field manipulation:

- Leung, Santhanam, Kwok & Yue (2022) built gamification designs into a MOOC platform and ran a field
  experiment (n=760 students, five weeks) randomising personalised vs. generic feedback framing,
  finding effects that *depended on* learners' goal orientation rather than working uniformly —
  directly relevant precedent for reporting a heterogeneous, not universal, effect (Leung, Santhanam,
  Kwok & Yue, 2022, "Could Gamification Designs Enhance Online Learning Through Personalization?
  Lessons from a Field Experiment," *Information Systems Research*, DOI: 10.1287/isre.2022.1123).
  This is a behavioural-IS field experiment published in a top IS journal, not a paper that frames
  itself in Hevner/Peffers DSR terms — cite it as experimental-design precedent, not as a DSR
  exemplar.
- Begolli et al. (2024) combined Design-Based Implementation Research (DBIR — an education-research
  cousin of DSR, not the same lineage as Hevner/Peffers) with a pre-registered RCT (N≈360 students,
  randomised within classrooms) to co-design and then causally test a game-based fractions
  intervention, reporting gains on 10 of 12 outcome subtests (Begolli et al., 2024, "Incorporating
  Design Based Implementation Research with a Randomized Controlled Trial to Develop and Evaluate the
  Efficacy of Playful Rational Number Learning," *Contemporary Educational Psychology*, 78, 102296,
  https://www.sciencedirect.com/science/article/abs/pii/S0361476X24000419).

Neither is a canonical Hevner-style IS-DSR paper with an embedded RCT; both are the closest verified
precedent for "designed learning artifact + randomised field manipulation inside it," and should be
cited as precedent for the pattern, not as members of the same methodological school as Hevner et al.

### 4. Dual-contribution framing (synthesis, not a named literature term)

No source found names a "dual contribution" framework explicitly. The recommended structure below is
this note's synthesis of FEDS's "why" question (Venable et al., 2016) and DSRM's separated
Demonstration/Evaluation steps (Peffers et al., 2007), not a citation to a single paper — flag it as
such if quoted in the thesis. Practical structure: state two research questions up front and never
let them share a results subsection. RQ1 (artifact/design question — "is the platform useful, does it
sustain engagement, is the event-log data of research-usable quality") is answered by the naturalistic
summative field evaluation across all ~110 students, evaluated against the pre-stated objectives per
Peffers et al. (2007). RQ2 (behavioural question — "does the timer arm change engagement/dose") is
answered only from the subset of tiles that carry the randomised contrast (crossword, per
`AGENTS.md`), using between-arm comparison, and is reported as a secondary, embedded finding rather
than the paper's central claim — consistent with FEDS's point that the *purpose* of an evaluation
activity should be decided and named before choosing its paradigm (Venable et al., 2016). The project
's own repo already independently derived the corollary of this: Connections carries no experimental
arm and should not be used for RQ2, and crossword's net score is arm-confounded so RQ2's primary
outcome variables must be timer-independent ones (per `AGENTS.md`, "The open research question" —
this is a project constraint already recorded, not new literature).

### 5. Classroom-research ethics norms

Under the US Common Rule, research in "established or commonly accepted educational settings" that
studies "the effectiveness of or the comparison among instructional techniques, curricula, or
classroom management methods" and does not adversely affect students' opportunity to learn required
content can qualify for the exempt category at 45 CFR 46.104(d)(1) (eCFR, "45 CFR 46.104 — Exempt
research," https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-A/part-46/subpart-A/section-46.104).
This is a US federal regulation and does **not** directly govern an Indian institution — XLRI's own
ethics/IRB process, if any, needs to be checked separately (see Unverified). The shape of the norm is
still informative: research where every student receives the pedagogical tool and only a secondary
parameter (here, time allowance) is randomised is closer to routine instructional variation than to
a risk-bearing intervention, which is the profile typically treated as minimal-risk in this
literature (University of Connecticut, OVPR, "Normal Educational Practices," IRB researcher guide,
https://ovpr.uconn.edu/services/rics/irb/researcher-guide/normal-educational-practices/ — institutional
guidance page, not peer-reviewed, cited only for the shape of the norm).

## Contested / mixed findings

- Whether "naturalistic evaluation is sufficient" holds regardless of contribution type is not fully
  settled: Gregor & Hevner (2013) imply higher-novelty contributions ("Invention," immature problem
  *and* solution) invite stronger evaluation scrutiny than "Improvement" contributions, though they
  do not specify RCTs as the requirement even there.
- Mettler, Eurich & Winter (2014)'s finding that most DSR "experiments" are quasi-experimental could
  be read two ways: as reassurance that non-randomised field evaluation is normal practice, or as a
  critique of insufficient rigor in the field — the paper's own framing (proposing guidelines to
  improve experimental practice) leans toward the latter, so it should not be cited as an endorsement
  of skipping rigor, only as evidence that an RCT is not the field's actual norm.

## Gaps this project could address

- A DSR platform with a genuine randomised, one-shot, per-student between-arm contrast embedded in a
  naturalistic field deployment (rather than a lab-recruited sample) is close to what Leung et al.
  (2022) and Begolli et al. (2024) did, but in a management-education, not MOOC or K-12, setting —
  worth naming explicitly as the gap the dual-contribution framing fills.

## Unverified / needs checking

- The specific proportions attributed to Mettler, Eurich & Winter (2014) ("~46% quasi-experiments,
  ~10% true experiments" among reviewed DSR papers) were returned by search-result summarisation
  tools across two independent queries but were not confirmed by reading the paper's full text
  directly (fetch attempts were blocked). Verify against the primary PDF before citing the numbers.
- XLRI's own ethics/human-subjects review requirement for this pilot was not researched here — only
  US Common Rule and one US university's guidance page were checked, and neither binds an Indian
  institution. Confirm XLRI's actual policy (or Prof. Singh's guidance on whether one is required)
  before relying on any "minimal risk" framing in the thesis.
- Direct verbatim quotations from FEDS (Venable et al., 2016) on the four named strategies were
  reconstructed from search-engine summaries of the paper, not from a directly fetched full text
  (fetch attempts to tandfonline and ResearchGate were blocked, HTTP 403). The strategy names and
  their risk-based logic are corroborated across two independent search queries, but page-level
  quotes should be re-verified against the PDF/library copy before block-quoting in the thesis.

## Sources

1. Hevner, A. R., March, S. T., Park, J., & Ram, S. (2004). Design Science in Information Systems
   Research. *MIS Quarterly*, 28(1), 75–105. DOI: 10.2307/25148625
2. Peffers, K., Tuunanen, T., Rothenberger, M. A., & Chatterjee, S. (2007). A Design Science Research
   Methodology for Information Systems Research. *Journal of Management Information Systems*, 24(3),
   45–77. DOI: 10.2753/MIS0742-1222240302
3. Gregor, S., & Hevner, A. R. (2013). Positioning and Presenting Design Science Research for Maximum
   Impact. *MIS Quarterly*, 37(2), 337–355. DOI: 10.25300/MISQ/2013/37.2.01
4. Venable, J., Pries-Heje, J., & Baskerville, R. (2016). FEDS: A Framework for Evaluation in Design
   Science Research. *European Journal of Information Systems*, 25(1), 77–89.
   DOI: 10.1057/ejis.2014.36
5. Mettler, T., Eurich, M., & Winter, R. (2014). On the Use of Experiments in Design Science Research:
   A Proposition of an Evaluation Framework. *Communications of the Association for Information
   Systems*, 34, article 10. DOI: 10.17705/1CAIS.03410
6. Leung, T. K. H., Santhanam, R., Kwok, R. C. W., & Yue, W. T. (2022). Could Gamification Designs
   Enhance Online Learning Through Personalization? Lessons from a Field Experiment. *Information
   Systems Research*. DOI: 10.1287/isre.2022.1123
7. Begolli, K. N., et al. (2024). Incorporating Design Based Implementation Research with a
   Randomized Controlled Trial to Develop and Evaluate the Efficacy of Playful Rational Number
   Learning. *Contemporary Educational Psychology*, 78, 102296.
   https://www.sciencedirect.com/science/article/abs/pii/S0361476X24000419
8. eCFR. 45 CFR 46.104 — Exempt research (Common Rule, exemption category for normal educational
   practices, §46.104(d)(1)).
   https://www.ecfr.gov/current/title-45/subtitle-A/subchapter-A/part-46/subpart-A/section-46.104
9. University of Connecticut, Office of the Vice President for Research. Normal Educational
   Practices (IRB researcher guide). Institutional guidance, not peer-reviewed.
   https://ovpr.uconn.edu/services/rics/irb/researcher-guide/normal-educational-practices/
