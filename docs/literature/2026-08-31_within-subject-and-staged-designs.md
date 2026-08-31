# Within-subject and staged designs for a thin-N, one-term pilot

_Compiled 31 Aug 2026_

## Question
The pilot has ~110 postgraduate students in one elective, one term (~20 sessions), where every
student gets a timer and the manipulation is its dose (1x vs 2x time). A simple two-arm
between-subjects split (~55 per arm) is thin for detecting score differences, and there is an
ethical preference for every student eventually receiving the beneficial version. What do
(1) crossover/counterbalanced within-subject designs, (2) stepped-wedge/waitlist designs, and
(3) episode-level within-subject randomisation (micro-randomised trials, MRT; n-of-1/single-case
designs) each buy statistically, what threatens their validity, and are they feasible given a
server-side dose parameter that can already be changed per student, per session, or per round?

## What the evidence says

### 1. Crossover / counterbalanced within-subject (AB/BA)
In a crossover design each participant receives both conditions in sequence, serving as their own
control; because between-subject variance is removed from the error term, the same sample size
buys more power than a parallel-groups comparison, or equivalently fewer subjects are needed for
the same power (Greenwald, 1976, *Psychological Bulletin* 83, 314–320; Charness, Gneezy & Kuhn,
2012, *Journal of Economic Behavior & Organization* 81(1), 1–8,
[PDF](https://rady.ucsd.edu/_files/faculty-research/uri-gneezy/rest%20published.pdf)). For this
pilot, an AB/BA split — half the class gets the tight dose in weeks 1–10 and the generous dose in
weeks 11–20, the other half the reverse order — would use every one of the 110 students as their
own control, which is a materially stronger design than 55-vs-55 between-subjects on the same
enrollment.

The central threat is **carryover**: an effect of the period-1 condition that persists into
period 2 and biases the period-2 estimate. Classical practice counters this with a **washout**
period long enough that period-1 effects have decayed before period 2 starts (Senn, discussed in
secondary methodological sources reviewed here — see Unverified). Whether carryover is a serious
concern depends on the nature of the manipulation. A timer has no lasting *physiological* effect
the way a drug does, so pharmacological carryover is not the relevant risk. But **behavioural
carryover** — a student who spent ten weeks under time pressure permanently changing their pacing
strategy, item-skipping habits, or exam anxiety, such that they do not "reset" when moved to the
generous condition — is a documented, formalised concern distinct from physiological carryover: Shi
& Ye (2023/2024, "Behavioral Carry-Over Effect and Power Consideration in Crossover Trials," arXiv
preprint, [arXiv:2302.01246](https://arxiv.org/abs/2302.01246); also published in *Biometrics*
80(2), ujae023, [Oxford Academic](https://academic.oup.com/biometrics/article/80/2/ujae023/7638947))
show this kind of carryover can bias estimates and reduce power even with no biological mechanism.
For a learning/behaviour manipulation this is not a boilerplate caveat — it is the live threat.

### 2. Stepped-wedge / waitlist-control
In a stepped-wedge design every unit eventually receives the treatment, but units cross over from
control to treatment at staggered time points, so at any given time some units are on control and
some on treatment, and the design uses a time term to separate treatment effect from secular trend
(Hussey & Hughes, 2007, "Design and analysis of stepped wedge cluster randomized trials,"
*Contemporary Clinical Trials* 28(2), 182–191, DOI:
[10.1016/j.cct.2006.05.007](https://pubmed.ncbi.nlm.nih.gov/16829207/)). It is attractive precisely
when withholding a benefit indefinitely is ethically awkward, since every unit is only ever
*delayed*, not denied (Dreischulte, Grant, Donnan & Guthrie, 2013, "Pro's and con's of the stepped
wedge design in cluster randomised trials of quality improvement interventions," *Trials* 14(Suppl
1), O87, DOI: [10.1186/1745-6215-14-S1-O87](https://doi.org/10.1186/1745-6215-14-S1-O87)). Its
canonical form assumes multiple *clusters* stepping up at different times, modelled with a
correctly specified secular-trend term; Salway et al. (2025, "Designing stepped wedge trials to
evaluate physical activity interventions in schools: methodological considerations,"
*International Journal of Behavioral Nutrition and Physical Activity* 22:22, DOI:
[10.1186/s12966-025-01720-z](https://doi.org/10.1186/s12966-025-01720-z)) is a recent education-
adjacent application, at the school-cluster level, that discusses exactly this requirement and its
practical constraints (recruitment of clusters, number of steps, per-step size).

This pilot is **one section**, not multiple clusters, so a genuine multi-cluster stepped wedge is
not available. The design could be approximated by treating individual students as the stepping
units — staggering, say, 4–5 groups onto the generous dose across the term — but that only
subdivides the same 110 students into more, smaller cells, which cuts against the stated problem
(thinness), not for it. A 2-step version (everyone starts tight, a randomly chosen half switches to
generous partway through) collapses toward the AB/BA crossover in family 1 minus the
counterbalancing that cancels period effects — so the version of "stepped wedge" that is actually
practical here is close to, and weaker than, the crossover already discussed.

### 3. Episode-level within-subject randomisation: MRT and n-of-1
A micro-randomised trial (MRT) re-randomises the treatment at every decision occasion — potentially
hundreds of times per participant — rather than once per participant, which is the design developed
for optimising just-in-time adaptive interventions (JITAIs) (Klasnja, Hekler, Shiffman, Boruvka,
Almirall, Tewari & Murphy, 2015, "Microrandomized trials: An experimental design for developing
just-in-time adaptive interventions," *Health Psychology* 34(Suppl), 1220–1228,
[PubMed 26651463](https://pubmed.ncbi.nlm.nih.gov/26651463/); Nahum-Shani, Smith, Spring, Collins,
Witkiewitz, Tewari & Murphy, 2018, "Just-in-Time Adaptive Interventions (JITAIs) in Mobile Health:
Key Components and Design Principles for Ongoing Health Behavior Support," *Annals of Behavioral
Medicine* 52(6), 446–462, [PubMed 27663578](https://pubmed.ncbi.nlm.nih.gov/27663578/)). Applied
here, re-randomising the dose per round or per session (rather than once at signup) would turn
~110 students into a source of hundreds of independent randomised decision points, each logged as
an event — the richest use of data the platform's per-question event log already supports.

What MRT **can** estimate cleanly is the **proximal** effect of the dose delivered at a given
occasion on a near-term outcome (does the generous dose on this round change accuracy/completion on
this round or the next), via the causal excursion effect framework, with weighted/centered
least-squares estimating equations that also let effect moderators be tested — e.g., does the dose
effect differ by cumulative fatigue or baseline ability (Boruvka, Almirall, Witkiewitz & Murphy,
2018, "Assessing Time-Varying Causal Effect Moderation in Mobile Health," *Journal of the American
Statistical Association* 113(523), 1112–1121,
[PubMed 30467446](https://pubmed.ncbi.nlm.nih.gov/30467446/)). What it **cannot** estimate without
much stronger, often implausible additional assumptions is the **distal** effect of a whole-term
*policy* of always giving the generous dose — e.g., final exam score or end-of-term mastery. Both
Klasnja et al. (2015) and Nahum-Shani et al. (2018) state this proximal/distal gap explicitly as a
defining property of the design, not an incidental limitation.

A related family, single-case experimental designs (n-of-1 / A-B-A-B or randomized single-case
designs), formalises each participant's own repeated-measures series as the unit of replication,
with published design and evidence standards from the What Works Clearinghouse (Kratochwill et al.,
2010, *Single-Case Designs Technical Documentation*, Institute of Education Sciences,
[PDF](https://ies.ed.gov/ncee/wwc/docs/referenceresources/wwc_scd.pdf); updated 2013). If the
per-round MRT data were also examined per-student before pooling, that is effectively 110
individually randomized single-case series, and the WWC standards give a citable basis for how many
phases/measurements per phase would be needed for any individual-level dose-response claim.

### 4. Feasibility given the existing architecture
All three families are technically cheap here because the dose is already a server-side parameter
(`course_enrollments.experimental_arm`) and every question answered is already logged. The
**crossover (family 1)** requires only a scheduled flip of that parameter at the course midpoint,
split into two counterbalanced order groups at signup — low engineering cost, and it directly
targets a distal, exam-relevant contrast. The **stepped wedge (family 2)** offers no clear
advantage over the crossover at one-section scale — it multiplies arms without adding students. The
**MRT (family 3)** is the best statistical fit for the volume of data the platform generates
(hundreds of rounds), but it answers a different question (does this round's dose affect this
round's outcome) than the question the supervisor is likely asking (did students learn more over
the term) — the two are complementary, not substitutes, and the excursion-effect analysis is more
statistically involved than a t-test.

## Contested / mixed findings

- **Within- and between-subject designs sometimes give different answers to the same question.**
  Charness, Gneezy & Kuhn (2012) document cases in economics and psychology where within-subject
  designs produce systematically different results than between-subject designs on the same
  manipulation, attributing this to participants' awareness of, or experience with, the other
  condition changing their behaviour (a contamination/demand-effect risk). For this pilot, a
  student who has experienced the tight-timer condition and knows a generous one is coming (or has
  already had it) may exert effort or adopt strategies purely because of the contrast, not because
  of the dose itself — which complicates treating period-2 crossover data as equivalent to an
  independent, fresh measurement.
- **Carryover correction vs. carryover avoidance is itself contested.** Some methodologists treat
  washout as an adequate fix; others argue that if carryover is plausible a priori, the design
  should be changed rather than corrected for post hoc (the "avoid, don't adjust" position, cited
  in secondary sources reviewed here as attributable to Senn — see Unverified).
- **The stepped-wedge secular-trend assumption is not automatically satisfied.** Hussey & Hughes'
  (2007) analytic framework assumes a common secular trend across sequences; Salway et al. (2025)
  flag violations of this as a live methodological concern even in well-resourced, multi-cluster
  school trials, so a smaller, single-section approximation should not assume it holds without
  checking.
- **MRT's core strength is also its core limitation for this project's stated question.** The
  design that best exploits the platform's data volume (MRT) is explicitly not built, without much
  stronger assumptions, to answer the term-long "did this improve learning" question that is likely
  the paper's headline claim (Klasnja et al., 2015; Nahum-Shani et al., 2018).

## Gaps this project could address

- No study found here combines an episode-level MRT (for rich proximal, data-dense inference) with
  a term-level counterbalanced crossover (for a distal, exam-relevant contrast) in one course —
  doing both, with the MRT nested inside one or both crossover periods, would be a genuine
  methodological contribution and is achievable purely as a configuration change to the existing
  randomisation code, not new instrumentation.
- Essentially all cited MRT/JITAI literature is from mobile health behaviour domains (physical
  activity, smoking, mood). Applying the causal-excursion-effect framework to a time-pressure dose
  in a business-education gamification platform, with accuracy/completion as the proximal outcome,
  was not found as a precedent in this search and would itself be a citable design contribution.

## Unverified / needs checking

- The Senn citation on crossover trial methodology and washout periods (referenced above as "Senn")
  was drawn from secondary/tertiary sources in search results (a bookdown chapter and a PLOS ONE
  figure page), not a directly verified primary citation (e.g., Senn, S. (2002), *Cross-over Trials
  in Clinical Research*, 2nd ed., Wiley). The bibliographic details of that specific book/edition
  should be confirmed directly before citing Senn by name in the paper.
- Whether any published education-specific stepped-wedge trial exists at the single-section,
  individual-student level (as opposed to school/cluster level, per Salway et al., 2025) was not
  found in this search; the text above treats this as an unaddressed gap rather than an established
  precedent.

## Sources

1. Greenwald, A. G. (1976). Within-subjects designs: To use or not to use? *Psychological
   Bulletin*, 83(2), 314–320.
2. Charness, G., Gneezy, U., & Kuhn, M. A. (2012). Experimental methods: Between-subject and
   within-subject design. *Journal of Economic Behavior & Organization*, 81(1), 1–8.
   https://rady.ucsd.edu/_files/faculty-research/uri-gneezy/rest%20published.pdf
3. Shi, D., & Ye, T. (2023/2024). Behavioral carry-over effect and power consideration in crossover
   trials. *Biometrics*, 80(2), ujae023. https://academic.oup.com/biometrics/article/80/2/ujae023/7638947
   ; preprint: https://arxiv.org/abs/2302.01246
4. Hussey, M. A., & Hughes, J. P. (2007). Design and analysis of stepped wedge cluster randomized
   trials. *Contemporary Clinical Trials*, 28(2), 182–191.
   https://pubmed.ncbi.nlm.nih.gov/16829207/ (DOI: 10.1016/j.cct.2006.05.007)
5. Dreischulte, T., Grant, A., Donnan, P., & Guthrie, B. (2013). Pro's and con's of the stepped
   wedge design in cluster randomised trials of quality improvement interventions: two current
   examples. *Trials*, 14(Suppl 1), O87. https://doi.org/10.1186/1745-6215-14-S1-O87
6. Salway, R., House, D., Kent-Saisch, S., Walker, R., Emm-Collison, L., Porter, A., Lubans, D. R.,
   Beets, M., de Vocht, F., & Jago, R. (2025). Designing stepped wedge trials to evaluate physical
   activity interventions in schools: methodological considerations. *International Journal of
   Behavioral Nutrition and Physical Activity*, 22:22. https://doi.org/10.1186/s12966-025-01720-z
7. Klasnja, P., Hekler, E. B., Shiffman, S., Boruvka, A., Almirall, D., Tewari, A., & Murphy, S. A.
   (2015). Microrandomized trials: An experimental design for developing just-in-time adaptive
   interventions. *Health Psychology*, 34(Suppl), 1220–1228.
   https://pubmed.ncbi.nlm.nih.gov/26651463/
8. Nahum-Shani, I., Smith, S. N., Spring, B. J., Collins, L. M., Witkiewitz, K., Tewari, A., &
   Murphy, S. A. (2018). Just-in-time adaptive interventions (JITAIs) in mobile health: Key
   components and design principles for ongoing health behavior support. *Annals of Behavioral
   Medicine*, 52(6), 446–462. https://pubmed.ncbi.nlm.nih.gov/27663578/
9. Boruvka, A., Almirall, D., Witkiewitz, K., & Murphy, S. A. (2018). Assessing time-varying causal
   effect moderation in mobile health. *Journal of the American Statistical Association*, 113(523),
   1112–1121. https://pubmed.ncbi.nlm.nih.gov/30467446/
10. Kratochwill, T. R., Hitchcock, J., Horner, R. H., Levin, J. R., Odom, S. L., Rindskopf, D. M., &
    Shadish, W. R. (2010). *Single-Case Designs Technical Documentation*. What Works Clearinghouse,
    Institute of Education Sciences.
    https://ies.ed.gov/ncee/wwc/docs/referenceresources/wwc_scd.pdf
