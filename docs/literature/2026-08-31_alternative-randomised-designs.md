# Alternative randomised designs for the primary thesis experiment

_Compiled 31 Aug 2026_

## Question

Given a fixed context — 110 postgraduate management students, one elective, two sections of ~55,
≥20 sessions in one term, pre- and post-test both administered in class, ethics approval obtainable,
a server-side manipulation variable that can vary per student/session/round, a rejected student-level
AB/BA crossover, and a rejected "artifact-evaluation-first" framing (the randomised experiment must
be primary) — what do (1) Solomon four-group, (2) randomised block/stratified, (3) dose-response with
≥3 arms, (4) individual-level waitlist/delayed-start, (5) SMART, and (6) randomised encouragement
designs each buy, what do they cost, and which two are the strongest fit?

## What the evidence says

### 1. Solomon four-group design
Solomon (1949) added two posttest-only groups to the standard pretest-posttest control design
specifically to separate the treatment effect from **pretest sensitisation** — the possibility that
taking the pretest itself changes how participants respond to the treatment or the posttest, so that
the pretest-posttest control group's effect estimate is contaminated by an effect of testing, not
just of treatment (Solomon, 1949, discussed in Braver & Braver, 1988, *Psychological Bulletin*,
104(1), 150–154; Wikipedia summary of the design's four-cell structure: two groups pretested then
treated/untreated, two groups untreated by pretest then treated/untreated,
https://en.wikipedia.org/wiki/Solomon_four-group_design). Where a simple pretest-posttest control
design cannot distinguish "the treatment worked" from "the treatment only worked because students had
just been sensitised by the pretest," the four-group design can, by comparing the two posttest-only
cells against the two pretested cells. Braver & Braver (1988) proposed a meta-analytic combination of
the treatment effect estimated within the pretested pair and within the posttest-only pair as the
single most powerful analysis, arguing customary 2×2 ANOVA treatments under-use the data; Sawilowsky &
Markman (1990, *Perceptual and Motor Skills*, 71(1), 177) is a direct follow-up examining the power of
that meta-analytic approach specifically (title and journal found in search results; not independently
opened — see Unverified).

**Cost at n=110**: the design needs four cells, not two. Splitting 110 four ways gives ~27–28 per
cell — below the ~55/arm already identified elsewhere in this project's literature as marginal for a
between-subjects score comparison (a two-group test at 55/arm has a minimum detectable effect of
d≈0.53 at 80% power; see `2026-08-31_randomisation-unit-and-power.md`). Halving each arm again roughly
doubles the minimum detectable effect for any single-cell contrast, pushing routine detection out of
reach for anything but a large effect, unless Braver & Braver's pooled meta-analytic estimator (which
uses all four cells) is used rather than a naive cell-by-cell comparison. The two natural sections of
~55 map cleanly onto "pretested" vs "posttest-only," which is operationally convenient, but the
sensitisation question itself is a secondary methodological check, not the paper's substantive
question about the gamification manipulation — so this design spends half the sample on a nuisance
parameter (pretest sensitisation) rather than on power for the treatment contrast itself.

