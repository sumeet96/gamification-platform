import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentCourseId } from '@/lib/auth/current-student'
import { selectItems, shuffle } from '@/lib/games/item-select'
import { itemOptions } from '@/lib/games/word'
import { issueRoundToken, verifyRoundToken, decideRoundToken } from '@/lib/auth/round-token'
import { roundLength, type Mode } from '@/lib/game/engine'

// GET /api/word/question -- serves one choose-the-right-word item (package A3).
//
// THE ANSWER MUST NEVER BE RECOVERABLE FROM THE RESPONSE: `options` is a bare,
// shuffled array of strings (the item's term plus up to 3 distractors) -- no
// index into it, no term-first ordering, no parallel id array. Scoring happens
// server-side in app/api/word/answer/route.ts, off the same content_items row
// this route reads, never off anything echoed back by the client. Unlike
// match-the-following there is no signed board token here: the option SET is
// deterministic from the item's own `distractors` column (see MAX_DISTRACTORS
// in lib/games/word.ts), so the answer route can recompute exactly what could
// have been offered and reject anything else, without needing a token to carry
// "which 3 distractors were shown" across the two requests.
//
// Item selection is least-recently-served ranking ACROSS rounds, not hard
// exclusion -- generalised from lib/games/match-board-select.ts into
// lib/games/item-select.ts (package A3) specifically because A3 burns items
// far faster than match: a 20-question round consumes 20 of the 50
// term_definition rows, so hard exclusion would starve a student inside a
// couple of rounds, not the ~8 boards it took to surface the same defect in
// match. See item-select.ts for the ranking rules.
//
// Course scoping (20 Aug 2026, re-pointed to course_id): this route used
// to have no subject concept in its contract at all (no ?subject= param,
// every eligible term_definition row across every course was one pool) --
// fine while exactly one course existed, a cross-course leak the moment a
// second one does. The pool is now constrained up front to the student's own
// course, resolved server-side from their enrollment
// (getCurrentStudentCourseId, lib/auth/current-student.ts) -- fails closed
// rather than falling back to the unscoped pool. Scoping joins
// content_items.source_id -> sources.course_id rather than trusting
// content_items.subject directly: scripts/import-terms.mjs takes
// --source-id and --subject independently, so an item's own subject column
// can diverge from its source's course.
//
// WITHIN a round, though, a repeat is not just stale, it is unplayable: the
// same item re-served after it was already answered this round 409s the
// student's own submit (one committed row per session/round/item -- see
// app/api/word/answer/route.ts). FIX 5: items already answered in THIS
// (session_id, round) are hard-EXCLUDED below, derived from `events` off the
// AUTHENTICATED student, never the request body -- a per-round exclusion is
// safe (a round is bounded, unlike the whole-history exclusion match's
// header describes trying and rejecting). When that exclusion starves the
// pool this route returns a DISTINCT 409 ('round exhausted') from the
// genuinely-too-small-pool case ('not enough term items'), so the page can
// treat "the round is naturally over" as a graceful ending rather than a
// failure.
//
// `retired_at is null` (db/009_add_item_retirement.sql) excludes soft-withdrawn
// items -- e.g. chart-caption rows that are not real term/definition pairs.
// The row is never deleted (events may already reference it), it just stops
// being served.
//
// `reviewed_at is not null` -- approval gating (DECISIONS.md "Serving is
// gated on approval, 17 Aug 2026"): a row the instructor hasn't approved yet
// must not reach a student, row-level here because this pool has no
// board-cardinality invariant to protect.
//
// `recipe is distinct from 'connections-tile-v1'` excludes Connections tiles
// (scripts/mint-connections-tiles.mjs, package A5) from this pool. Some of
// those rows were minted under a deliberately loosened "--clue-bar=provenance"
// standard (see that script's header) -- their clue proves the deck teaches
// the term but does NOT distinguish it from its group-mates, because a
// Connections tile's clue is never rendered during play. This route DOES
// render the clue, as the prompt -- an under-specified clue here is the exact
// "worse than chance" failure the strict bar exists to prevent (CLAUDE.md,
// the `Extreme Programming` / Scrum example). `recipe` is tagged at mint time
// by author-connections-boards.mjs's --mint-file insert path.
//
// A single-row minimum-distractor filter (FIX 2) also applies below: this
// game always shows 4 options (term + up to 3 distractors -- MAX_DISTRACTORS
// in lib/games/word.ts), so a row with fewer than 3 distractors would be
// served with 1-3 options total. At 0 distractors that is ONE option, i.e. a
// guaranteed correct click -- a wrong answer becomes unrepresentable. `db/003`
// defaults `distractors` to `'[]'` and scripts/generate-terms.mjs's validator
// permits an empty array, so this is not merely theoretical.
// FIX 3: an absolute floor on calibrated rows before this route ever honours
// a difficulty preference -- see item-select.ts's `minCalibrated` param. With
// `count` fixed at 1 (this route serves one item at a time), the ordinary
// `calibrated.length >= count` guard is vacuous the instant a single row
// anywhere gets calibrated: that one row would become "the whole pool" for
// every student, forever, until it 409-loops the moment it is also the only
// row never re-served (see FIX 3 in the review). 20 is chosen as roughly 4
// rows per difficulty band across the 5 bins difficulty is fixed at
// (CLAUDE.md, "Difficulty stays at five levels") -- enough that "closest to
// target" reflects a real distribution instead of being decided by whichever
// single row happened to get calibrated first.
const MIN_CALIBRATED_FOR_DIFFICULTY = 20

