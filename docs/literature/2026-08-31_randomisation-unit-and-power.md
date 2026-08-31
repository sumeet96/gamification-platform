# Randomisation unit and statistical power for the time-dose contrast

_Compiled 31 Aug 2026_

## Question

For the pilot (~110 postgraduate students, one elective course, XLRI Jamshedpur, mid-Sept 2026, ~20
sessions, dense per-question event logging, individual random assignment to a 1x vs 2x countdown
timer already implemented at signup): (1) should randomisation be individual or by section/class,
given contamination risk between students who share a classroom but get individually-assigned
software; (2) what effect sizes can n=110 (~55/arm) actually detect for a between-subjects test-score
comparison, and how does that compare with power from repeated within-student measures via
mixed-effects models; (3) what does the literature say about differential attrition when arms differ
in how pleasant the experience is, and why a dose contrast (both arms active) is safer than
treatment-vs-nothing; (4) why a single-group pre/post design cannot attribute change to the
intervention, and what exists on constructing equivalent pre/post forms.

## What the evidence says

### 1. Unit of randomisation

Cluster (e.g., section-level) randomisation exists to prevent contamination — the risk that a
technology or treatment "leaks" between conditions when participants who received it interact with
those who did not (Rhoads, 2011, *Educational Evaluation and Policy Analysis* / *Journal of
Educational and Behavioral Statistics*, "The Implications of 'Contamination' for Experimental Design
in Education," https://journals.sagepub.com/doi/10.3102/1076998610379133). But Rhoads' own analysis,
built on simulation, found individually-randomized designs can tolerate a **surprisingly large**
amount of contamination — power stayed above the cluster-randomized design's even when contamination
shrank the true effect by 10-60% — because cluster designs pay an efficiency penalty (the design
effect, `1 + (m-1)ρ`, where m is cluster size and ρ the intraclass correlation) that individual
randomization avoids entirely (Rhoads, 2011). For our design specifically, the channel for
contamination is narrow: the manipulation is a *countdown timer duration on a personal login*, not a
shared physical resource, teaching method, or information good that one student could visibly hand to
another. Verbal comparison of scores between classmates is possible but is a much weaker contamination
channel than, e.g., sharing worksheets or a teacher varying pacing by cohort — exactly the kind of
contamination Rhoads models as a *reduction* in the group-mean difference, not an elimination of it.

Even where cluster randomization is chosen, the literature is explicit that a **small number of
clusters is close to unusable**. Cluster-randomized power depends on the number of independent
clusters, not students, and each additional student inside an existing cluster buys far less power
than an additional cluster (Hedges & Hedberg, 2007, "Intraclass Correlation Values for Planning
Group-Randomized Trials in Education," *Educational Evaluation and Policy Analysis*, 29(1), 60-87,
https://doi.org/10.3102/0162373707299706; median school-level ICC ≈ 0.03-0.22 depending on outcome
and grade). Bloom, Richburg-Hayes & Black (2007, *Educational Evaluation and Policy Analysis*, 29(1),
30-59, https://doi.org/10.3102/0162373707299550) model precision for school-randomized trials and
show that with only a handful of clusters per arm, power is poor regardless of the number of students
per cluster, and remains sensitive to ICC misspecification (a search-summary source on CRT design
notes power falling from a nominal 80% to ~71% with only 5 clusters/arm even under modest ICC
misspecification). **A single elective course with, at most, 2-4 sections gives 1-2 clusters per arm
— an order of magnitude below any threshold in this literature for a viable cluster design**; 30
clusters per arm is the benchmark cited for detecting small effects (search-result summary of
Bloom-family guidance; not independently verified against the primary text — see Unverified). Given
one course, cluster randomization is not a live option here regardless of contamination concerns; the
real choice is individual randomization (current implementation) vs. no random assignment at all.

### 2. Power at n=110 (~55/arm) vs. repeated-measures power

For a two-independent-groups comparison (independent-samples t-test, α=.05 two-tailed, 80% power),
the standard formula (`n per group = 2(z_{α/2}+z_β)²/d²`, following Cohen's conventions) gives a
minimum detectable effect of **d ≈ 0.53-0.54** at n=55/arm — i.e., the study is close to the boundary
of Cohen's "medium" effect (d=0.5) and well short of "large" (d=0.8) (Cohen, 1988, *Statistical Power
Analysis for the Behavioral Sciences*, 2nd ed.; conventions summarized at
https://bpb-us-w2.wpmucdn.com/sites.gsu.edu/dist/2/9558/files/2023/03/Cohen-on-small-medium-and-large-effect-sizes.pdf).
This is an optimistic ceiling: it assumes no covariate adjustment, no measurement noise beyond
sampling error, and 100% retention — none of which will hold in a live pilot.

Set against this ceiling, published gamification-on-learning meta-analyses give genuinely mixed
effect-size estimates, which matters directly for whether 55/arm is adequate:
- Sailer & Homner (2020, *Educational Psychology Review*, 32(1), 77-112) found gamification's effect
  on **cognitive** learning outcomes was g=0.49 (95% CI [0.30, 0.69], k=19 studies) — *below* our
  minimum detectable effect, meaning a between-subjects design at this n would likely fail to detect
  an effect of the size the field's own meta-analysis reports as typical.
- Kim & Castelli (2021) reported d=0.48 for behavioral outcomes (cited via search summary; primary
  source not independently opened — see Unverified).
- Other meta-analyses report much larger pooled effects — d=1.12 (Gyedu, Partey, Boafo & Agbo, 2026,
  *SAGE Open*, https://journals.sagepub.com/doi/10.1177/21582440261421375, k=22 studies) and d=0.862
  in another synthesis (search-result summary; primary source not independently verified) — but these
  coexist with a **medium** pooled estimate of d=0.566 across 182 effect sizes / 37 RCTs in a more
  recent, larger synthesis (search-summary citation, exact reference not independently confirmed —
  see Unverified), and with reported heterogeneity so large (I²≈99% in one synthesis) that a single
  point estimate is not a reliable planning number.

**Honest read: at 55/arm, the pilot is underpowered for a between-subjects test-score comparison
unless the true dose effect is large (d≥0.53), and several credible meta-analytic estimates put the
typical gamification-on-learning effect at or below that threshold.** This is compounded by the fact
that meta-analytic means are themselves inflated relative to what a single new study will find
(publication bias, researcher-degrees-of-freedom in the underlying primary studies), so treating
d≈0.5-0.6 as a safe planning assumption is optimistic, not conservative.

The dense per-question event log changes this materially. Repeated within-student measurement lets a
mixed-effects/multilevel model separate within-student (question-to-question) variance from
between-student variance and estimate a condition effect using every observation, not one summary
score per student — which is the reasoning behind why repeated-measures/longitudinal designs are
systematically more powerful than a single cross-sectional comparison of the same total sample
(Raudenbush & Liu, 2001, "Effects of Study Duration, Frequency of Observation, and Sample Size on
Power in Studies of Group Differences in Polynomial Change," *Psychological Methods*, 6(4), 387-401,
PubMed 11778679). Raudenbush & Liu's specific finding is about growth-curve (rate-of-change) power,
not a general "more observations = proportionally more power" claim — extending it to a per-question
correctness/accuracy model (not a linear trend over sessions) is an inference this project would be
making, not a result the paper directly establishes, and should be stated as such. The realistic gain
from ~20 sessions × multiple questions/session per student is real but should be described
qualitatively ("substantially more powerful than the single between-subjects comparison") rather than
with a specific number, since no source here computes the power of *this* design's likelihood model.

### 3. Contamination and differential attrition

Differential attrition — dropout rates that differ systematically by arm — is a well-established
threat to internal validity distinct from contamination: if students who dislike the tight-timer
condition disengage or drop out of it disproportionately, the remaining tight-timer sample is
selected (more resilient, more motivated) and no longer comparable to the generous-timer sample,
biasing the estimated effect regardless of the randomization's validity at baseline (general framing;
see e.g. summary discussion at Statistics By Jim / Scribbr, non-peer-reviewed explainers — the
underlying concept traces to Campbell & Stanley, 1963, below). Ed-tech and mobile-health interventions
report attrition rates from roughly 9.6% up to 50-84% depending on intervention type (search-result
summary citing app-based intervention studies; specific primary sources not independently opened —
see Unverified), so this is not a hypothetical risk for a voluntary or partially-voluntary gamified
platform.

The mechanism specifically relevant to us: **a treatment-vs-nothing (active vs. no-timer or
no-platform) design confounds "did the intervention work" with "did students bother to use it,"**
because the control condition offers nothing to hold attention. A dose contrast, where every student
gets the platform and a timer and only the *duration* differs, keeps both arms active and
approximately equally engaging by construction, which should reduce (not eliminate) differential
attrition relative to a null-control design — this is the standard rationale for active-control
designs in behavior-change literature (general principle, not a single specific citation verified
for this exact claim — see Unverified). It does not remove the risk: if the tight-timer condition is
reliably more stressful, its completion/attrition rate could still differ from the generous arm, and
the platform's event log (session-level engagement metrics, not just correctness) should be checked
for differential dropout by arm before any score comparison is trusted.

### 4. Pre/post design threats and equivalent form construction

A single-group pre/post design (measure, apply intervention, measure again, no comparison group)
cannot attribute the observed change to the intervention because at least three alternative
explanations are left uncontrolled: **history** (events coinciding with the course, e.g., other
coursework or exam pressure changing student behavior), **maturation** (students simply getting more
skilled/experienced over a term regardless of the platform), and **testing** (taking the pre-test
itself changes performance on the post-test, independent of any intervention) — this is the classic
threats-to-internal-validity framework (Campbell & Stanley, 1963, *Experimental and Quasi-Experimental
Designs for Research*; eight threats to internal validity including history, maturation, and testing,
widely cited as the foundational source for this typology in education research — summary sources
confirm the content; the primary 1963 text itself was not directly opened in this search — see
Unverified). Because our contrast is dose-vs-dose (both arms get the platform, over the same term,
same course events), a between-arm comparison — even if underpowered per §2 — is structurally immune
to history and maturation in a way a single-group pre/post design is not, since both threats apply
equally to both arms and cancel in the group difference. This is an argument for keeping the
between-arm contrast as the primary analysis rather than falling back to single-group pre/post if
power looks weak.

On constructing equivalent pre/post forms specifically: parallel-forms guidance recommends matching
test blueprint (content coverage, item difficulty distribution) across forms and, where feasible,
piloting both forms to confirm empirical equivalence rather than assuming face-validity equivalence is
sufficient (general parallel-forms-reliability guidance; Suzuki & Koizumi, 2021, "Using equivalent
test forms in SLA pretest-posttest research design," in Winke & Brunfaut, Eds., *The Routledge
Handbook of Second Language Acquisition and Language Testing*, pp. 456-466 — a domain-adjacent but not
directly on-topic source, applied here by analogy; the platform's own empirical item-difficulty
calibration work, `docs/experiments/2026-08-02_term-item-calibration.md`, is the more directly
relevant internal precedent and should be the primary basis for form equivalence in this project,
not this citation).

## Contested / mixed findings

- Individually-randomized designs can tolerate substantial contamination before losing their power
  advantage over cluster designs (Rhoads, 2011), but Rhoads' result is a simulation-based general
  claim, not evidence specific to software-timer manipulations — no source found here directly studies
  contamination in an individually-randomized ed-tech timer/dose manipulation.
- Meta-analytic effect sizes for gamification-on-learning range from d≈0.25 (behavioral outcomes,
  Sailer & Homner, 2020) through d≈0.5-0.6 (several syntheses) up to d≈0.86-1.12 (other syntheses),
  with very high reported heterogeneity (I²≈99% in one case). No single number in this literature is
  a safe planning assumption for this pilot; the range straddles our detection threshold (d≈0.53) on
  both sides.

## Gaps this project could address

- No source found here studies contamination specifically for an **individually-randomized digital
  dose manipulation within a single physical classroom cohort** (as opposed to cluster-level
  interventions or fully remote individual randomization). The pilot's engagement-by-arm log data
  (if checked for anomalies consistent with score comparison between classmates) would be a genuine,
  if incidental, data point on this question.
- The power benefit of dense per-question longitudinal logging over a single between-subjects
  comparison is argued qualitatively here (§2) from a growth-curve power paper (Raudenbush & Liu,
  2001) that does not directly model item-level binary-correctness data. A pre-registered power
  calculation for the specific mixed-effects model this project will run (e.g., via simulation) would
  close this gap and should be done before or alongside data collection, not left to the eventual
  analysis stage.

## Unverified / needs checking

- Kim & Castelli (2021) meta-analysis (d=0.48, behavioral outcomes) — citation and figure taken from
  a search-result summary, not the primary source. Verify full citation, venue, and exact effect size
  before use.
- The d=0.566 / 182 effect sizes / 37 RCTs gamified-learning synthesis, and the d=0.862 synthesis —
  both taken from search-result summaries without opening the primary papers. Author names, exact
  venue, and year were not confirmed; do not cite these numbers in the paper without pulling the
  primary source.
- "30 clusters per arm needed to detect small effects" and "5 clusters/arm → power falls to ~71%
  under ICC misspecification" — both taken from secondary search summaries of Bloom-family / MDRC
  cluster-trial guidance, not the primary Bloom, Richburg-Hayes & Black (2007) text itself. The
  qualitative conclusion (a handful of clusters is far too few) is robust across sources found, but
  the specific numbers should be checked against the primary paper before quoting them in the
  methods section.
- Campbell & Stanley (1963) — the eight/twelve-threat typology and the history/maturation/testing
  content is confirmed across multiple secondary academic sources, but the 1963 monograph itself was
  not directly opened in this search; page-level quotations should not be attributed without checking
  the primary text (Cook & Campbell, 1979 is the commonly cited follow-up extending the same
  typology and may be easier to source directly).
- Ed-tech attrition rate ranges (9.6%-84%) — taken from a search summary referencing app-based/mobile
  health intervention studies, not independently opened; treat as illustrative of the *range* rather
  than as a specific verified statistic for citation.
- "Active-control (dose contrast) designs reduce differential attrition relative to no-treatment
  control" is stated as general methodological reasoning in this note; no single peer-reviewed source
  specific to this exact claim was verified in this search. It should be framed in the paper as design
  logic, not as an empirically established finding, unless a direct citation is later found.

## Sources

1. Rhoads, C. H. (2011). The Implications of "Contamination" for Experimental Design in Education.
   *Journal of Educational and Behavioral Statistics* / cited via *Educational Evaluation and Policy
   Analysis*. https://journals.sagepub.com/doi/10.3102/1076998610379133
2. Hedges, L. V., & Hedberg, E. C. (2007). Intraclass Correlation Values for Planning
   Group-Randomized Trials in Education. *Educational Evaluation and Policy Analysis*, 29(1), 60-87.
   https://doi.org/10.3102/0162373707299706
3. Bloom, H. S., Richburg-Hayes, L., & Black, A. R. (2007). Using Covariates to Improve Precision for
   Studies That Randomize Schools to Evaluate Educational Interventions. *Educational Evaluation and
   Policy Analysis*, 29(1), 30-59. https://doi.org/10.3102/0162373707299550
4. Cohen, J. (1988). *Statistical Power Analysis for the Behavioral Sciences* (2nd ed.). Lawrence
   Erlbaum Associates. Conventions summarized at
   https://bpb-us-w2.wpmucdn.com/sites.gsu.edu/dist/2/9558/files/2023/03/Cohen-on-small-medium-and-large-effect-sizes.pdf
5. Sailer, M., & Homner, L. (2020). The Gamification of Learning: A Meta-Analysis. *Educational
   Psychology Review*, 32(1), 77-112. https://eric.ed.gov/?id=EJ1245270
6. Gyedu, F. O., Partey, P. A., Boafo, F. A., & Agbo, D. D. (2026). Gamification Effect: Enhancing
   Student Learning Outcomes in Higher Education: A Meta-Analysis and Policy Implications. *SAGE
   Open*. https://journals.sagepub.com/doi/10.1177/21582440261421375
7. Raudenbush, S. W., & Liu, X.-F. (2001). Effects of Study Duration, Frequency of Observation, and
   Sample Size on Power in Studies of Group Differences in Polynomial Change. *Psychological
   Methods*, 6(4), 387-401. PubMed 11778679.
8. Campbell, D. T., & Stanley, J. C. (1963). *Experimental and Quasi-Experimental Designs for
   Research*. Rand McNally. (Content confirmed via secondary academic sources; primary text not
   directly opened — see Unverified.)
9. Suzuki, Y., & Koizumi, R. (2021). Using equivalent test forms in SLA pretest-posttest research
   design. In P. Winke & T. Brunfaut (Eds.), *The Routledge Handbook of Second Language Acquisition
   and Language Testing* (pp. 456-466). Routledge.
   https://www.researchgate.net/publication/370127574_Using_equivalent_test_forms_in_SLA_pretest-posttest_research_design
10. Kim, S., & Castelli, D. M. (2021). Effects of Gamified Interventions on Student Behavioral Change
    (d=0.48). Citation unverified — see Unverified section.
