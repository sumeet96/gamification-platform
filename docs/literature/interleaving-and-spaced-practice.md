# Interleaving vs. blocked practice, and spaced repetition

_Compiled 18 Aug 2026_

## Question
Does the interleaving/spacing literature support the justification drafted in
`docs/architecture/pooled-crossword-boards.md` — that pooling crossword terms across multiple
lecture decks (rather than one puzzle per deck) is defensible as interleaved practice, and that
letting a term recur across separated boards (capped at 20%) is defensible as spaced retrieval?
Specifically: does the evidence transfer to **discrete vocabulary/terminology items drawn from
dissimilar topics** (cloud computing, blockchain, big data), or is that an over-extension of
findings established mainly in mathematics problem-solving, motor learning, and category learning?

## What the evidence says

### The core interleaving effect
Interleaving means alternating practice on different problem types or categories (ABCABC) instead
of grouping all practice of one type together (AAABBBCCC). The foundational classroom demonstration
is Rohrer & Taylor (2007), who had college students practice one class of math problem either
blocked or shuffled: blocked practice produced *more correct answers during practice*, but on a
one-week-delayed test, the interleaved group scored roughly triple the blocked group — and
participants overwhelmingly rated blocking as the more effective strategy despite the opposite
result (Rohrer & Taylor, 2007, *Instructional Science* 35(6), 481–498,
[PDF](http://uweb.cas.usf.edu/~drohrer/pdfs/Rohrer&Taylor2007IS.pdf)). Taylor & Rohrer (2010,
*Applied Cognitive Psychology*) extended this to school-age children with the same
practice-worse/retention-better pattern
([PDF](http://uweb.cas.usf.edu/~drohrer/pdfs/Taylor&Rohrer2010ACP.pdf)).

This was later tested at classroom scale, not just laboratory scale. Rohrer, Dedrick & Stershic
(2015, *Journal of Educational Psychology* 107(3), 900–908) gave seventh-graders worksheets varying
only in the *dose* of interleaved problems; a higher interleaved dose predicted higher scores on a
test given two weeks later. Rohrer, Dedrick, Hartwig & Cheung (2020, *Journal of Educational
Psychology* 112(1), 40–52) followed with a cluster-randomized trial across 787 students in 54
classes in 5 schools: the interleaved-practice classes outscored blocked-practice classes by a large
margin (Cohen's *d* = 0.83) on an unannounced test given about a month later. These are **peer-
reviewed, classroom-based, and among the largest-sample demonstrations in the literature** — a
notably stronger evidence base than a single lab study.

Interleaving also improves **inductive/category learning**, not only problem-solving. Kornell &
Bjork (2008, *Psychological Science* 19(6), 585–592) had participants study paintings by different
artists either massed (all of one artist's works together) or interleaved; despite most participants
preferring and predicting massing would work better, interleaved study produced better performance
on classifying *new, unseen* paintings by the same artists —
([PDF](https://www.researchgate.net/publication/5277058_Learning_Concepts_and_Categories_Is_Spacing_the_Enemy_of_Induction)).

Dunlosky, Rawson, Marsh, Nathan & Willingham (2013, *Psychological Science in the Public Interest*
14(1), 4–58) — the widely cited review ranking ten study techniques by evidence quality — rated
interleaved practice as **"moderate utility"** (the same tier as elaborative interrogation and
self-explanation, below the "high utility" tier occupied only by practice testing and distributed
practice). Their summary: blocked practice looks better during acquisition, and that advantage
"dramatically reverses" on a later criterion test
([SAGE](https://journals.sagepub.com/doi/abs/10.1177/1529100612453266); PubMed
[26173288](https://pubmed.ncbi.nlm.nih.gov/26173288/)).

### The desirable-difficulties framing (Bjork)
Bjork & Bjork's desirable-difficulties account (Bjork & Bjork, 2011, "Making things hard on
yourself, but in a good way," in *Psychology and the Real World*, Worth Publishers, pp. 56–64;
updated in Bjork & Bjork, 2020, "Desirable Difficulties in Theory and Practice," *Journal of Applied
Research in Memory and Cognition* 9(4), 475–479,
[PDF](https://www.waddesdonschool.com/wp-content/uploads/2021/02/Desriable-Difficulties-in-theory-and-practice-Bjork-Bjork-2020.pdf))
distinguishes *storage strength* (how durably a memory is consolidated) from *retrieval strength*
(how currently accessible it is). Conditions that slow acquisition and lower in-session performance
— spacing, interleaving, testing instead of restudying — can still build more durable storage
strength, provided the difficulty is the kind that forces genuine retrieval or discrimination rather
than mere confusion. This is the mechanism cited for why interleaving both helps later retention
**and** produces a systematic metacognitive mismatch: learners predict blocking will work better and
rate it as more effective immediately afterward, exactly the pattern reported in Rohrer & Taylor
(2007) and Kornell & Bjork (2008) above. For our design, this means **students may report the pooled
puzzles as more frustrating or "worse" while the log data shows better retention** — self-reported
enjoyment and objective learning gain can diverge, and neither should be inferred from the other.

### Spacing / distributed practice
Cepeda, Pashler, Vul, Wixted & Rohrer (2006, *Psychological Bulletin* 132(3), 354–380) meta-analysed
839 effect-size estimates from 317 experiments on distributed vs. massed practice and found a
robust, well-replicated spacing benefit for verbal recall, with the finding that the optimal gap
between study episodes scales with how long you need to retain the material (short retention
intervals need short gaps; long retention intervals benefit from longer gaps)
([PDF](https://augmentingcognition.com/assets/Cepeda2006.pdf)). This is one of the most replicated
findings in the learning-science literature and is the direct support for letting a term recur
across separated boards rather than only within one: a repeated retrieval attempt after a delay
(a later board, days later) is a spaced-retrieval opportunity, not mere redundant exposure — provided
the gap is neither so short it's just re-reading nor so long the item has been fully forgotten before
the second attempt.

### Mechanism: why interleaving works when it works
Rohrer (2012, *Educational Psychology Review* 24(3), 355–367) proposes the leading mechanistic
account: interleaving helps specifically because it forces students to *discriminate* between
similar-looking concepts or problem types that are otherwise easy to confuse when practiced in
isolation ("discriminative contrast") — for example, learning which of several similar formulas
applies to which problem, a decision blocked practice never requires because the type is given by
the worksheet section ([ERIC PDF](https://files.eric.ed.gov/fulltext/ED536926.pdf)). Firth, Rivers &
Boyle (2021, *Review of Education* 9(2), 642–684), a systematic review and meta-analysis of 26
studies (17 in the quantitative synthesis), corroborate this directly: **"interleaving was found to
be of greatest use when differences between items are subtle,"** and the benefit held for both
transfer to novel items and memory of studied items, across both arts- and science-based materials
([DOI 10.1002/rev3.3266](https://bera-journals.onlinelibrary.wiley.com/doi/10.1002/rev3.3266)).

## Contested / mixed findings — boundary conditions (read this before citing the effect in the paper)

This is the section that most affects whether the project's justification is defensible as written.

**The interleaving effect is not uniform across material types, and word-based/verbal material is
the weakest and sometimes reversed case.** Brunmair & Richter (2019, *Psychological Bulletin*
145(11), 1029–1052), a multilevel meta-analysis of 59 studies / 238 effect sizes, found a moderate
overall interleaving benefit (Hedges' *g* = 0.42) but with **large heterogeneity by material type**:
visual materials such as paintings showed the largest benefit (*g* = 0.67); mathematical tasks
showed a small benefit (*g* = 0.34); expository-text and taste-discrimination studies were
non-significant; and — the finding most relevant to a crossword of terminology —
**studies using word-based material showed an *advantage for blocking* over interleaving (g = −0.39)**
([DOI 10.1037/bul0000209](https://www.ovid.com/journals/plbul/abstract/10.1037/bul0000209~similarity-matters-a-meta-analysis-of-interleaved-learning);
[PDF](https://www.uni-wuerzburg.de/fileadmin/06020400/2019/Brunmair_Richter_in_press__2019_META-ANALYSIS_OF_INTERLEAVED_LEARNING.pdf)).
This is a direct, peer-reviewed, meta-analytic counter-finding against extending the math/category/
motor-learning interleaving advantage to word/vocabulary-style material without qualification.

**The mechanism (Rohrer 2012, Firth et al. 2021) requires items to be *confusable* — similar enough
that mixing them forces useful discrimination.** Our design mixes terms from cloud computing,
blockchain, and big data — different weekly topics chosen, if anything, to be *distinct* rather than
similar. If Rohrer's discriminative-contrast account is the correct mechanism, **dissimilar terms
from unrelated topics are closer to the condition under which interleaving does nothing, or the
condition under which blocking wins (Brunmair & Richter's word-material finding), than to the
condition under which it helps.** None of the classroom RCTs (Rohrer et al. 2015, 2020) tested
short discrete vocabulary items pulled from unrelated domains; they tested interleaved *problem
types within the same broader subject* (e.g., different math procedures within one course unit).

**Second-language vocabulary evidence is mixed and thin.** A 2025 study (Libersky, Sobus, Slawny &
Kaushanskaya, *Second Language Research*) on L2 vocabulary interleaving found a benefit on a
one-week-delayed test that did not hold consistently across training schedules, and one experiment
suggested the apparent interleaving benefit was actually attributable to a spacing effect (breaks
introduced mid-task erased the group difference), not to interleaving itself
([DOI 10.1177/02676583251338768](https://journals.sagepub.com/doi/10.1177/02676583251338768)). This
is the closest published analogue to "discrete term learning" in our design, and it does not give
a clean confirmation — it raises the same confound our design has: pooling across decks changes
*both* interleaving and spacing simultaneously, and the literature has not cleanly separated which
component is doing the work in vocabulary-style tasks.

**Self-reported preference is an unreliable guide, in the opposite direction from what the literature
warns against for us.** Multiple studies above (Rohrer & Taylor 2007; Kornell & Bjork 2008) found
learners rate blocking as more effective even when interleaving produces better retention — but that
finding assumes interleaving *is* in fact superior in the given material. If word-based material is
the exception where blocking is genuinely better (Brunmair & Richter, 2019), then in our specific
case, students disliking pooled boards would not necessarily be an instance of the desirable-
difficulties mismatch — it could just be correct.

## Gaps this project could address

- No study in this search tests interleaving of **discrete terminology/definitions drawn from
  topically unrelated course units** (as opposed to interleaved problem-solving procedures within
  one subject, or interleaved vocabulary within one target language). The pilot's event log —
  correctness and completion time on pooled vs. single-deck boards, if both are ever run — would be
  a genuinely novel data point for exactly the boundary condition the meta-analytic literature
  flags as uncertain (word/verbal material).
- The L2 vocabulary literature has not cleanly separated the interleaving effect from the spacing
  effect (Libersky et al., 2025). Because our pooling changes both simultaneously (mixed decks *and*
  a term recurring across boards separated in time), the project cannot currently claim which
  mechanism, if either, is producing any observed effect — that would need a design that varies
  interleaving and spacing independently, which is out of scope for the pilot as currently planned.

## Unverified / needs checking

- Whether Firth, Rivers & Boyle (2021) classify any of their 26 included studies as vocabulary/
  terminology-only (as opposed to category, math, or motor learning) was not confirmed in this
  search — the moderator finding ("greatest use when differences between items are subtle") was
  taken from search-result summaries and secondary sources, not a full read of the paper's
  moderator table. Verify directly from the paper before citing the moderator breakdown by item
  type in the methods section.
- The Libersky et al. (2025) L2 vocabulary study's sample size and full statistical results were not
  independently verified beyond the abstract/search summary.

## What this justifies in our design, and what it does not

**Justifies:** allowing a term to recur across separated boards is supported by one of the most
replicated findings in the field (Cepeda et al., 2006) — spaced retrieval of the same item after a
delay is a well-established benefit, largely independent of the interleaving question. The 20% cap
is a reasonable operationalization of "spaced, not massed" repetition, though no cited source
specifies 20% as an optimal figure — that number is a project design choice, not a literature-derived
threshold, and should be described that way.

**Does NOT cleanly justify:** describing cross-deck pooling of dissimilar-topic terminology as
"interleaved practice" in the strong sense the math/category/motor-learning literature supports.
The best mechanistic account available (Rohrer, 2012; Firth et al., 2021) predicts interleaving
helps most when mixed items are *confusable*, and the one meta-analysis that isolates material type
(Brunmair & Richter, 2019) finds **word-based material is the one category where blocking beat
interleaving**. Cloud computing, blockchain, and big data terms are, if anything, selected to be
topically distinct, which is closer to the profile where the mechanism is not expected to apply than
to the profile where it is. The paper's methods section should state the justification narrowly —
"spaced repetition of terms across boards is supported by the distributed-practice literature;
whether cross-topic term pooling constitutes helpful interleaving in the Rohrer/Bjork sense is an
open, testable question rather than an established result" — rather than presenting interleaving as
settled support for the pooling design.

## Sources

1. Rohrer, D., & Taylor, K. (2007). The shuffling of mathematics problems improves learning.
   *Instructional Science*, 35(6), 481–498.
   http://uweb.cas.usf.edu/~drohrer/pdfs/Rohrer&Taylor2007IS.pdf
2. Taylor, K., & Rohrer, D. (2010). The effects of interleaved practice. *Applied Cognitive
   Psychology*, 24(6), 837–848. http://uweb.cas.usf.edu/~drohrer/pdfs/Taylor&Rohrer2010ACP.pdf
3. Rohrer, D., Dedrick, R. F., & Stershic, S. (2015). Interleaved practice improves mathematics
   learning. *Journal of Educational Psychology*, 107(3), 900–908.
   http://uweb.cas.usf.edu/~drohrer/pdfs/Rohrer_et_al_2015JEdPsych.pdf
4. Rohrer, D., Dedrick, R. F., Hartwig, M. K., & Cheung, C.-N. (2020). A randomized controlled trial
   of interleaved mathematics practice. *Journal of Educational Psychology*, 112(1), 40–52.
   https://gwern.net/doc/psychology/spaced-repetition/2019-rohrer.pdf
5. Kornell, N., & Bjork, R. A. (2008). Learning concepts and categories: Is spacing the "enemy of
   induction"? *Psychological Science*, 19(6), 585–592.
   https://www.researchgate.net/publication/5277058_Learning_Concepts_and_Categories_Is_Spacing_the_Enemy_of_Induction
6. Dunlosky, J., Rawson, K. A., Marsh, E. J., Nathan, M. J., & Willingham, D. T. (2013). Improving
   students' learning with effective learning techniques: Promising directions from cognitive and
   educational psychology. *Psychological Science in the Public Interest*, 14(1), 4–58.
   https://journals.sagepub.com/doi/abs/10.1177/1529100612453266 ; PubMed 26173288
7. Bjork, E. L., & Bjork, R. A. (2011). Making things hard on yourself, but in a good way: Creating
   desirable difficulties to enhance learning. In M. A. Gernsbacher et al. (Eds.), *Psychology and
   the Real World* (pp. 56–64). Worth Publishers.
   https://bjorklab.psych.ucla.edu/wp-content/uploads/sites/13/2016/04/EBjork_RBjork_2011.pdf
8. Bjork, R. A., & Bjork, E. L. (2020). Desirable difficulties in theory and practice. *Journal of
   Applied Research in Memory and Cognition*, 9(4), 475–479.
   https://www.waddesdonschool.com/wp-content/uploads/2021/02/Desriable-Difficulties-in-theory-and-practice-Bjork-Bjork-2020.pdf
9. Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006). Distributed practice in
   verbal recall tasks: A review and quantitative synthesis. *Psychological Bulletin*, 132(3),
   354–380. https://augmentingcognition.com/assets/Cepeda2006.pdf
10. Rohrer, D. (2012). Interleaving helps students distinguish among similar concepts. *Educational
    Psychology Review*, 24(3), 355–367. https://files.eric.ed.gov/fulltext/ED536926.pdf
11. Firth, J., Rivers, I., & Boyle, J. (2021). A systematic review of interleaving as a concept
    learning strategy. *Review of Education*, 9(2), 642–684.
    https://bera-journals.onlinelibrary.wiley.com/doi/10.1002/rev3.3266
12. Brunmair, M., & Richter, T. (2019). Similarity matters: A meta-analysis of interleaved learning
    and its moderators. *Psychological Bulletin*, 145(11), 1029–1052.
    https://www.ovid.com/journals/plbul/abstract/10.1037/bul0000209~similarity-matters-a-meta-analysis-of-interleaved-learning
    ; preprint PDF:
    https://www.uni-wuerzburg.de/fileadmin/06020400/2019/Brunmair_Richter_in_press__2019_META-ANALYSIS_OF_INTERLEAVED_LEARNING.pdf
13. Libersky, E., Sobus, S., Slawny, C., & Kaushanskaya, M. (2025). The effects of interleaving and
    rest on L2 vocabulary learning. *Second Language Research*.
    https://journals.sagepub.com/doi/10.1177/02676583251338768