export async function GET(req: Request) {
  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  // Still required on the wire (unchanged contract) but, per HIGH 2 (see the
  // decideRoundToken call below), no longer trusted as a sitting id.
  const clientSessionId = searchParams.get('session_id')
  if (!clientSessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })

  // Only an integer 1-5 counts as a preference; anything else (missing, out
  // of range, non-numeric) means "no preference" rather than a guessed
  // default -- same convention as app/api/match/board/route.ts.
  const difficultyParam = searchParams.get('difficulty')
  const targetDifficulty =
    difficultyParam !== null && /^[1-5]$/.test(difficultyParam) ? Number(difficultyParam) : null

  const sql = getSql()
  if (!sql) {
    // No DB means zero eligible term_definition rows, not a different
    // failure mode -- there is no seed bank for this primitive the way the
    // quiz has one.
    console.warn('word/question: database not configured, cannot serve an item')
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  // ROUND TOKEN (dedupe-hole closure, 22 Aug 2026): `round` (and the
  // session_id actually used for scoring) are no longer read from the
  // request at all -- both come from lib/auth/round-token.ts. Before this,
  // both were plain, unauthenticated query params (`round` required and
  // sent verbatim as `session.roundsPlayed + 1` from the browser), so a
  // client could re-serve/re-answer the same item under a self-declared
  // "new" round with no server check at all.
  //
  // Unlike a board route (one GET = one round boundary), this route is
  // called once PER ITEM within a round -- decideRoundToken (pure) makes the
  // continue-vs-advance call from how many question_answered rows this
  // sitting's presented round has already committed, never from a client
  // "is this a new round" flag (which would be exactly as forgeable as the
  // old `round` param): a client can request advancement as often as it
  // likes, but only actually gets it once the round it is trying to leave
  // is genuinely full.
  //
  // REWORKED same day, second adversarial pass: the no-valid-token fallback
  // below now mints a fresh crypto.randomUUID() sitting id rather than
  // reusing `clientSessionId` (HIGH 2 -- see decideRoundToken's header in
  // lib/auth/round-token.ts for the collision this closed and why it also
  // resolves MED 6), and this route's success response now also returns the
  // plain `round` number alongside `roundToken` so app/games/word/page.tsx
  // can label round_start/round_stop/round_offer with the SAME round
  // app/api/word/answer/route.ts writes to `question_answered` rows, instead
  // of a client-derived, cross-game counter that could disagree with it
  // (MED 4). Early abandonment (Exit mid-round, a fetch failure) is force-
  // advanced explicitly by game-context.tsx's abandonRound via POST
  // /api/round/advance (MED 5), so a round left early is never silently
  // merged into by the student's next one.
  //
  // `mode` (pacing only -- 10 vs 20 questions -- never a scoring input) is a
  // new, client-supplied query param feeding that length check; an
  // unrecognised or missing value falls back to 'normal' (the LARGER round
  // length), which can only ever make the length gate harder to satisfy,
  // never easier -- a client cannot shorten its own round by lying about
  // mode.
  const modeParam = searchParams.get('mode')
  const mode: Mode = modeParam === 'rapid' ? 'rapid' : 'normal'
  const targetRoundLength = roundLength(mode)

  const verified = verifyRoundToken(searchParams.get('round_token'))
  const presented =
    verified && !verified.expired && verified.payload.studentId === student.id && verified.payload.gameType === 'choose-word'
      ? verified.payload
      : null
  let answeredInRound = 0
  if (presented) {
    try {
      const rows = (await sql`
        select count(*)::int as n
        from events
        where event_type = 'question_answered'
          and game_type = 'choose-word'
          and session_id = ${presented.sittingId}
          and round = ${presented.round}
      `) as Array<{ n: number }>
      answeredInRound = rows[0]?.n ?? 0
    } catch (err) {
      // Fail open toward "not yet full" -- the same posture every other
      // lookup in this file takes: losing this count for one request just
      // means the NEXT item-fetch in the round retries the same check,
      // never a spurious advance past a round that hasn't actually finished.
      console.error('word/question: answered-in-round count failed, treating round as not yet full', err)
    }
  }
  // HIGH 2 fix (22 Aug 2026, second pass after adversarial review): the
  // fallback sitting id is now always a fresh, server-generated
  // crypto.randomUUID() -- never `clientSessionId` -- so a missing/expired/
  // wrong-game token (the 30-min TTL, the `expired` 409 path, or switching
  // to/from quiz, which used to share one token slot) can only ever start a
  // brand-new sitting, never reuse one that already has a round 1 under it.
  // See lib/auth/round-token.ts's decideRoundToken header for the exploit
  // this closes and why it also resolves MED 6.
  const roundDecision = decideRoundToken(presented, answeredInRound, targetRoundLength, crypto.randomUUID())
  const sessionId = roundDecision.sittingId
  const round = roundDecision.round
  const roundToken = issueRoundToken(sessionId, round, student.id, 'choose-word')

  // Course scoping (see header): resolved server-side from the student's own
  // enrollment, never a client-supplied hint. Fails closed on the same
  // 'not enough term items' 409 this route already uses for a genuine
  // content shortage -- an unresolved course IS a content shortage from
  // this student's point of view, never a cue to fall back to the whole pool.
  const courseId = await getCurrentStudentCourseId()
  if (!courseId) {
    console.warn('word/question: could not resolve a course for this student, refusing to serve any item', {
      student_id: student.id,
    })
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  let allRows: Array<{ id: string; clue: string; term: string; distractors: string[]; difficulty: number | null }>
  try {
    const rows = (await sql`
      select ci.id, ci.clue, ci.term, ci.distractors, ci.difficulty
      from content_items ci
      join sources s on s.id = ci.source_id
      where ci.kind = 'term_definition'
        and s.course_id = ${courseId}
        and ci.term is not null and trim(ci.term) <> ''
        and ci.clue is not null and trim(ci.clue) <> ''
        and jsonb_array_length(ci.distractors) >= 3
        and ci.retired_at is null
        and ci.reviewed_at is not null
        and ci.recipe is distinct from 'connections-tile-v1'
    `) as Array<{ id: string; clue: string; term: string; distractors: unknown; difficulty: number | null }>
    allRows = rows.map((r) => ({
      id: r.id,
      clue: r.clue,
      term: r.term,
      distractors: Array.isArray(r.distractors) ? (r.distractors as string[]) : [],
      difficulty: r.difficulty,
    }))
  } catch (err) {
    console.error('word/question: content_items query failed', err)
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }
  if (allRows.length === 0) {
    // Genuine content shortage -- not something a round exclusion below could
    // have caused. Distinct from the 'round exhausted' 409 further down.
    console.warn('word/question: no eligible term_definition items exist')
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  // Least-recently-served ranking (see header): keyed on the AUTHENTICATED
  // student only, scoped to their whole history with choose-the-right-word
  // (any session, any round). Fails open on the lookup itself -- same
  // trade-off match/board.ts makes -- losing the "prefer least-recently-served"
  // property for one item is a data-quality regression, not a security
  // property. An empty map just means every item ranks as never-served,
  // correct for a genuinely new student.
  let lastSeen = new Map<string, number>()
  try {
    const served = (await sql`
      select content_item_id, max(created_at) as last_seen
      from events
      where event_type = 'question_answered'
        and game_type = 'choose-word'
        and student_id = ${student.id}
        and content_item_id is not null
      group by content_item_id
    `) as Array<{ content_item_id: string; last_seen: string | Date }>
    lastSeen = new Map(served.map((r) => [r.content_item_id, new Date(r.last_seen).getTime()]))
  } catch (err) {
    console.error('word/question: last-served lookup failed', err)
  }

  // FIX 5: hard-exclude items already answered THIS (session_id, round) --
  // re-serving one mid-round would just 409 the student's own submit (one
  // committed row per session/round/item). Scoped to this session+round
  // only, never the student's whole history -- a whole-history hard
  // exclusion is exactly the mistake match/board.ts's header documents and
  // rejected (starves a student permanently at this pool size).
  //
  // FIX 6 (adversarial review, 21 Aug 2026): this used to ALSO filter on
  // `student_id = student.id`, which is exactly what let a preserve-
  // anonymously row (student_id null, added when 4271ea9 taught
  // app/api/word/answer/route.ts to null student_id + course_id together on a
  // course-resolution failure) evade this exclusion -- the row is real and
  // belongs to this same authenticated request, but its stored student_id no
  // longer matches `student.id`, so it silently dropped out of the WHERE
  // clause and the item got served (and answered, and SCORED) a second time
  // in the same round. `events_answer_commit_uidx` doesn't catch the replay
  // either: a null student_id and a real one are different key values, not
  // duplicates, even under NULLS NOT DISTINCT (see db/034 draft).
  //
  // The fix keys this exclusion on (session_id, round) alone -- no student_id
  // filter at all -- so it matches the anonymized row regardless of what its
  // student_id column holds. session_id is client-generated
  // (crypto.randomUUID(), lib/game/game-context.tsx) and NOT authenticated:
  // it is not signed, not tied to the session cookie, and nothing stops a
  // hand-crafted request from sending an arbitrary string. That is still safe
  // here, for two reasons verified against the code, not assumed: (1) a
  // 122-bit random UUID cannot be practically guessed, so an unrelated
  // student's row cannot be found this way by accident or by brute force, and
  // (2) even a deliberately-shared session_id between two real students only
  // ever makes this exclusion MORE conservative -- it can cause a false
  // "already answered" (an availability annoyance, self-inflicted by whoever
  // shared it) but can never let an item be served that was genuinely never
  // answered, and can never help either student see more of another
  // student's data than "an item id is currently excluded." It is not
  // safe to use as an identity/authorization boundary anywhere else, only as
  // a correlation key for this student's own already-authenticated request.
  let answeredThisRound = new Set<string>()
  try {
    const answered = (await sql`
      select distinct content_item_id
      from events
      where event_type = 'question_answered'
        and game_type = 'choose-word'
        and session_id = ${sessionId}
        and round = ${round}
        and content_item_id is not null
    `) as Array<{ content_item_id: string }>
    answeredThisRound = new Set(answered.map((r) => r.content_item_id))
  } catch (err) {
    console.error('word/question: this-round answered lookup failed', err)
  }

  const poolForRound = allRows.filter((r) => !answeredThisRound.has(r.id))
  if (poolForRound.length === 0) {
    // The overall pool (allRows) is non-empty -- checked above -- so this can
    // only happen because this round's own exclusion consumed every eligible
    // item. Distinct from 'not enough term items' so the page can treat it as
    // a graceful end of round, not a failure.
    //
    // This is a genuine, definitive round boundary -- there is nothing left
    // to serve this round no matter how few items were actually answered --
    // so it ADVANCES the round token explicitly here, rather than leaving
    // that to decideRoundToken's item-count threshold above (which would
    // otherwise keep reissuing THIS SAME round number, since a small term
    // pool can exhaust well short of roundLength(mode)). Without this, the
    // student's next round (after "Keep Going") would silently merge into
    // this one server-side: same session_id+round, a second helping of
    // items logged under a round number the client already believes ended.
    console.warn('word/question: this round has exhausted the eligible pool', {
      session_id: sessionId,
      round,
      poolSize: allRows.length,
    })
    const advanceToken = issueRoundToken(sessionId, round + 1, student.id, 'choose-word')
    return Response.json({ ok: false, error: 'round exhausted', roundToken: advanceToken }, { status: 409 })
  }

  const selection = selectItems(poolForRound, lastSeen, targetDifficulty, 1, Math.random, MIN_CALIBRATED_FOR_DIFFICULTY)
  if (!selection) {
    // Unreachable given the poolForRound.length === 0 check above (selectItems
    // only returns null when candidates.length < count, and count is 1) --
    // kept as a defensive fallback rather than a non-null assertion.
    console.warn('word/question: selectItems returned null despite a non-empty pool')
    return Response.json({ ok: false, error: 'round exhausted' }, { status: 409 })
  }

  const chosen = selection.rows[0]
  const options = shuffle(itemOptions(chosen.term, chosen.distractors))

  // `difficultyHonored` is the server's decision about whether this item was
  // actually chosen by difficulty rank, and it must reach the client: the page
  // gates its "Level N" badge on it, so that a student is never shown a level
  // that changed nothing. All 50 term_definition rows currently have a NULL
  // difficulty, so this is false in practice today -- but the page defaults a
  // missing field to false, which makes "the route forgot to send it" and
  // "difficulty genuinely was not honoured" look identical. Sending it
  // explicitly is what makes the badge meaningful once calibration lands.
  return Response.json({
    ok: true,
    itemId: chosen.id,
    clue: chosen.clue,
    options,
    difficultyHonored: selection.difficultyHonored,
    roundToken,
    // MED 4 fix: the server round `question_answered` rows for this item
    // will actually carry, so app/games/word/page.tsx can label round_start/
    // round_stop/round_offer with the same number instead of a client-
    // derived, cross-game counter that could disagree with it.
    round,
  })
}
