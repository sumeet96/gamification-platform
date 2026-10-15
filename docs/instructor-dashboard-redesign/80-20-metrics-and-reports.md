# The professor's 80:20 view

15 October 2026. Applies to the after-class instructor dashboard and newly prepared class/student reports. This supersedes the previous report presentation, not the recorded event definitions, scoring or study design.

## What earns space in the main view

The first reading should answer: who practised, what did they answer correctly, and which actual questions are worth revisiting? Every headline needs a clear count and population. A technically correct metric earns no space merely because it is available.

- **Students who practised / roster.** Unique current-roster students with accepted gameplay interactions under the selected date, section, release and format filters. This tells the professor how much of the course the platform activity covers. It is the coverage context for the other results. Show `8 / 111`, not an isolated `7%`. It is not a count of students who attended class.
- **Correct answers / checked answers.** Show the percentage once, with the numerator/denominator and number of responding students nearby. `52% · 11 of 21 checked answers correct` is one result, not four KPIs. A response without recorded correctness is unscored, not incorrect. When all responses are unscored, show `Not scored` and the unscored count.
- **First answers.** The first submitted response to the same immutable item by that student, within the course and response-format family. Default to this for a reading less influenced by retries. Quiz normal/rapid share a family. Match and Choose Word use separate families because they are different tasks using shared term IDs. This is first recorded response, not proof of a never-seen question.
- **Questions to revisit.** The actual question, number marked incorrect, number of distinct students, keyed answer and recorded choices. This is more useful for a teaching follow-up than another average. Class reports select up to three questions from the dashboard review candidates; this is a review list, not a claim of comprehensive topic diagnosis. All/repeat views retain distinct-student counts so one student's retries cannot look like class consensus.
- **Individual student follow-up.** Show that student's actual missed questions and recorded selections. Never substitute the class's review list. Student reports show up to five questions, disclose when more were missed, and give a last-practised date. No personality, cognition or readiness judgment is generated.

## What the other metrics mean, and where they belong

- **Enrolled roster:** the current course list, useful as the participation denominator. Keep the count beside participation rather than another large card.
- **Joined / claimed accounts:** roster entries linked to accounts. Useful for onboarding when many have not joined. The participation graphic and account filters retain it. Joining alone is not practice.
- **Joined but no practice:** linked accounts with no accepted interaction under these filters. Useful for deciding whether the issue is onboarding or use of the app. Avoid an invented risk label.
- **All answers:** includes retries. Useful for practice volume and examining what happened after the first response. It should not silently replace the first-answer default.
- **Repeat answers:** responses after the first in the same format family. Useful as a selectable view, not evidence of learning gain or persistence by itself.
- **Distinct questions/items:** breadth of practice, rather than the number of clicks or repeat answers. Keep it in student activity context. Use 'items' for term games and 'questions' for Quiz.
- **Retry ratio:** submitted answers divided by distinct items, when available. Useful for investigating replay behavior, but weak as a professor-facing headline. Keep it out of the reports' main reading flow.
- **Student accuracy bars:** percent correct for each responding student, with the actual correct/checked counts. With up to eight respondents, labelled individual bars are easier to read than a five-bin population chart. Eight is a layout choice, not a statistical adequacy threshold.
- **Distribution bins:** counts of students in percent-correct ranges. Useful when there are enough individual rows to make grouping easier to scan. They are not grade bands or mastery categories. Exclude students with no checked answers and state how many were excluded.
- **Mean student accuracy:** the average of individual student percentages. Each student has equal weight. It can differ from overall answer accuracy because students answer different numbers of questions. There is no need to foreground both in the professor's report.
- **Median student accuracy:** the middle student percentage after ordering the observed rates. It is another summary of the same small set. It does not justify a large badge when only three students responded. Retain the calculation for analysis, remove it from the professor's default report.
- **Standard deviation / sigma:** the spread of the observed student percentages around their mean. Its units here are percentage points. It does not identify the question to revisit or the student to contact, so it leaves the professor's report.
- **IQR:** the difference between the 75th and 25th percentile of the observed student percentages; the span of the middle half of those rates. Its units are also percentage points. It adds little to a three-person example and previously made the visual overlap. Retain it for analysis, remove it from the report.
- **Board starts:** server-issued board attempts opened in the selected period. A start alone does not establish human participation.
- **Solved, unsolved and expired boards:** separate ending outcomes. Show them in game detail. 'Boards solved' is the correct label for the student field that counts only successful endings; 'boards completed' was too broad.
- **Open boards:** starts in the selected period that remain open at the report's as-of timestamp. Keep this separate from endings in the period, which may belong to older starts.
- **Interaction event records:** accepted event rows, not a reconstructed count of physical actions. Multiple rows may represent one action. Keep these technical units in activity detail.
- **Game points:** recorded reward points, useful inside the game context. They are not course grades and are not needed on the student report.
- **Section comparison:** a contextual view of participation and answers for different sections. Keep it available under additional activity detail; no generated causal timer interpretation.
- **Timer settings / recorded exposure:** current configuration and observed event-time exposure answer different research/administration questions. Preserve both, but neither belongs in the main student practice report.
- **Last practised / daily activity:** recency and the number of interacting students by date. Useful for follow-up and checking use after teaching. Retain last practised on student reports and the timeline under activity detail. A missing date is a missing record, not a diagnosis.
- **Unscored answers, unavailable selections and provenance:** necessary when they affect interpretation. Show nonzero scoring/selection gaps with the affected result. Put full bounds, version, release identifiers and current-roster caveats in Report details. The printable footer retains filters, data-through and calculation version.

