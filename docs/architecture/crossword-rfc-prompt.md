# Crossword RFC — multi-model deliberation prompt

Paste everything below the line into ChatGPT, Claude, Gemini, DeepSeek, and Kimi separately.
Collect the five answers, then synthesise. The output format at the end is deliberately fixed so the
five replies are directly comparable section by section.

Written 4 Aug 2026. If the between-arm experimental contrast has since been decided, fill in §4.2
before sending — it is the one slot that changes the answer materially.

---------------------------- COPY EVERYTHING BELOW THIS LINE ----------------------------

You are acting as a systems architect and a research-methods critic at the same time. I want a
reasoned architecture proposal, not encouragement. If the premise of this request is wrong, say so
in the first section and then still give me the best version of what I asked for.

## 1. What this is

I am building a gamified adaptive-learning web platform as a **Design Science Research** artifact for
a management-school course pilot. The dashboard is the spine; each game is a tile in it. Roughly
60–120 postgraduate students will use it across ~20 sessions of a Digital Transformation course
starting mid-September 2026. Per-question event logging is the research dataset — the app is the
instrument, not the product.

Three games are live: a multiple-choice quiz, match-the-following, and choose-the-right-word.
Fill-in-the-blanks is specced but unbuilt. Wordle is specced and probably dead (see §3.3).

**I want to build a crossword next.** My stated reason: our course terminology is overwhelmingly
phrasal, and I believe a crossword accommodates multi-word terms more naturally than the
word-shaped games do. **Challenge that reason before you accept it.**

## 2. The technical system as it exists

- **Stack:** Next.js 16 (App Router), React 19, Tailwind v4, TypeScript. Neon serverless Postgres
  over an HTTP driver — **no transactions available**. Vercel Hobby hosting. Node's built-in test
  runner only (`node --test`); adding Jest/Vitest/Playwright-as-a-dependency is out of scope.
  ~190 tests currently pass.
- **A single game registry** is the source of truth for what games exist and how each scores. Every
  game declares: the content primitive it consumes, whether it supports the adaptivity lever, whether
  it adapts at **item** or **board** granularity, and a points shape. Three points shapes exist today:
  flat per-answer (`correct`/`wrong`), guess-count (Wordle), and board-grained
  (`perPair`/`perfectBonus`/`floorAtOrBelow`/`floorPenalty`). Nothing outside the registry may
  hardcode a point value.
- **Scoring is server-side and the answer key never reaches the browser.** This is a hard rule; it
  was violated once and had to be fixed. Any crossword design must explain how the client renders a
  grid without being told the letters in it.
- **Concurrency defence is structural, not procedural.** Because the HTTP driver has no transactions,
  a check-then-insert dedupe is not atomic — we make the INSERT itself the lock with partial unique
  indexes, and repeat submissions return an idempotent 409 that reads back the stored result rather
  than recomputing it. A 12-way concurrent POST salvo is part of our acceptance testing.
- **Content items are retired, never deleted** — the event log references them by foreign key and is
  append-only research data.
- **Item selection is least-recently-served soft ranking**, with difficulty distance as a tiebreak
  only when enough calibrated rows exist, and hard de-duplication only *within* a round. We tried
  hard whole-history exclusion once; it permanently locked a student out of a game after exactly 8
  boards. Recency reorders, it never excludes.

## 3. The content layer — read this part carefully, it is where the design lives

All games read one normalised `content_items` table. Two kinds exist: `mcq` and `term_definition`.
A `term_definition` row carries: `term`, `clue` (a definitional sentence, ~85–180 characters),
`distractors` (3 wrong answers, generated not selected), an optional `example_sentence`, a
`variants` array (currently empty everywhere), a `subject`, a 1–5 `difficulty`, and provenance.

### 3.1 The actual live corpus — all 34 rows

This is everything the crossword would have to be built from today. The number is the entry length
with spaces, hyphens and parentheticals stripped, i.e. the number of grid cells it would occupy.

**Digital Transformation (25 rows):**
Inception 9 · User story 9 · Empathy Map 10 · Story cards 10 · User Journey 11 · Release Wall 11 ·
Standup Meeting 14 · Stakeholder Map 14 · Thin Slice teams 14 · Technical Vision 15 ·
Priority Analysis 16 · Pain Point Analysis 17 · Risk Factor Analysis 18 · Extreme Programming (XP) 18 ·
Digital transformation 21 · Minimum Viable Products (MVPs) 21 ·
Build-Measure-Learn model 22 · Agile innovation process 22 · Coarse-grained Story Maps 22 ·
Technical Vision Analysis 23 · Agile software development 24 · Lean and agile delivery model 25 ·
Waterfall Software Development 28 · Cross-functional Demand Analysis 29 ·
Product Wall for Information Sharing 32

