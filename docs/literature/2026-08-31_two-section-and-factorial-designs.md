# Two-section designs: cluster crossover, split-plot, and factorial alternatives

_Compiled 31 Aug 2026_

## Question

The pilot has ~110 postgraduate students in one elective taught in **two sections** of ~55 each,
≥20 sessions, pre/post testing available, and a server-side manipulation that can be varied per
student, per session, or per round. A student-level AB/BA crossover has been rejected by the
supervisor. The supervisor's own intuition is close to "Section A gets treatment while B doesn't,
then B gets it while A doesn't, then both get it" — i.e., a cluster-level crossover with only two
clusters. What does the methodological literature say about (1) cluster randomised crossover
trials in general and their minimum cluster count, (2) the specific case of exactly two clusters,
(3) split-plot/hybrid designs that randomise one factor at the section level and another within
section, (4) 2×2 factorial designs as a way to extract two comparisons from one fixed sample, and
(5) difference-in-differences/interrupted-time-series treatments of two sections receiving a
change at different times? For each, is it feasible and defensible at n=2 sections of ~55?

## What the evidence says

### 1. Cluster randomised crossover (CRXO) trials

In a CRXO design, each **cluster** (not each individual) receives every intervention condition in
a separate time period, forming "cluster-periods"; crossing clusters over recovers some of the
power lost to cluster-level randomisation because every cluster contributes data to every
condition, and the analysis must account for both the clustering and the period structure at once
(Arnup, McKenzie, Hemming, Pilcher & Forbes, 2017, "Understanding the cluster randomised crossover
design: a graphical illustration of the components of variation and a sample size tutorial,"
*Trials* 18:381, DOI: [10.1186/s13063-017-2113-2](https://doi.org/10.1186/s13063-017-2113-2),
[PMC5557529](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5557529/)). This is a peer-reviewed
methodological tutorial, not a vendor or blog source. A companion systematic review by the same
first author found that published CRXO trials had a **median of 9 clusters (IQR 4–21)** — real
CRXO studies are built on many clusters crossing over, not two (Arnup et al., systematic review of
cluster randomized crossover trials, cited via search summary — see Unverified for the exact
title/venue of this companion piece, which was not independently opened). A related audit found
that appropriate statistical methods for the clustering-plus-crossover variance structure were
**infrequently used even by trialists running this design with many clusters** (Arnup et al.,
"Appropriate statistical methods were infrequently used in cluster-randomized crossover trials,"
*Journal of Clinical Epidemiology*, 2016, [ScienceDirect](https://www.sciencedirect.com/science/article/abs/pii/S0895435615005430)),
which is itself a warning: even correctly-designed CRXO trials commonly get the analysis wrong.

### 2. The two-cluster problem, specifically

This is the part of the literature that is unambiguous and directly dispositive for the
supervisor's proposal. **A cluster-randomised design with exactly one cluster assigned to each
condition has zero degrees of freedom for inferential testing**: the between-cluster variance
cannot be separated from the treatment effect, because "cluster" and "treatment" are the same
partition of the data. Jamshidi-Naeini, Golzarri-Arroyo, Siddique, Vorland & Allison (2023),
"Only one cluster per condition is an invalid design for a cluster randomized trial and should be
re-labeled a quasi-experimental study," *BMC Psychiatry* 23:23, DOI:
[10.1186/s12888-022-04491-0](https://bmcpsychiatry.biomedcentral.com/articles/10.1186/s12888-022-04491-0)
(open peer commentary, peer-reviewed venue) make this argument explicitly against a published
trial that made exactly this design choice, and a companion 2023 letter from an overlapping author
group makes the identical point against a second trial: "One Cluster per Condition Is Not a Valid
Design in Cluster-Randomized Trials," comment in *International Journal of Environmental Research
and Public Health*, [PMC10488029](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10488029/). The
reasoning generalises directly to crossover: even if Section A and Section B **swap** conditions
over two periods (Arnup's design, doubling to n=2 clusters × 2 periods = 4 cluster-periods), the
number of independent clusters is still 2. Standard cluster-trial inference (design effect,
between-within degrees of freedom `2K-2` where K is clusters per arm — search-summary description
of small-sample cluster-trial correction methods, not independently verified against a primary
source, see Unverified) collapses at K=1 per arm: `2(1)-2 = 0` degrees of freedom for the
cluster-level term regardless of how many students are inside each cluster or how many periods are
run. Running the same two clusters through three phases, as the supervisor's proposal does
("A treated/B not", "B treated/A not", "both treated"), adds more *observations* but not more
*clusters* — it does not create the missing degrees of freedom.

**Bottom line: section is completely confounded with treatment in a two-section design.** Any
difference measured between Section A and Section B — under any sequencing — cannot be
statistically distinguished from a pre-existing difference between the two sections (different
instructor energy that day, different room, different self-selection into the 9am vs 2pm slot,
different peer composition), because there is no second A-like cluster and no second B-like
cluster to estimate how much sections differ from each other in the absence of treatment. This
holds regardless of sample size *within* each section — 55 students per section does not fix a
problem that lives at the cluster level, not the student level. The honest framing for a paper is
that a two-section crossover, sequenced however cleverly, is a **quasi-experimental, cluster-
confounded before/after comparison**, not an internally valid cluster-randomised experiment
(Jamshidi-Naeini et al., 2023).

### 3. Split-plot / hybrid designs

A split-plot design randomises one factor at a coarser unit (the "whole plot" — here, section) and
a second factor at a finer unit nested inside it (the "subplot" — here, individual student), giving
two separate error strata: a whole-plot error term for the between-section factor and a (typically
much larger, more powerful) subplot error term for the within-section factor (Kirk, 2013,
*Experimental Design: Procedures for the Behavioral Sciences*, 4th ed., SAGE — Ch. 12, "Split-Plot
Factorial Design," [publisher page](https://us.sagepub.com/en-us/nam/experimental-design/book233742);
Montgomery, *Design and Analysis of Experiments*, Wiley, split-plot chapters, e.g. the 8th edition
excerpt on split-plot structure and its two-stage randomisation,
[SAS excerpt](https://support.sas.com/content/dam/SAS/support/en/books/design-and-analysis-of-experiments-by-douglas-montgomery/66584_excerpt.pdf)).
Applied here: assign a **section-level** factor (e.g., which section gets a course-format change,
if the study needs one) with the two sections as the only two whole-plot units, and cross it with a
**student-level** factor (e.g., the timer dose, 1× vs 2×, randomised individually within each
section) as the subplot factor. This directly matches the architecture already built —
`course_enrollments.experimental_arm` is already an individual-level randomisation. The student-
level (subplot) comparison inherits full n=110 power because it is estimated from 55+55
individually-randomised students, unconfounded by section. The section-level (whole-plot)
comparison inherits the two-cluster problem from §2 exactly as before — it has 1 df at best and is
not a valid basis for inference on its own. **A split-plot framing is honest about, not a fix for,
the two-cluster problem**: it isolates the defensible individual-level contrast from the
indefensible section-level one rather than pretending both are equally trustworthy. This is
consistent with how the project's own randomisation is already built (individual-level dose arm),
and argues for **not** adding a second, section-level manipulation on top of it unless the paper is
explicit that the section-level arm is exploratory/descriptive, not inferential.

### 4. Factorial designs to extract more from a fixed sample

A balanced factorial design tests two (or more) manipulations in the same sample so that **each
main effect is estimated using the full sample**, not a subsample — e.g., a 2×2 design with 110
students uses all 110 for the effect of Factor 1 and all 110 for the effect of Factor 2, whereas
running two separate two-arm studies of equal total size would use only half the sample for each
(Collins, L. M., 2018, *Optimization of Behavioral, Biobehavioral, and Biomedical Interventions:
The Multiphase Optimization Strategy (MOST)*, Springer,
[publisher/library record](https://librarycatalog.ecu.edu/catalog/5246974); Collins is the
originator of MOST and this is the canonical peer-reviewed methodological text, not a blog). With
effect coding and a balanced design, main effects and interactions are statistically uncorrelated,
so the presence of an interaction does not itself reduce power to detect main effects — a property
specifically emphasised in the MOST/factorial-optimization literature (Center for Advancement and
Dissemination of Intervention Optimization, "Informal introduction to factorial experimental
designs," [cadio.org](https://cadio.org/informal-introduction-to-factorial-experimental-designs/) —
practitioner explainer from Collins' own research center, not itself peer-reviewed, cited as
plain-language elaboration of the peer-reviewed MOST framework). Montgomery's *Design and Analysis
of Experiments* makes the same efficiency point classically: "factorials make the most efficient
use of the experimental data... all observations are used to calculate [every] effect... no other
strategy of experimentation makes such an efficient use of the data" (Montgomery, *Design and
Analysis of Experiments*, Wiley, multiple editions,
[8th-ed. excerpt](https://faculty.ksu.edu.sa/sites/default/files/douglas_c._montgomery-design_and_analysis_of_experiments-wiley_2012_edition_8.pdf)).

**This is the design family that is actually well-suited to this pilot's constraints, and it does
not require touching sections at all.** A 2×2 (or larger) factorial crossing two individually-
randomisable, student-level manipulations already reachable through the existing per-student
server-side parameter (e.g., timer dose × a second lever such as hint availability or leaderboard
visibility) gets two main-effect comparisons near the power of two separate 110-student two-arm
studies, from one 110-student cohort, with **zero cluster confounding**, because randomisation stays
individual. The condition for this to work cleanly is that the two factors do not interact
strongly enough to make main effects uninterpretable in isolation — an assumption that should be
stated and, where possible, checked (interaction term included in the analysis model, per Collins,
2018) rather than assumed away.

### 5. Difference-in-differences / interrupted time series across two sections

DiD estimates a treatment effect by comparing the *change* in outcome over time in a treated group
against the change over the same period in an untreated (or later-treated) group, which removes
any *time-invariant* difference between groups — but it requires the **parallel trends**
assumption: absent treatment, the two groups' outcomes would have moved together over time (general
methodological framing, e.g. teaching material at
[Paris School of Economics](https://extranet.parisschoolofeconomics.eu/docs/heim-arthur/lecture_4_introdid.pdf)
and [Tilburg Science Hub](https://www.tilburgsciencehub.com/topics/analyze/causal-inference/did/pretrends/);
these are course/explainer sources, not primary peer-reviewed papers, but the parallel-trends
requirement itself is standard and uncontested in the econometrics literature). Applied to two
sections receiving the manipulation at different points in the term (which is exactly what the
supervisor's phased proposal amounts to), DiD would compare each section's own before/after change
rather than a raw cross-section difference — a genuine improvement over a naive two-section
comparison because it nets out fixed section-level differences (which section, which time slot).
It does **not** solve the confounding in §2: with exactly **two** groups and (here) as few as 2–3
time periods, DiD/event-study inference is in the regime Bertrand, Duflo & Mullainathan (2004,
"How Much Should We Trust Differences-In-Differences Estimates?" *Quarterly Journal of Economics*,
119(1), 249–275, [NBER w8841](https://www.nber.org/papers/w8841)) showed is badly miscalibrated:
using placebo interventions in real state-panel data, conventional DiD standard errors found a
significant "effect" in **up to 45% of placebo (i.e., genuinely null) interventions** when the
number of groups was small and outcomes were serially correlated over time — a peer-reviewed,
highly-cited (QJE) empirical demonstration that DiD with few groups routinely produces false
positives at far above the nominal 5% rate unless corrected (e.g., by clustering/wild-bootstrap
methods designed for **many** groups, which two groups cannot support). With only two sections,
this is the same two-cluster degrees-of-freedom problem as §2 wearing a different name: DiD nets
out a *level* difference between sections but cannot, with n=2 groups, produce a defensible
standard error for the estimated *treatment* effect, and the serial correlation inherent in
repeated within-term measurement of the same two intact groups is exactly the failure mode
Bertrand et al. document.

## Contested / mixed findings

- Whether K=1 cluster per arm can ever be defended as a cluster-randomised (rather than
  quasi-experimental) design is **not actually contested** in the literature found here — Jamshidi-
  Naeini et al. (2023) and the parallel IJERPH letter (2023) both argue against it without citing
  serious methodological disagreement, and no source found here defends a 1-vs-1 cluster design as
  internally valid for causal inference. The disagreement in the field is about how few clusters
  (6–8? more?) is *tolerable with correction methods*, not whether 1-vs-1 is tolerable — it is not
  (search-summary description of the between-within `2K-2` correction and its performance down to
  ~6–8 clusters; see Unverified for primary-source confirmation).
- Arnup et al.'s own review shows real CRXO trials operate at a **median of 9 clusters**, which
  implicitly signals the field's practical floor is nowhere near 2 — but this is an inference from
  the review's descriptive statistics, not a stated minimum-cluster recommendation, and should be
  presented as such.

## Gaps this project could address

- No source found here directly addresses a **cluster-confounded crossover in an education RCT with
  n=2 intact classroom sections** specifically (as opposed to health-services CRXO trials with many
  clinics/wards). If the paper ends up documenting *why* the two-section crossover was rejected in
  favour of individual randomisation, that methodological reasoning — grounded in Jamshidi-Naeini et
  al. (2023) and Bertrand et al. (2004) but applied to a business-education gamification pilot — is
  itself a citable contribution, since it is not a case study anyone in this search has published.
- A 2×2 within-student factorial (§4) crossing the existing timer-dose lever with a second,
  currently-unimplemented student-level lever is unexplored in this project's design docs and would
  be the natural way to use two sections of 55 as one 110-student cohort without any
  cluster-confounding cost.

## Unverified / needs checking

- The companion Arnup et al. systematic review reporting "median 9 clusters (IQR 4–21)" across
  published CRXO trials was surfaced only via a search-engine summary, not opened as a primary
  document in this search. Confirm full title, year, and venue (likely a *Trials* or *Clinical
  Trials* systematic review by the same author group, distinct from the 2017 tutorial cited above)
  before quoting the specific IQR figure in the paper.
- The "between-within correction, `2K-2` degrees of freedom, works down to 6–8 clusters" claim was
  drawn from a search-result summary (of, likely, work by Li, Turner, or Kahan-family small-sample
  cluster-trial methodology) rather than a directly opened primary source. Verify the specific
  citation before using the numeric threshold in the methods section.
- Collins' MOST book bibliographic year appears in sources as both 2018 (Springer, "The Multiphase
  Optimization Strategy") — this is the primary MOST volume; a second, related 2018 Collins &
  Kugler *Advanced Topics* volume also exists and should not be conflated with it when citing.
- The DiD explainer sources (Paris School of Economics, Tilburg Science Hub) are course/teaching
  material, not peer-reviewed primary literature; the parallel-trends requirement they describe is
  textbook-standard but for a paper citation, prefer a primary econometrics source (e.g., Angrist &
  Pischke, *Mostly Harmless Econometrics*, 2009) over these explainer pages — that primary source
  was not independently opened in this search.

## Sources

1. Arnup, S. J., McKenzie, J. E., Hemming, K., Pilcher, D., & Forbes, A. B. (2017). Understanding
   the cluster randomised crossover design: a graphical illustration of the components of variation
   and a sample size tutorial. *Trials*, 18:381. DOI: 10.1186/s13063-017-2113-2.
   https://doi.org/10.1186/s13063-017-2113-2 ; https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5557529/
2. Arnup, S. J., et al. Appropriate statistical methods were infrequently used in cluster-randomized
   crossover trials. *Journal of Clinical Epidemiology* (2016).
   https://www.sciencedirect.com/science/article/abs/pii/S0895435615005430
3. Jamshidi-Naeini, Y., Golzarri-Arroyo, L., Siddique, A. B., Vorland, C. J., & Allison, D. B.
   (2023). Only one cluster per condition is an invalid design for a cluster randomized trial and
   should be re-labeled a quasi-experimental study. Response to a cRCT in Thailand. *BMC
   Psychiatry*, 23:23. DOI: 10.1186/s12888-022-04491-0.
   https://bmcpsychiatry.biomedcentral.com/articles/10.1186/s12888-022-04491-0
4. [Overlapping author group] (2023). One Cluster per Condition Is Not a Valid Design in
   Cluster-Randomized Trials. Comment in *International Journal of Environmental Research and
   Public Health*, 20, 6673. https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10488029/
5. Kirk, R. E. (2013). *Experimental Design: Procedures for the Behavioral Sciences* (4th ed.).
   SAGE Publications. Ch. 12, Split-Plot Factorial Design.
   https://us.sagepub.com/en-us/nam/experimental-design/book233742
6. Montgomery, D. C. *Design and Analysis of Experiments* (multiple editions). Wiley. Split-plot and
   factorial-efficiency chapters.
   https://faculty.ksu.edu.sa/sites/default/files/douglas_c._montgomery-design_and_analysis_of_experiments-wiley_2012_edition_8.pdf
7. Collins, L. M. (2018). *Optimization of Behavioral, Biobehavioral, and Biomedical Interventions:
   The Multiphase Optimization Strategy (MOST)*. Springer International Publishing.
   https://librarycatalog.ecu.edu/catalog/5246974
8. Center for Advancement and Dissemination of Intervention Optimization (CADIO). Informal
   introduction to factorial experimental designs. (Practitioner explainer, not peer-reviewed.)
   https://cadio.org/informal-introduction-to-factorial-experimental-designs/
9. Bertrand, M., Duflo, E., & Mullainathan, S. (2004). How Much Should We Trust
   Differences-In-Differences Estimates? *Quarterly Journal of Economics*, 119(1), 249–275.
   NBER Working Paper No. 8841. https://www.nber.org/papers/w8841
10. Paris School of Economics. Introduction to difference-in-differences (teaching slides, not
    peer-reviewed). https://extranet.parisschoolofeconomics.eu/docs/heim-arthur/lecture_4_introdid.pdf
11. Tilburg Science Hub. Testing for Pre-trends in DiD and Event Studies (course material, not
    peer-reviewed). https://www.tilburgsciencehub.com/topics/analyze/causal-inference/did/pretrends/