## Revised class report

Two distinct headline measures: students who practised, and the selected answer accuracy with its checked-answer and student counts. The first section contains actual questions to revisit. A short student result display follows; few respondents get individual bars, larger sets get plain horizontal count bars. Section participation appears when more than one section is represented. Correct questions are not manufactured into a review list.

Connections/Crossword reports use board facts rather than a spurious Quiz accuracy card. Match/Choose Word retain format-specific checked-answer measures; MCQ choice review is not invented for those formats.

The report does not say 'These are descriptive statistics', 'No trait or cognitive diagnosis...', 'missing learning denominator', 'scoped response evidence' or 'accepted human gameplay'. No statistics lesson, generic advice or automatic model commentary appears in the main reading flow.

## Revised student report

Student name is the heading; roll, section and course are the identity line. A single answer result and last-practised date replace the repeated cards/gauge. Missed questions contain the actual recorded choice and correct answer. Missing/invalid choices remain explicit. A keyed-correct selection nevertheless scored incorrect is labelled as that recorded discrepancy rather than silently called a wrong choice. Short practice context follows, with boards solved and submitted answers where relevant. Board-only formats omit irrelevant answer prose.

The design uses a compact, light printable page, aligned text/count rows, restrained bars and whole percentages. New reports use structured HTML rows rather than annotation-heavy SVG. Technical provenance remains signed and stored, with screen details collapsed and compact provenance retained in print. Previously saved reports remain unchanged; prepare a new report to get the revised layout.

## Release cleanup

The professor's request is decluttering. The supported product action is **Archive**: remove an inactive terminal release from the working list while retaining its source, content and student history. The secondary area is **Archived releases**, with **Restore**. Active releases and work still being prepared remain visible.

The old permanent-purge path was unnecessary and conflicted with the existing retention trigger. It has been removed from the application and new schema source. Existing installed legacy functions are not dropped; the no-delete protection remains intact. Archive and reactivation use the same course-then-release locking order. Additive migration `db/060_release_archive_safety.sql` repairs the archive function and prevents publication from activating an archived release. It passed isolated concurrency controls and is now applied and catalog-verified on production before app release. See [release verification](../reviews/2026-10-15_instructor-release-verification.md).