**International Management (9 rows):**
Global footprint 15 · Cultural Adaptation 18 · Globalization journey 20 · CAGE Distance Framework 21 ·
Future of Trade Forecast 21 · Gravity Model of Trade Flow 23 · Applications of CAGE Framework 27 ·
Language Complexity in Market Entry 31 · CAGE Framework for Different Industries 35

### 3.2 What that corpus does to a crossword

State plainly whether you think these are fatal, survivable, or solvable:

1. **Length distribution is the inverse of what a crossword wants.** Crossword grids live on 3–7
   letter fill. Our **shortest entry is 9 letters** and the **median is ~21**. Only 4 of 34 entries
   are 11 letters or shorter. A standard 15×15 grid cannot physically hold 12 of these.
2. **Only 1 of 34 terms is a single word** (`Inception`, 9 letters — which is also why Wordle died).
3. **Near-duplicate entries.** `Technical Vision` and `Technical Vision Analysis`;
   `CAGE Distance Framework`, `Applications of CAGE Framework`, and
   `CAGE Framework for Different Industries`. Three overlapping CAGE entries in one grid is both a
   clue-ambiguity problem and a fill problem.
4. **Dirty surface forms.** Parentheticals (`Extreme Programming (XP)`,
   `Minimum Viable Products (MVPs)`), hyphens (`Build-Measure-Learn model`,
   `Cross-functional Demand Analysis`), inconsistent casing (`Digital transformation` vs
   `Cultural Adaptation`), and inconsistent pluralisation (`Story cards`, `Thin Slice teams`).
   Normalisation is lossy and irreversible — decide where it belongs.
5. **Pool size.** 25 + 9 rows, and a subject-mixed grid is not acceptable (our match game already
   enforces one subject per board). International Management can realistically fund **very few**
   distinct grids before repeating. Students already notice repetition in the existing games.
6. **`variants` is unusable here.** In a crossword the answer *is* the letter string that fits the
   grid, so alternate accepted spellings cannot exist. Any game needing variant tolerance loses it.

### 3.3 Why the corpus looks like this, and whether more of it helps

Terms are LLM-generated from the professor's lecture PDFs by a two-stage pipeline: a glossary pass
asks only what a deck teaches (no quota, empty is a valid answer), then items are written from that
glossary. This replaced a single-call-per-page flow that manufactured chart captions as fake terms.
Items are screened before they are written to the database by making a small local model attempt them.

**More decks will produce more terms, but they will have the same shape** — management pedagogy
teaches phrasal constructs (`Minimum Viable Product`, `CAGE Distance Framework`), not a lexicon of
short words. Do not assume the length problem is a sample-size problem. Say so if you think it is.

## 4. The research frame — this constrains the design more than the tech does

### 4.1 Adaptivity levers

Students were originally each assigned exactly one lever — **adaptive difficulty** (item difficulty
ramps with performance) or **time pressure** (the clock tightens with a correct streak) — never both.
This is enforced by a single resolver function that returns a `(difficulty, timeLimit)` pair with
exactly one field tracking performance and the other pinned; games never branch on the lever
themselves. Time pressure has two profiles: **item-grained** (10s base, 5s floor, −2s per correct)
and **board-grained** (90s base, 45s floor, −15s per correct board). All these numbers are
placeholders awaiting sign-off.

The professor has since **dropped the adaptive-difficulty lever** — difficulty tagging proved hard —
and every student is to get time pressure.

### 4.2 The consequence, and the question you must design around

**FILL THIS IN BEFORE SENDING IF IT HAS BEEN RESOLVED. If it is still blank, treat the between-arm
contrast as UNDECIDED and tell me how that changes your recommendation.**

> Between-arm experimental contrast: ______________________

Dropping the difficulty lever removed the independent variable. The candidate replacements are:
time-pressure on vs off; rapid vs normal mode; within-subject alternation; or reinstating difficulty
now that calibration works.

**This bears directly on the crossword.** A crossword is a slow, reflective, non-linear puzzle —
students jump between entries, revise, and use crossing letters as evidence. Our board-grained clock
tops out at 90 seconds. If time pressure is the only lever and a crossword cannot carry it
meaningfully, then **the crossword generates engagement but no experimental data**, and it sits
outside the study rather than inside it. Address this explicitly. Deciding it by accident is the
failure mode I am trying to avoid.

### 4.3 Difficulty is empirical, never asserted

