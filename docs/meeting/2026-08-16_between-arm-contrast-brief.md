# Decision brief: the between-arm experimental contrast

For: Prof. Singh. Revised 16 Aug 2026. Supersedes the 10 Aug draft, which was never sent.

## The one decision needed

How do we compare students who get one version of the games against students who get another? This is
the study's independent variable, and it is **still undefined**. Everything below exists to get one
decision made before the pilot starts.

This was raised in the 11 Aug call — "how would we distribute [students into test groups]" — and the
conversation moved on without answering it. That is the gap this brief exists to close.

## What changed since the 10 Aug draft

Two things, and the first one matters most.

**A contrast now exists in the code, and nobody has approved it.** Since 15 Aug, each student is
randomly assigned at signup to one of two arms: `time-tight` or `time-generous`. Generous is a 2×
dilation of the same clock — both arms get a timer, one simply gets twice as long. The assignment is
recorded at the moment it is made, and it is one-shot per student.

This was built because the alternative was drifting into a single condition by default. It is a
working, defensible design. But it was an engineering decision taken to keep the build moving, **not a
research decision you signed off**, and it is not one of the four options put to you on 10 Aug. It is
a *dose* contrast — more time pressure versus less — rather than the presence-or-absence contrast the
earlier draft described.

**The cohort is confirmed at 110 students**, one course, starting September.

## Where things stand otherwise

The original design gave each student exactly one adaptivity lever — adaptive difficulty or time
pressure, never both — and that assignment was to be the independent variable.

Adaptive difficulty was reported as shelved in the 4 Aug call by the student running the build,
without objection at the time. That is weaker than a ruling you made, and it has not been treated as
final. The machinery was deliberately kept rather than deleted.

Of the games now live, most carry the time lever, Connections carries no lever at all and is an
engagement feature rather than a study arm, and the crossword was given a time-only lever because
there is no way to vary difficulty on a single fixed, pre-authored grid without asserting a difficulty
level rather than measuring one — which the project's own rules forbid.

## Why pre/post testing alone is not enough

The proposal discussed informally: test students once before the games are introduced and once after,
and compare.

That is a necessary measure but not by itself a comparison. With everyone in one group, roughly 20
sessions of the course sit between the two tests — any improvement is explained just as well by having
taken the course as by the games, and partly by the pre-test itself teaching students what will be
asked.

The fix is to combine the two: everyone sits both tests, and students are also split into arms. The
comparison becomes the *difference in improvement between arms*, which holds the course constant since
every student sat through the same teaching either way.

One variant worth setting aside: splitting by course section rather than by student. With only a
handful of sections, the section becomes the unit of comparison, and time of day, section placement
and cross-talk between students all get tangled up with the games. Better to randomise within section
and treat section as a control variable.

## The options

**1. Keep the time-dose contrast that is now built** (tight vs generous, 2× apart). Already working
and already collecting data. It answers a narrower question than the original design — how much time
pressure helps, not which form of adaptivity works better — but it is real, it is randomised, and it
costs nothing more to run.

**2. Revive adaptive difficulty as the second arm.** This answers the more interesting question. It is
**not** the cheap option, contrary to what the 10 Aug draft said: it depends on having a validated way
to rank questions by difficulty, and that calibration work is still open. Difficulty in this project
is empirical, never asserted, so this cannot be shortcut.

**3. Stagger by group: half the students get the games in the first part of term, the other half in
the second, with tests at start, middle and end.** The strongest design of the realistic options, and
fair to everyone since nobody is denied the games, only sequenced. Costs real build time — access has
to be turned on and off by group and date — and that time is now short.

**4. Drop the controlled comparison deliberately** and frame this as an evaluation of a designed
artifact rather than a trial of a hypothesis. A legitimate choice: this kind of research does not
require a randomised comparison, and the per-question log supports substantial descriptive and
correlational analysis on its own. The condition is that it has to be a stated choice written into the
method, not what happens because nobody decided.

Option 4 is still where we land by default. The difference from 10 Aug is that we would now land there
*with* a randomised contrast sitting unused in the data.

## Three things that need your sign-off regardless

These shape what the paper can claim, and they are the specific questions the built design raises:

1. **Dose rather than presence/absence.** Both arms get a timer; they differ in how much time. Is
   comparing two active conditions acceptable, or does the study need a no-timer arm?
2. **The 2× magnitude.** Is twice as long the right separation? Too small and the arms are
   indistinguishable; too large and the tight arm stops being a learning task.
3. **Crossword's net score is arm-confounded by design** — its time bonus depends on the clock, so the
   arms are not comparable on it. Primary outcomes must therefore be timer-independent measures. This
   is a constraint on analysis, not a bug, but it needs to be acknowledged now rather than discovered
   later.

## Recommendation

Split by student rather than by section; use pre/post as the outcome measure; treat the per-question
log as the better-powered measure alongside it.

One caution on power: 110 students split two ways is ~55 per arm, which is thin for detecting a
difference in *test scores* between two active interventions. Engagement is measured continuously —
many observations per student — so it will show a clearer signal sooner. If the headline claim is
meant to be about learning outcomes rather than engagement, that argues for option 3, which uses each
student as their own control.

Two things this needs regardless of the option chosen: the pre- and post-tests must be equivalent in
difficulty (the same questions twice teaches the test; different questions risks comparing apples to
oranges), and each student's arm must be recorded at the moment it is assigned — which the current
build already does.

## Questions

1. Which of the four options?
2. Do you accept the three sign-off items above, or does any need changing?
3. How many sections are there, roughly how many students in each, and are students placed into
   sections or do they choose?
4. Do you teach every section yourself, and do they meet at different times?
5. Do all sections sit the same tests on the same schedule?
6. Does a design where one group gets the games later than another need ethics/IRB sign-off?

## Timeline

The pilot starts mid-September 2026. Option 3 needs build time before then; option 2 needs the
difficulty-calibration work finished first.

**The hard deadline is the first real student signup, not the course start.** Arm assignment happens
once per student and cannot be redone afterwards without destroying the contrast. The pilot database
is deliberately empty today, so that line has not been crossed — but it is crossed the moment students
start creating accounts, and everything above becomes unchangeable at that point.
