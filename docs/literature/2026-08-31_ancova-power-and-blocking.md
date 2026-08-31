# ANCOVA power gains from pretest covariates, and blocked randomisation within sections

_Compiled 31 Aug 2026_

## Question

Given the pilot as designed (110 postgraduate management students, one elective, two sections of
~55, individual random assignment already implemented, a rejected crossover design, and a
posttest-only two-group minimum detectable effect of d≈0.53 at 55/arm): (1) how much does using the
pretest as an ANCOVA covariate reduce the minimum detectable effect at n=55/arm, for realistic
pretest-posttest correlations (r=0.5-0.8), and why is ANCOVA preferred over gain/change scores and
repeated-measures ANOVA in a randomised design; (2) what does blocking/stratifying individual
randomisation by section buy, and how does it differ from cluster randomisation; (3) how much
precision do baseline covariates typically add in education RCTs generally; (4) how to build
equivalent pretest/posttest forms so the covariate is valid and the outcome is comparable.

## What the evidence says

### 1. ANCOVA with a pretest covariate: the (1-r²) result and the MDE numbers

In a randomised pretest-posttest design, adding the pretest as a covariate in ANCOVA reduces the
residual (error) variance of the treatment-effect estimate by a factor of approximately **(1-r²)**,
where r is the correlation between pretest and posttest scores — this is the standard result behind
sample-size and power formulas for covariate-adjusted RCTs (Frison & Pocock, 1992, *Statistics in
Medicine*, 11(13), 1685-1704, https://doi.org/10.1002/sim.4780111304; Vickers & Altman, 2001,
"Statistics Notes: Analysing controlled trials with baseline and follow up measurements," *BMJ*,
323(7321), 1123-1124, https://doi.org/10.1136/bmj.323.7321.1123). Frison & Pocock give a concrete
anchor: at a baseline-to-follow-up correlation of r≈0.70 (their reported typical figure for
repeated clinical measures), using ANCOVA instead of comparing post-treatment means alone lets the
required sample size be **roughly halved** for the same power (Frison & Pocock, 1992). This matches
the algebra exactly: 1-0.70² = 0.51 ≈ 0.5.

Because the standard error of the treatment effect scales with √(1-r²), the minimum detectable
effect (MDE) at a fixed n scales by the same factor. Starting from the posttest-only ceiling given
for this pilot — d≈0.534 at n=55/arm, α=.05 two-tailed, 80% power (Cohen's z-approximation,
`n=2(z_{α/2}+z_β)²/d²`, consistent with the calculation already in
`docs/literature/2026-08-31_randomisation-unit-and-power.md`) — the ANCOVA-adjusted MDE at the same
n=55/arm is:

| r (pretest-posttest correlation) | 1-r² | MDE (ANCOVA, d) | vs posttest-only ceiling (d≈0.53) |
|---|---|---|---|
| 0.5 | 0.75 | **≈0.46** | 14% smaller detectable effect |
| 0.6 | 0.64 | **≈0.43** | 20% smaller |
| 0.7 | 0.51 | **≈0.38** | 29% smaller |
| 0.8 | 0.36 | **≈0.32** | 40% smaller |

These are z-approximation numbers ignoring the one degree of freedom spent on the covariate
(negligible at n≈110) and assuming the true pretest-posttest correlation is close to the assumed
value at the design stage — a real risk, since r is not known until data exist (Vickers & Altman,
2001, make this same caution explicit). **Even a modest r=0.5 moves the design from "detects only
d≥0.53" to "detects d≥0.46," and if the pretest correlates as strongly with the posttest as is
typical for a knowledge test taken twice on similar content (r=0.6-0.8 is a plausible range for a
within-course, within-term retest), the pilot moves into the range where several published
gamification-on-learning meta-analytic point estimates (g≈0.49, Sailer & Homner, 2020) become
detectable, which they are not under the posttest-only design.**

**Why ANCOVA over gain/change scores.** Analysing the difference (posttest − pretest) as the
outcome is mathematically a restricted, less flexible special case of ANCOVA (it forces the
regression coefficient on the pretest to equal exactly 1, rather than estimating it from the data),
and in a genuinely randomised design ANCOVA is unbiased and has **equal or greater power** than the
change-score analysis, with the two only diverging meaningfully when treatment assignment is not
random or measurement error is large — the "Lord's paradox" scenario (Van Breukelen, 2006, "ANCOVA
versus change from baseline: more power in randomized studies, more bias in nonrandomized studies,"
*Journal of Clinical Epidemiology*, 59(9), 920-925, https://doi.org/10.1016/j.jclinepi.2006.02.007).
Van Breukelen's own summary is unambiguous for this project's case: **"ANCOVA remains the optimum
statistical method for the analysis of continuous outcomes in RCTs, in terms of bias, precision and
statistical power"** when assignment is randomised (Van Breukelen, 2006).

**Why ANCOVA over repeated-measures ANOVA.** A repeated-measures (time × group interaction) ANOVA
uses the pretest as a second observation of the same outcome rather than as a covariate; this is
less efficient than ANCOVA whenever the pretest-posttest correlation exceeds roughly 0.4, because
ANCOVA optimally weights the covariate by its actual regression relationship to the outcome instead
of assuming a fixed 1:1 relationship as repeated-measures ANOVA effectively does (Van Breukelen,
2006, summarised finding — see Unverified for the exact threshold value, which was obtained from a
search summary of the paper rather than the primary text directly).

### 2. Blocking / stratifying individual randomisation by section

Randomising **individual students within each of the two sections** (i.e., stratifying the random
assignment so each section gets its own balanced 1:1 split, rather than assigning whole sections to
arms) is fundamentally different from cluster (section-level) randomisation. The unit of assignment
remains the individual student, so there is **no design effect** — `1 + (m-1)ρ`, the variance
inflation from correlated outcomes within a cluster that cluster-randomised designs must pay — and
the analysis does not need to be scaled down to an effective sample size of a handful of clusters
(the design-effect logic and its penalty for cluster designs is covered in
`docs/literature/2026-08-31_randomisation-unit-and-power.md` §1, citing Hedges & Hedberg, 2007, and
Rhoads, 2011).

Stratified/blocked randomisation guarantees near-exact balance across sections on arm assignment
(e.g., ~27-28 per arm within each section rather than relying on chance to avoid a lopsided split),
which is standard practice for controlling a known prognostic factor at the design stage (Kernan,
Viscoli, Makuch, Brass & Horwitz, 1999, "Stratified Randomization for Clinical Trials," *Journal of
Clinical Epidemiology*, 52(1), 19-26, https://doi.org/10.1016/S0895-4356(98)00138-3). Section can
plausibly matter here — different instructors' pacing, different class energy, or scheduling
(morning vs. afternoon section) could shift baseline engagement or scores — so stratifying removes
that source of imbalance by construction rather than hoping simple randomisation absorbs it by
chance at n=110.

**Analysis must match the design to realise the benefit.** If students are stratified by section at
randomisation but section is dropped from the analysis model, the treatment-effect point estimate
remains unbiased but the analysis is **needlessly conservative** — it fails to remove the
between-section variance component from the residual, forfeiting some of the precision gain the
blocking bought. Kahan & Morris (2012) document this as a common practical error: in a review of
trials using stratified or minimised randomisation, most did not adjust for the stratification
factor in the primary analysis, which is valid but inefficient (Kahan & Morris, 2012, "Improper
analysis of trials randomised using stratified blocks or minimisation," *Statistics in Medicine*,
31(4), 328-340, https://doi.org/10.1002/sim.4431). For this project, section should therefore enter
the ANCOVA model as a fixed effect (or a covariate/block term) alongside the pretest score and the
arm indicator, not be omitted after having been used to stratify assignment.

### 3. General precision gains from covariates in education RCTs

Beyond the individual-level (1-r²) result in §1, cluster/school-randomised education-trial guidance
from Bloom, Richburg-Hayes & Black (2007) quantifies the same logic at the cluster level: adding a
pretest covariate reduced the number of randomized schools needed for a given precision target to
**roughly half for elementary schools, one-fifth for middle schools, and one-tenth for high
schools**, reflecting that pretest-posttest correlation (and hence covariate R²) tends to be
stronger in older cohorts on more stable achievement measures (Bloom, Richburg-Hayes & Black, 2007,
*Educational Evaluation and Policy Analysis*, 29(1), 30-59,
https://doi.org/10.3102/0162373707299550). While this project is individually randomised, not
school-randomised, the underlying mechanism — stronger covariate R² buys larger precision gains — is
the same one driving the individual-level numbers in the table above. The MDES framework in Dong &
Maynard's PowerUp! tool formalises this for individual random-assignment designs directly, with the
covariate's R² entering the standard-error formula as a (1-R²) multiplier structurally identical to
the (1-r²) term used above (Dong, N., & Maynard, R., 2013, "PowerUp!: A Tool for Calculating Minimum
Detectable Effect Sizes and Minimum Required Sample Sizes for Experimental and Quasi-Experimental
Design Studies," *Journal of Research on Educational Effectiveness*, 6(1), 24-67,
https://doi.org/10.1080/19345747.2012.673143).

### 4. Constructing equivalent pretest/posttest forms

For the pretest covariate to be valid (measuring the same underlying construct as the posttest,
without itself contaminating the outcome) and for the posttest to be a fair comparison across arms,
parallel-forms guidance recommends: (a) matching a test **blueprint** — content coverage and
cognitive-level proportions — identically across forms; (b) matching the **item difficulty
distribution** empirically, not just by face judgment, ideally via prior calibration or IRT/item
statistics; and (c) **counterbalancing** which form is used as pretest vs. posttest across students
(or randomising form-order) so that any residual form-difficulty difference does not systematically
advantage one measurement occasion, which would otherwise be confounded with the testing/practice
effect (taking a test once changes performance on a second attempt, independent of any
intervention) (Suzuki, Y., & Koizumi, R., 2021, "Using equivalent test forms in SLA
pretest-posttest research design," in Winke & Brunfaut, Eds., *The Routledge Handbook of Second
Language Acquisition and Language Testing*, pp. 456-466, Routledge — a domain-adjacent source
applied here by analogy, as already flagged in the sister note). This project's own empirical
item-difficulty calibration work (`docs/experiments/2026-08-02_term-item-calibration.md`) is a more
directly relevant internal precedent for building the pretest/posttest item pool than any external
SLA-testing citation, and should be the primary basis for form construction.

## Contested / mixed findings

- The exact correlation threshold above which ANCOVA outperforms repeated-measures ANOVA (~r>0.4,
  Van Breukelen 2006) was obtained from a search-result summary of the paper, not verified against
  the primary text's own stated threshold — treat as approximately right, not exact, until checked.
- Frison & Pocock's r≈0.7 "halves the sample size" figure is for repeated clinical (continuous,
  often physiological) measures; whether a knowledge-test pretest-posttest correlation in this
  course will actually reach 0.7 is unknown until pilot data exist — r could plausibly be lower
  (0.4-0.6) if the intervention itself changes what is being measured, or if the pretest is taken
  before much of the course content has been covered.

## Gaps this project could address

- No source found here computes r or R² empirically for *this* course's own pretest-posttest pair;
  the actual precision gain will only be known once pilot pretest data exist. A pilot-stage
  correlation check (even from a handful of pre-collected data points, or from the item-difficulty
  calibration dataset already referenced) would let the team move from the illustrative r=0.5-0.8
  table above to a single defensible planning number before the pretest is finalised.
- The (1-r²) formula assumes homogeneity of the pretest-outcome regression slope across arms; this
  project could report a slope-homogeneity check as a design-validity step, which the general
  ANCOVA literature recommends but which none of the sources here quantify for an education-RCT
  context specifically.

## Unverified / needs checking

- Van Breukelen (2006)'s exact stated correlation threshold (~0.4) for ANCOVA's power advantage over
  repeated-measures ANOVA — sourced from a search-engine summary of the paper's abstract/findings,
  not the primary PDF (paywalled; not opened in this search). Verify the precise wording and
  threshold before quoting a specific number in the methods section.
- Frison & Pocock (1992)'s reported typical correlation figures (pre≈0.7, post≈0.7, mix≈0.5 for
  repeated clinical measures) — taken from a search summary, not the primary paper (also not opened
  directly; paywalled). The r≈0.7→halved-sample-size figure is used above because it is internally
  consistent with the (1-r²) algebra, which increases confidence, but the primary source itself was
  not read.
- Bloom, Richburg-Hayes & Black (2007)'s "half/one-fifth/one-tenth" school-count reduction figures —
  taken from a search-result summary of the abstract; the primary paper is open-access
  (`https://doi.org/10.3102/0162373707299550`) and should be pulled directly to confirm exact wording
  and the grade-band definitions used before citing in the methods section.

## Sources

1. Frison, L., & Pocock, S. J. (1992). Repeated measures in clinical trials: analysis using mean
   summary statistics and its implications for design. *Statistics in Medicine*, 11(13), 1685-1704.
   https://doi.org/10.1002/sim.4780111304
2. Vickers, A. J., & Altman, D. G. (2001). Statistics Notes: Analysing controlled trials with
   baseline and follow up measurements. *BMJ*, 323(7321), 1123-1124.
   https://doi.org/10.1136/bmj.323.7321.1123
3. Van Breukelen, G. J. P. (2006). ANCOVA versus change from baseline: more power in randomized
   studies, more bias in nonrandomized studies. *Journal of Clinical Epidemiology*, 59(9), 920-925.
   https://doi.org/10.1016/j.jclinepi.2006.02.007
4. Kernan, W. N., Viscoli, C. M., Makuch, R. W., Brass, L. M., & Horwitz, R. I. (1999). Stratified
   Randomization for Clinical Trials. *Journal of Clinical Epidemiology*, 52(1), 19-26.
   https://doi.org/10.1016/S0895-4356(98)00138-3
5. Kahan, B. C., & Morris, T. P. (2012). Improper analysis of trials randomised using stratified
   blocks or minimisation. *Statistics in Medicine*, 31(4), 328-340.
   https://doi.org/10.1002/sim.4431
6. Bloom, H. S., Richburg-Hayes, L., & Black, A. R. (2007). Using Covariates to Improve Precision for
   Studies That Randomize Schools to Evaluate Educational Interventions. *Educational Evaluation and
   Policy Analysis*, 29(1), 30-59. https://doi.org/10.3102/0162373707299550
7. Dong, N., & Maynard, R. (2013). PowerUp!: A Tool for Calculating Minimum Detectable Effect Sizes
   and Minimum Required Sample Sizes for Experimental and Quasi-Experimental Design Studies.
   *Journal of Research on Educational Effectiveness*, 6(1), 24-67.
   https://doi.org/10.1080/19345747.2012.673143
8. Suzuki, Y., & Koizumi, R. (2021). Using equivalent test forms in SLA pretest-posttest research
   design. In P. Winke & T. Brunfaut (Eds.), *The Routledge Handbook of Second Language Acquisition
   and Language Testing* (pp. 456-466). Routledge.
   https://www.researchgate.net/publication/370127574_Using_equivalent_test_forms_in_SLA_pretest-posttest_research_design
9. Sailer, M., & Homner, L. (2020). The Gamification of Learning: A Meta-Analysis. *Educational
   Psychology Review*, 32(1), 77-112. https://eric.ed.gov/?id=EJ1245270 (cross-referenced from
   `docs/literature/2026-08-31_randomisation-unit-and-power.md` for the g≈0.49 comparison point.)