We do not ask a model how hard an item is. We make small local models **attempt** items at four
simulated ability tiers, gating how much of the source excerpt each tier sees (30/55/80/100% of
lines), and take the failure rate as the difficulty estimate. The continuous score is binned into
1–5 bands.

Two findings that constrain you:
- **At n=30 simulated students, two facilities are only distinguishable if they differ by ~0.26.**
  Observed band widths are 0.13 at five bands and 0.22 at three — both under the noise floor. `n` is
  the binding constraint, not the band count. Reaching five resolvable bands needs n≈118.
- **Calibration cannot distinguish a broken item from a hard one.** Both read as low facility.

**No term row currently has a difficulty value at all.** Per-item difficulty is therefore
unavailable today, and would in any case be the wrong unit: a crossword's difficulty is a property of
the *grid* (crossing density, entry length, how much of the fill is checked by other entries), not a
mean of its entries. Propose how grid difficulty should be defined, and whether it can be defined at
all before the pilot.

### 4.4 What is logged

Every event row carries: session, event type, game, mode, lever, round number, content item id,
difficulty level, time limit, time taken, correctness, points delta, and whether negative marking
applied. There is a free-text `submitted_text` column for answers that are not an option index, and
a granularity marker recording whether the lever could fire at this grain.

Scored events are written **server-side only** — the client physically cannot emit one, enforced at
both the type level and as a runtime allowlist.

The persistence loop is instrumented: we log when the "keep going" affordance is *offered*, when it
is accepted, and when it is declined — so that declining and never being offered are distinguishable
in the data, and an offer followed by neither is a detectable abandonment.

**Design the crossword's event vocabulary.** A crossword's interaction is far richer than an MCQ's:
cell focus, partial entry, revision, cross-checking, hint use, abandonment mid-grid. Say what should
be logged, at what grain, and — importantly — **what should not be**, given that 60–120 students ×
20 sessions makes cell-level logging a volume problem and a signal-to-noise problem.

## 5. Hard constraints

- **~6 weeks to pilot.** Total project budget ~400–450 hours across 6 months, near-zero cash
  (<$10/month runtime). One artifact. Scope creep is the main risk.
- **Mobile matters.** Students will play on phones. A 15×15 grid on a 390px viewport is a real
  problem, and our longest entry is 35 cells.
- **No new paid services or heavy dependencies** without a strong case.
- **Any motivational overlay must be identical across experimental arms** or it becomes a confound.
- I have been told this build is more tedious than the others. **I want an honest effort estimate**,
  and a minimum-viable variant that could ship in a fraction of it.

## 6. What I want from you

Answer in exactly these seven sections, in this order, with these headings.

**1. Verdict on the premise.** Is a crossword actually a good fit for a phrasal corpus, or is my
reasoning backwards? If crossword is the wrong answer, name the right one and justify it — but still
complete sections 2–7 for the crossword.

**2. Grid architecture.** Choose among (and justify against) at least these: a classic symmetric
dense crossword; a freeform/criss-cross puzzle with no symmetry and partial interlock; a word-bank
fill-in; a "one key word per phrase" grid where only a head word is entered; or something I have not
listed. Address how entries of 9–35 cells are placed and rendered on a phone. Include the
generation algorithm and its complexity, and whether grids are pre-generated offline or built on
request.

**3. Data model and normalisation.** What changes to `content_items`, what new tables, what
migrations. Where surface-form normalisation happens and how the original is preserved. How grids
are persisted, versioned, and de-duplicated per student.

**4. Scoring economics.** Propose a points shape. Our match game taught us that on a board where one
error structurally forces another, a per-item penalty **bills a single mistake twice** — crossings
create exactly this coupling, so address it directly. Cover partial completion, hints, revision, and
whether guessing must be negative-expected-value.

**5. Lever and experiment integration.** Can a crossword carry time pressure without destroying the
puzzle? If not, should it declare no lever support and sit outside the study — and is a
non-experimental tile worth building at all with 6 weeks left? Define grid difficulty, or argue it
cannot be defined in time.

**6. Event schema.** The crossword's logging vocabulary, at what grain, with volume estimates and an
explicit list of what to deliberately *not* log.

**7. Effort, risk, and the minimum viable cut.** Hours to full build vs minimum viable. The three
biggest risks. And the honest answer to: **given 6 weeks, an undecided independent variable, 34
content rows, and a dashboard that still has no visual statistics, is the crossword the right next
thing to build at all?** If the answer is no, say what is.

Be specific and be blunt. I would rather be told this is a bad idea now than in six weeks.

---------------------------- END OF PROMPT ----------------------------
