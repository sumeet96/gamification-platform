# Decision brief: the between-arm experimental contrast

> **SUPERSEDED — do not send.** Replaced by `2026-08-16_between-arm-contrast-brief.md`. This draft was
> never sent, and it is wrong in two ways that matter: it calls reviving adaptive difficulty the
> "cheapest" option (it is not — it depends on difficulty calibration, which is still open), and it
> predates the time-dose contrast built on 15 Aug, so none of its four options describes what the code
> actually does today. Kept for the record only.

For: Prof. Singh. Prepared: 10 Aug 2026, for discussion this week.

## The one decision needed

How do we compare students who get the games against students who don't (or who get a different
version of them)? This is the study's independent variable, and it is currently undefined. Everything
below exists to get one decision out of this meeting.

## Where things stand

The original design gave each student exactly one adaptivity lever — adaptive difficulty or time
pressure, never both — and that assignment *was* the independent variable: one group's questions get
harder or easier as they play, the other group's clock gets tighter or looser instead.

Adaptive difficulty was reported as shelved, in the 4 Aug call, by the student running the build,
without objection from you at the time. That is weaker than a ruling you made — it is a report you
did not push back on — and it has not been treated as final.

This contrast was the single item flagged as most important going into the 4 Aug meeting, and it did
not come up at all. No arms, no independent variable, no difficulty-versus-time split anywhere in that
conversation. Meanwhile the build has kept moving: since 4 Aug, four more games have shipped or been
substantially reworked. Of the six games now live, four still carry the original either/or lever, one
(Connections, a tile-matching game) carries no lever at all and is an engagement feature rather than a
study arm, and the newest (a crossword) was given a time-only lever on 8 Aug, because there is no way
to vary difficulty on a single fixed, pre-authored puzzle grid without simply asserting a difficulty
level rather than measuring one — which the project's own rules forbid.

Net effect: build work is quietly settling into a single condition (time pressure) by default, one
game at a time, without that ever being chosen. If nothing changes, there is no contrast — only a
well-instrumented app.

## The proposal on the table, and why it needs one more piece

The proposal discussed informally: test students once before the games are introduced and once after,
and compare scores and engagement.

That is a necessary measure, but it is not by itself a comparison. With everyone in one group, roughly
20 sessions of the course sit between the two tests — any improvement is explained just as well by
having taken the course as by the games, and partly by the pre-test itself teaching students what will
be asked. Pre/post tells you whether learning happened. It does not tell you whether the games caused
it.

The fix is to combine the two ideas: everyone sits both tests, but students are also split into arms.
The comparison becomes the *difference in improvement between arms* — which holds the course itself
constant, since every student sat through the same teaching either way.

One variant worth naming and setting aside: splitting by course section (one section gets the games,
another doesn't) rather than by student. With only a handful of sections, the section itself becomes
the unit of comparison, and time of day, which section a student ended up in, and possible
cross-talk between students in different sections all get tangled up with the games themselves. Better
to randomise students within each section and treat the section as a control variable, not the
intervention.

## The options

**1. Revive adaptive difficulty as the second arm.** Cheapest to build — the machinery was
deliberately kept, not deleted, when it was set aside. It depends on having a working way to rank
questions by difficulty, which is a separate, still-open piece of work.

**2. Time pressure versus no lever at all.** Simple and buildable immediately, but it answers a
smaller question — whether time pressure helps, not which form of adaptivity works better.

**3. Stagger by group or section: half the students get the games in the first part of term, the
other half in the second, with a test at the start, middle and end.** The strongest design of the
three that are realistic, and fair to everyone since nobody is denied the games, only sequenced. Costs
real build time: access has to be turned on and off by group and date.

**4. Drop the controlled comparison deliberately and frame this as an evaluation of a designed
artifact rather than a trial of a hypothesis.** A legitimate choice — this kind of research does not
require a randomised comparison, and the detailed per-question data being logged supports a lot of
descriptive and correlational analysis on its own. The condition is that this has to be a stated
choice written into the method, not the thing that happens by default because nobody decided.

Option 4 is where we end up if no decision is made here. The risk is arriving at it in September
without having chosen it on purpose.

## Recommendation

Split students by student, not by section, into two arms; use pre/post as the outcome measure; and
treat the per-question log as the better-powered measure alongside it. One caution: 60–120 students
split two ways is 30–60 per arm, which is thin for detecting a difference in test scores between two
active interventions. Engagement, by contrast, is measured continuously — many observations per
student — so it will show a clearer signal sooner.

Two things this needs regardless of which option is chosen: the pre- and post-tests must be
equivalent in difficulty (the same questions twice teaches the test; different questions risks
comparing apples to oranges), and each student's arm has to be recorded at the moment it is assigned,
not worked out afterwards.

## Questions

1. Which of the four options?
2. How many sections are there, roughly how many students in each, and are students placed into
   sections or do they choose?
3. Do you teach every section yourself, and do they meet at different times?
4. Do all sections sit the same tests on the same schedule?
5. Does a design where one group gets the games later than another need ethics/IRB sign-off?

## Timeline

The pilot starts mid-September 2026. Options 1 and 3 both need build time before then — the sooner
this is decided, the more of that time is available.
