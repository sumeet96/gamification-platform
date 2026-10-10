# Supervisor Decision: Section-Based Timer Arms and Separate Section Leaderboards (10 October 2026)

**Participants:** Prof. Harshit Singh (Supervisor), Sumeet Mohanty (Researcher / User)  
**Channel:** WhatsApp  
**Date:** 10 October 2026  
**Context:** Following testing of the student login experience where the supervisor observed different timer behaviors across student accounts (some timed with countdown badges, some untimed), the supervisor directed that random individual assignment within the same physical classroom section creates spillover/cross-talk and confusion. The supervisor instructed that timer conditions must be split cleanly across non-interacting groups (the two class sections: Section A and Section B) with instructor portal controls, and confirmed dedicated separate leaderboards per section.

---

## Verbatim Transcript

```text
[12:50 PM, 10/10/2026] Sumeet Mohanty:
Alright Professor, understood! Before I change the code, I just wanted to confirm the exact workflow:
- Are the two non-interacting groups our two class sections (Section A and Section B)?
- Do you want a control in the instructor portal where you can select whether Section A gets Timed or Untimed for a certain release, and similarly set Section B?
- This will apply across all the games so every student in a given section gets the exact same rules.
Let me know if this is what you'd like!

[1:03 PM, 10/10/2026] Sumeet Mohanty:
One quick follow-up on the leaderboard:
Currently, the leaderboard ranks timed and untimed players separately so no one has an unfair time advantage.
If we split the conditions by section, should each section have its own dedicated leaderboard?
- Section-specific leaderboard (Recommended): Section A students only compete against Section A, and Section B against Section B. This keeps rankings completely fair within each classroom, especially if one section is timed and the other is untimed.
- Single combined leaderboard: One overall board ranking all ~110 students across both sections together.
Which of the two do you prefer for the class?

[1:10 PM, 10/10/2026] Prof Harshit Singh XLRI:
Alright Professor, understood! Before I change the code, I just wanted to confirm the exact workflow:
Are the two non-interacting groups our two class sections (Section A and Section B)?
Do you want a control in the instructor portal where you can select whether Section A gets Timed or Untimed for a certain release, and similarly set Section B?
This will apply across all the games so every student in a given section gets the exact same rules.
Let me know if this is what you'd like!
This is correct.

[1:11 PM, 10/10/2026] Prof Harshit Singh XLRI:
One quick follow-up on the leaderboard:
Currently, the leaderboard ranks timed and untimed players separately so no one has an unfair time advantage.
If we split the conditions by section, should each section have its own dedicated leaderboard?
Section-specific leaderboard (Recommended): Section A students only compete against Section A, and Section B against Section B. This keeps rankings completely fair within each classroom, especially if one section is timed and the other is untimed.
Single combined leaderboard: One overall board ranking all ~110 students across both sections together.
Which of the two do you prefer for the class?
Seperate leaderboard is preferred - hence, separate leaderboard for 2 sections and timer toggle for both section A and section B individually
```

---

## Architectural & Research Rulings

1. **Non-interacting treatment groups:** The class sections (`Section A` and `Section B`) are the non-interacting experimental strata.
2. **Section timer control:** The instructor portal provides controls to set `Section A` as Timed (`time-tight`) or Untimed (`time-off`), and `Section B` as Timed (`time-tight`) or Untimed (`time-off`) individually.
3. **Uniform section experience:** All students within a given section receive the identical timer condition across all timed games (`quiz`, `match`, `choose-word`, `crossword`). `connections` remains untimed (`lever: 'none'`) for all students.
4. **Dedicated section leaderboards:** Standings are partitioned strictly by section. Section A students only compete against Section A students, and Section B students only compete against Section B students.
5. **Research provenance:** Historical telemetry and previous scoring versions (`v1`–`v5`) remain intact. Section-partitioned leaderboards are versioned as `v6`.
