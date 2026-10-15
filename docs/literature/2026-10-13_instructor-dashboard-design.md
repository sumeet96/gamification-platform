# Instructor dashboard design: source notes

Accessed 13 October 2026. Purpose: inform an after-class review interface for this platform. These are design inputs, not evidence that the proposed interface improves learning. No student data was sent to search services.

## Teacher involvement and interpretation

- **Mejia-Domenzain et al. (2023), Visualizing Self-Regulated Learner Profiles in Dashboards: Design Insights from Teachers.** [Paper abstract](https://arxiv.org/abs/2305.16851). The authors evaluated the usability/actionability of FlippED in semi-structured interviews with ten university teachers. Teachers identified potential interventions and course modifications. This is formative design evidence, not an experimental demonstration of learning gains. Read at abstract level for this review.
- **Co-designing, developing, and implementing multiple learning analytics dashboards for data-driven decision-making in education: a design-based research approach.** [Full article](https://link.springer.com/article/10.1007/s11423-025-10577-9). A study involving 25 teachers in three Swedish municipalities describes iterative design changes, including simplified navigation and labels explaining data origins. The context is grades 4–6; transfer to an XLRI professor is a design hypothesis requiring local evaluation. Relevant passages: Participants and intervention; design iterations; Co-design of MLADs; Transferable design principles.

Design inference: test whether the professor can correctly interpret coverage, identify an appropriate follow-up, and generate a correctly scoped report. Do not evaluate the redesign on attractiveness alone.

## Product examples

- **Canvas Course Analytics: weekly activity table.** [Official instructor guide](https://community.instructure.com/en/kb/articles/660634-how-do-i-view-weekly-online-activity-analytics-in-a-data-table-in-course-analytics). Distinguishes page views from participations, explains weekly periods, refresh timing, exclusions, and CSV export. Borrow explicit observation definitions and report scope. Do not copy the exclusion of never-participating students: this platform needs their roster rows for onboarding follow-up.
- **ASSISTments Common Wrong Answers.** [Official product explanation](https://www.assistments.org/blog-posts/turn-every-mistake-into-a-teaching-win-with-common-wrong-answers). Connects answer patterns to question review, discussion, and feedback; its documented feature uses three or more students giving the same wrong answer. Borrow the observation-to-review interaction. That product rule is not a validated minimum sample threshold for this platform and must not be imported as one.

## Visual encoding and item interpretation

- **Page Laubheimer, Nielsen Norman Group (2017), Dashboards: Making Charts and Graphs Easier to Understand.** [Article](https://www.nngroup.com/articles/dashboards-preattentive/). Recommends length and position for rapid quantitative comparison and treats color as supporting categorical information. Design application: compact aligned bars and count labels instead of the large participation donut; restrained status color; details on demand. This is practitioner guidance, not a platform-specific experiment.
- **University of Washington, Understanding Item Analyses.** [Institutional assessment guide](https://www.washington.edu/assessment/scanning-scoring/scoring/reports/item-analysis/). Item statistics describe responses in a particular test/population and require contextual interpretation; they can help improve items. Design application: a wrong-answer pattern should support inspection of the question, key, source, and response conditions before attributing a misconception to students.

## Proposed claims and their status

- “This redesign will reduce interpretation time”: **unverified**, evaluate with the professor.
- “A count-first display will make small samples more apparent”: design hypothesis informed by the sources, not a measured result here.
- “Gameplay accuracy measures mastery”: **not established** by this review or this codebase's aggregate calculations.
- “Timer differences caused a section accuracy difference”: **not established**; the current display is descriptive and uses current settings against historical data.
- No universal n threshold, risk score, learning-gain estimate, or psychometric classification is validated by these sources for this deployment.