### 2. Randomised block / stratified designs
Blocking assigns treatment at random *within* strata defined by a baseline variable (e.g., pretest
score or prior GPA) rather than across the whole sample, which removes the blocking variable's
variance from the residual error term and increases precision when that variable is prognostic of the
outcome (general randomised-block-design exposition: Statistics By Jim,
https://statisticsbyjim.com/basics/randomized-block-design/; formal treatment of stratified/
covariate-adaptive randomisation as reducing imbalance and improving efficiency relative to simple
randomisation is summarised in recent methodological work,
https://arxiv.org/pdf/2405.03910). In education RCTs specifically, Bloom, Richburg-Hayes & Black
(2007, *Educational Evaluation and Policy Analysis*, 29(1), 30–59,
https://doi.org/10.3102/0162373707299550) show that incorporating a pretest — whether via blocking,
stratified randomisation, or covariate adjustment (ANCOVA) at the analysis stage — can cut the number
of units needed for a given precision substantially, because pretest-posttest correlations are
typically large; their school-level results report a pretest-based reduction to roughly half the
required units for elementary-level outcomes and considerably more at higher grade levels (illustrative
of magnitude, not directly this project's grade level or unit of randomisation).

**Blocking vs covariate adjustment**: the methodological consensus found here is that a well-specified
ANCOVA on a continuous baseline covariate achieves precision close to blocking on the same variable
when the true covariate-outcome relationship is reasonably linear, and it is not necessary to block on
every covariate that matters — its prognostic value can instead be captured through regression
adjustment at analysis time (Bloom et al., 2007; general point corroborated in a 2025 methodological
review of covariate handling in randomised trials, https://arxiv.org/html/2602.00434). Blocking is more
valuable when the relationship is non-linear or interacts with treatment, or when the researcher wants
guaranteed baseline balance visible at the design stage (useful for a thesis committee) rather than
relying on a post-hoc statistical adjustment. **At n=110, blocking on pretest score or prior academic
performance and randomising within block (e.g., quartiles) is essentially free** — it does not split
the sample the way Solomon four-group does, and it directly strengthens the design that is already
planned (individual randomisation to a dose), rather than replacing it.

### 3. Dose-response designs with ≥3 ordered levels
Where the underlying scientific question is "does more of the manipulation produce more of the
effect," a design with three or more ordered levels and a **trend test** — rather than a single
pairwise comparison — directly tests the monotonic (or specific functional-form) relationship, using
the ordering information a simple two-group comparison discards. The Tukey-Ciminera-Heyse trend test
(Tukey, Ciminera & Heyse, 1985, "Testing the statistical certainty of a response to increasing doses of
a drug," *Biometrics*, 41(2), 295–301, https://pubmed.ncbi.nlm.nih.gov/4005384/) is the canonical
method: it fits several candidate dose-scaling transformations and combines them to give high power
against a genuinely monotonic dose-response pattern while remaining reasonably powered against other
plausible shapes. Multi-arm trial design literature more broadly reports that adding arms under shared
comparison structures (e.g., a shared control, or ordered doses) can deliver real efficiency gains
relative to running pairwise comparisons separately, though the specific numbers found here (2-4
percentage points of absolute power from optimal-allocation multi-arm designs) come from a general
multi-arm efficiency search summary, not a source verified against the primary text (see Unverified);
Friedman, Furberg & DeMets, *Fundamentals of Clinical Trials* (Google Books entry located,
https://books.google.com/books/about/Fundamentals_of_Clinical_Trials.html?id=pIx-0LvD6agC, specific
page content not directly opened — see Unverified) is the standard textbook source for multi-arm
design tradeoffs generally.

**Does 3 arms of ~37 beat 2 arms of 55 here?** The honest answer from this literature is
*it depends on the true shape of the dose-response relationship, not on arm count alone*. A trend test
across 3 ordered arms uses the extra degree of ordering information and can be more powerful than a
2-group test **for detecting a genuinely monotonic relationship**, even with fewer students per arm,
precisely because it is testing a more specific (and, if true, more informative) hypothesis than "high
vs low differ." But if the true relationship is a step function or is non-monotonic, splitting the same
110 students three ways *loses* power relative to concentrating on the two most different levels,
because each arm shrinks by a third while the test is no longer well matched to the true shape. This
project's dose variable (timer generosity) is a natural continuous quantity, which favours the
dose-response framing over an arbitrary two-level split — but the tradeoff should be stated as
conditional, not asserted as a free power gain.

### 4. Individual-level waitlist / delayed-start designs
A waitlist design randomises some participants to receive the intervention immediately and others to
receive it later (delayed start), with everyone eventually treated (Cunningham, Kypri & McCambridge,
2013, "Exploratory randomized controlled trial evaluating the impact of a waiting list control design,"
*BMC Medical Research Methodology*, 13, 150, https://doi.org/10.1186/1471-2288-13-150). Cunningham et
al.'s own trial is a direct empirical caution: they found evidence that waitlist-control designs can
**overestimate** the treatment effect relative to a true no-treatment control, because being told "you
are waiting" is not motivationally neutral — waitlisted participants' behaviour differs from participants
who were never promised the intervention, which the paper frames as a design artefact, not just a
theoretical risk. This differs from the rejected crossover in one structural way: **every participant
holds one assignment throughout the delay period** — there is no within-student switch back and forth,
so there is no counterbalancing requirement and no behavioural-carryover confound of the kind documented
for crossovers (see `2026-08-31_within-subject-and-staged-designs.md` §1); the only randomised
comparison is early-vs-late start, analysed as a between-groups contrast during the pre-crossover window,
with the "control" period functioning as this project's genuine dose-vs-dose active control if the
delayed group still receives *a* dose (e.g., the lean condition) rather than nothing.

### 5. SMART (Sequential Multiple Assignment Randomized Trial)
A SMART re-randomises participants at ≥2 decision points based on an intermediate response, built to
develop and compare adaptive treatment strategies rather than a single fixed treatment (Almirall,
Compton, Gunlicks-Stoessel, Duan & Murphy, 2012, "Designing a pilot sequential multiple assignment
randomized trial for developing an adaptive treatment strategy," *Statistics in Medicine*, 31(17),
1887–1902, DOI: 10.1002/sim.4512, PMID: 22438190). Almirall et al. give explicit pilot-sizing guidance:
size the pilot so that, with 80–90% probability, each downstream subgroup (e.g., non-responders who get
re-randomised) contains at least 3–5 participants; their own worked example needs ~42 participants for
a design with 50% expected non-response at the first stage. A single-semester course could in principle
support a 2-stage SMART (e.g., randomise dose at course start, re-randomise mid-term based on an
interim performance threshold), and the sizing formula is favourable at n=110 for a simple 2-stage,
50%-split design. The real constraint is not sample size but **design complexity relative to the
sample and the paper's stated primary-contribution requirement**: a SMART answers "what is the best
*adaptive* dosing rule," a different and more complex research question than "does the dose affect the
outcome," and its standard analytic apparatus (weighted/replicated regression for comparing embedded
adaptive strategies) is heavier machinery than this thesis likely needs for a single primary claim.
No source found here reports a SMART run within a single academic term in an education (non-clinical)
setting — this appears to be an unoccupied niche, not a precedent to follow.

### 6. Randomised encouragement design (CACE / instrumental variables)
Where the researcher can offer access to a voluntary tool to everyone but cannot force usage, a
randomised encouragement design randomises *encouragement* (e.g., an active nudge, onboarding push, or
reminder) rather than the tool itself, and estimates the complier average causal effect (CACE) — the
effect among those induced to use the tool by the encouragement — using randomised encouragement as an
instrumental variable for actual use (Angrist, Imbens & Rubin, 1996, "Identification of Causal Effects
Using Instrumental Variables," *Journal of the American Statistical Association*, 91(434), 444–455,
https://www.tandfonline.com/doi/abs/10.1080/01621459.1996.10476902; Gerber & Green, 2012, *Field
Experiments: Design, Analysis, and Interpretation*, W. W. Norton, ISBN 9780393979954). This is the
textbook answer when **the researcher cannot ethically or practically compel usage** of a voluntary
tool — precisely the situation for a gamified platform layered on top of a required course, where the
required course content cannot be withheld but engagement with the *game* can only be encouraged.
Schochet (2025, "Power Analyses for Estimation of Complier Average Causal Effects Under Random
Encouragement Designs in Education Research: Theory and Guidance," *Journal of Educational and
Behavioral Statistics* / AERA, DOI: 10.3102/10769986241233790,
https://journals.sagepub.com/doi/10.3102/10769986241233790) derives modern power formulas for exactly
this design in education RCTs and is the most directly relevant, recent, peer-reviewed source found in
this search; a real applied example of a text-message-style encouragement affecting education outcomes
is Brandt, Oskorouchi & Sousa-Poza (2024, "The effect of SMS nudges on higher education performance,"
*Empirical Economics*, 66(5), 2311–2334, DOI: 10.1007/s00181-023-02516-5) — note this is an RCT of
direct message delivery, not a strict encouragement-to-use-an-existing-tool design, so it is cited here
as an example of the nudge mechanism, not as a CACE application. **The core caveat for this project**:
this design is the right tool only if usage of the platform's gamified layer is genuinely voluntary; if
the platform is a required part of the course (as the current architecture implies — every enrolled
student is auto-assigned a dose arm), there is no compliance variation to instrument for, and CACE
analysis has nothing to estimate. It becomes directly relevant only if the design changes to make the
*gamified* layer optional on top of a mandatory base course.

## Contested / mixed findings

- Waitlist designs are motivated as the *ethical* compromise, yet Cunningham, Kypri & McCambridge
  (2013) found direct evidence the design can **inflate** effect estimates relative to a genuine
  no-treatment control — the ethical case and the internal-validity case for waitlists pull in opposite
  directions, and this project should not adopt a waitlist purely for its ethical framing without
  weighing this risk.
- Whether a 3-arm dose-response design beats a 2-arm comparison at fixed total n is conditional on the
  true shape of the dose-response function, not a general result; the multi-arm-efficiency literature
  found here supports gains under a genuinely monotonic relationship and specific allocation schemes,
  not a blanket claim that more arms always wins at the same total n.
- Braver & Braver's (1988) meta-analytic recommendation for Solomon four-group analysis is itself a
  named methodological proposal, not the unique accepted standard — the Wikipedia summary and Sawilowsky
  & Markman's (1990) follow-up both suggest multiple competing statistical treatments exist for this
  design, and a single dominant convention was not confirmed in this search.

## Gaps this project could address

- No source found here reports a SMART, a Solomon four-group design, or a randomised encouragement
  design run within a single academic term on a gamified management-education platform; any of the
  three, executed cleanly with this project's existing per-question event log, would be a genuine
  methodological contribution to the ed-tech RCT literature, which is dominated by mobile-health and
  K-12 examples.
- The literature on trend tests for ordered dose-response (Tukey, Ciminera & Heyse, 1985) is entirely
  from pharmacology/toxicology; applying it to a learning-outcome dose-response claim with a
  behavioural (not biological) dose mechanism was not found as a precedent here.

## Unverified / needs checking

- Solomon (1949) itself was not directly opened; its structure and rationale are drawn from Braver &
  Braver (1988) and a Wikipedia summary, not the primary 1949 source. Locate and cite the original
  before using specific claims attributed to Solomon by name.
- Sawilowsky & Markman (1990, *Perceptual and Motor Skills*, 71(1), 177) — title, authors, and venue
  found via search result snippet only; not independently opened.
- The "2-4 percentage points absolute power gain from optimal-allocation multi-arm designs" figure is
  from a search-result summary, not a verified primary source; do not cite the number without checking
  the underlying paper.
- Friedman, Furberg & DeMets, *Fundamentals of Clinical Trials* — cited here as the standard textbook
  for multi-arm design tradeoffs generally; specific page-level claims were not verified against the
  text itself in this search.
- Bloom et al.'s (2007) precise pretest-based reduction figures ("half," "one-fifth," "one-tenth") are
  reported for school-*cluster* randomisation at different grade bands; applying the qualitative
  direction (pretests substantially improve precision) to this project's individual-level randomisation
  is a reasonable inference, not a directly verified equivalent number for this design.

## Synthesis: ranking for this study

Given the fixed constraints — crossover rejected, artifact-evaluation-first framing rejected, n=110 in
two sections, ≥20 sessions, pre/post administered in class, a server-side dose parameter already
implemented — the two strongest candidates are:

**1. Randomised block/stratified design, layered onto the existing individual dose randomisation.**
This is not a replacement design but a refinement: block on pretest score (or prior GPA/quant
background) within each section, then randomise the dose within block. It costs nothing in sample size
(unlike Solomon four-group's 4-way split), directly improves precision on the primary contrast per
Bloom et al. (2007), gives a visually verifiable balance table for the thesis committee, and requires
no change to what the platform already does — only to how the randomisation draw is stratified at
signup.

**2. A 3-level dose-response design with a trend test as the primary analysis, in place of a 2-level
comparison, provided the platform can support a genuine third ordered dose (e.g., 1x / 1.5x / 2x) at
low engineering cost** (the parameter is already continuous-capable per the architecture notes). This
converts the study's main claim from "does the dose matter" to "is there a monotonic dose-response
relationship," which is scientifically stronger and directly answers a real supervisor-relevant
question (the existing project records flag that dose magnitude, not just presence/absence, is one of
three things still needing supervisor sign-off). It should be adopted only if the trend-test framing is
explicitly chosen over pairwise comparison at the analysis stage, since the arm-splitting cost is real.

Both can be combined — stratified randomisation to 3 ordered dose arms — without contradicting the
supervisor's two rejections, since neither involves a within-student crossover and both keep the
randomised experiment, not an artifact evaluation, as the paper's primary contribution. Solomon
four-group is the weakest fit here: its 4-way split is expensive at this n and answers a secondary
methodological question (pretest sensitisation) that is not central to the thesis's stated claim.
Waitlist, SMART, and randomised encouragement are all real, well-sourced options but each requires a
structural change this project has not made — waitlist requires accepting a documented
effect-inflation risk, SMART requires committing to an adaptive-strategy research question rather than
a fixed-dose one, and encouragement design requires making the gamified layer genuinely voluntary,
which the current mandatory-assignment architecture does not do.

## Sources

1. Solomon, R. L. (1949). An extension of control group design. *Psychological Bulletin*, 46(2),
   137–150. (Not directly opened in this search; discussed via Braver & Braver, 1988, and
   https://en.wikipedia.org/wiki/Solomon_four-group_design — see Unverified.)
2. Braver, M. W., & Braver, S. L. (1988). Statistical treatment of the Solomon four-group design: A
   meta-analytic approach. *Psychological Bulletin*, 104(1), 150–154.
3. Sawilowsky, S. S., & Markman, B. S. (1990). Another look at the power of meta-analysis in the
   Solomon four-group design. *Perceptual and Motor Skills*, 71(1), 177.
   https://journals.sagepub.com/doi/10.2466/pms.1990.71.1.177 (see Unverified)
4. Bloom, H. S., Richburg-Hayes, L., & Black, A. R. (2007). Using covariates to improve precision for
   studies that randomize schools to evaluate educational interventions. *Educational Evaluation and
   Policy Analysis*, 29(1), 30–59. https://doi.org/10.3102/0162373707299550
5. Tukey, J. W., Ciminera, J. L., & Heyse, J. F. (1985). Testing the statistical certainty of a
   response to increasing doses of a drug. *Biometrics*, 41(2), 295–301.
   https://pubmed.ncbi.nlm.nih.gov/4005384/
6. Friedman, L. M., Furberg, C. D., & DeMets, D. L. *Fundamentals of Clinical Trials*.
   https://books.google.com/books/about/Fundamentals_of_Clinical_Trials.html?id=pIx-0LvD6agC
   (see Unverified)
7. Cunningham, J. A., Kypri, K., & McCambridge, J. (2013). Exploratory randomized controlled trial
   evaluating the impact of a waiting list control design. *BMC Medical Research Methodology*, 13, 150.
   https://doi.org/10.1186/1471-2288-13-150
8. Almirall, D., Compton, S. N., Gunlicks-Stoessel, M., Duan, N., & Murphy, S. A. (2012). Designing a
   pilot sequential multiple assignment randomized trial for developing an adaptive treatment strategy.
   *Statistics in Medicine*, 31(17), 1887–1902. DOI: 10.1002/sim.4512, PMID: 22438190.
   https://pmc.ncbi.nlm.nih.gov/articles/PMC3399974
9. Angrist, J. D., Imbens, G. W., & Rubin, D. B. (1996). Identification of causal effects using
   instrumental variables. *Journal of the American Statistical Association*, 91(434), 444–455.
   https://www.tandfonline.com/doi/abs/10.1080/01621459.1996.10476902
10. Gerber, A. S., & Green, D. P. (2012). *Field Experiments: Design, Analysis, and Interpretation*.
    W. W. Norton & Company. ISBN 9780393979954.
11. Schochet, P. Z. (2025). Power analyses for estimation of complier average causal effects under
    random encouragement designs in education research: Theory and guidance. *Journal of Educational
    and Behavioral Statistics*. DOI: 10.3102/10769986241233790.
    https://journals.sagepub.com/doi/10.3102/10769986241233790
12. Brandt, A., Oskorouchi, H. R., & Sousa-Poza, A. (2024). The effect of SMS nudges on higher
    education performance. *Empirical Economics*, 66(5), 2311–2334. DOI: 10.1007/s00181-023-02516-5
