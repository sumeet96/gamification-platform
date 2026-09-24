import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentArmResult, resolveCurrentStudentCourseId } from '@/lib/auth/current-student'
import { selectItems, shuffle } from '@/lib/games/item-select'
import { itemOptions } from '@/lib/games/word'
import { getGame } from '@/lib/games/registry'
import { issueBoardToken, readBoardToken } from '@/lib/auth/board-token'
import {
  insertServeMarker,
  computeServeBucket,
  resolveWordServeTiming,
  loadPendingWordServeAnchor,
  expireElapsedWordAttempt,
  type WordTokenAnchor,
} from '@/lib/games/word-token-anchor'
import { serviceUnavailable } from '@/lib/http/service-unavailable'

// GameType carried in the token payload and written to events.game_type --
// see WORD_GAME_TYPE's sibling constant in app/api/word/answer/route.ts
// (kept as a plain string literal in both files rather than a shared export:
// the two routes already duplicate 'choose-word' as a literal throughout
// this package, e.g. the events queries below, so a single new shared
// constant for just this one use would be inconsistent with the rest of the
// file rather than simplifying it).
const WORD_GAME_TYPE = 'choose-word'

// Deploy-ordering guard (Change 6, package 1 of the rotating-session_id/round
// fix): db/035's events_answer_nonce_uidx must exist before this route ever
// issues a token, or every submit against it fails outright the moment a
// student reaches app/api/word/answer/route.ts's ON CONFLICT clause -- "apply
// the migration before or alongside the app deploy," db/035's own header,
// mirroring "deploy the Neon function before the app" (AGENTS.md) for this
// package. A module-level `let`, not `cache()` (Next's request-scoped memo):
// this needs to persist ACROSS requests in the same server instance, and it
// must cache ONLY a confirmed-present result -- resolveCurrentStudentCourseId
// (lib/auth/current-student.ts) is this repo's own standing example of a
// wrapper that replays a cached FAILURE, which is exactly wrong here: caching
// "absent" would mean an index created mid-session (the human runs the
// migration; the app deploy is already live) never gets picked up without a
// server restart, silently prolonging the exact reversed-deploy window this
// guard exists to shorten. Caching "present" is always safe: an index, once
// created, is never dropped by anything in this codebase.
let nonceIndexConfirmed = false
async function nonceIndexExists(sql: NonNullable<ReturnType<typeof getSql>>): Promise<boolean> {
  if (nonceIndexConfirmed) return true
  try {
    // `pg_indexes` does NOT filter on validity, so a failed CREATE INDEX
    // CONCURRENTLY leaves an indisvalid=false index that shows up there while
    // enforcing NOTHING -- the guard would wave through exactly the case it
    // exists to catch. Check pg_index directly.
    const rows = (await sql`
      select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
      where c.relname = 'events_answer_nonce_uidx' and i.indisvalid and i.indisready
    `) as Array<unknown>
    if (rows.length > 0) {
      nonceIndexConfirmed = true
      return true
    }
    return false
  } catch (err) {
    console.error('word/question: nonce-index preflight query failed', err)
    return false
  }
}

// Revision 3 (Rule 1b) sibling of the guard above, same caching rule and
// same reasoning -- db/035 now also carries `events_serve_bucket_uidx`
// (Rule 1b's SUPPLY constraint), and `insertServeMarker` below names it in
// an ON CONFLICT clause exactly the way the marker insert always named
// `events_answer_nonce_uidx`'s sibling column set. Issuing a token before
// this index exists would let an unbounded number of markers pile up for one
// (student, item, bucket) with nothing to collapse them -- the exact
// marker-banking hole this revision closes -- so this route refuses to start
// a round rather than issue tokens the supply side cannot yet constrain.
let serveBucketIndexConfirmed = false
async function serveBucketIndexExists(sql: NonNullable<ReturnType<typeof getSql>>): Promise<boolean> {
  if (serveBucketIndexConfirmed) return true
  try {
    // Same validity check as the nonce guard above, and it matters more here:
    // an invalid supply index enforces no uniqueness at all, so marker banking
    // would be wide open while the preflight reported the guard as present.
    const rows = (await sql`
      select 1 from pg_index i join pg_class c on c.oid = i.indexrelid
      where c.relname in (
        'events_serve_bucket_uidx',
        'events_word_one_open_marker_uidx',
        'events_word_one_open_attempt_uidx'
      )
        and i.indisvalid and i.indisready
    `) as Array<unknown>
    if (rows.length === 3) {
      serveBucketIndexConfirmed = true
      return true
    }
    return false
  } catch (err) {
    console.error('word/question: serve-bucket-index preflight query failed', err)
    return false
  }
}

// GET /api/word/question -- serves one choose-the-right-word item (package A3,
// reworked for the rotating-session_id/round fix -- package 1 of 2, see
// docs/CURRENT_STATE.md).
//
// THE ANSWER MUST NEVER BE RECOVERABLE FROM THE RESPONSE: `options` is a bare,
// shuffled array of strings (the item's term plus up to 3 distractors) -- no
// index into it, no term-first ordering, no parallel id array. Scoring happens
// server-side in app/api/word/answer/route.ts, off the same content_items row
// this route reads, never off anything echoed back by the client. The option
// SET is still deterministic from the item's own `distractors` column (see
// MAX_DISTRACTORS in lib/games/word.ts), so the answer route can recompute
// exactly what could have been offered and reject anything else -- that part
// is unchanged.
//
// WHAT'S NEW: this route now also mints a signed, single-use `token`
// (lib/auth/board-token.ts -- the exact mechanism match and connections
// already use for their own board tokens, db/007) binding this one item id to
// this student. app/api/word/answer/route.ts will not score anything that
// doesn't match a valid, unexpired, unsuperseded token naming this exact item
// -- that's what closes the rotating-session_id/round hole for this game
// (docs/CURRENT_STATE.md's "the design conclusion"): the dedupe key is now a
// server-minted nonce the client cannot rotate or manufacture a fresh supply
// of, not anything derived from session_id or round. Mirrors
// app/api/match/board/route.ts's review-2 FIX 2 one-live-token bookkeeping
// exactly -- see the marker-row write near the end of this function.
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
// (resolveCurrentStudentCourseId, lib/auth/current-student.ts) -- fails closed
// rather than falling back to the unscoped pool. Scoping joins
// content_items.source_id -> sources.course_id rather than trusting
// content_items.subject directly: scripts/import-terms.mjs takes
// --source-id and --subject independently, so an item's own subject column
// can diverge from its source's course.
//
// WITHIN a round, a repeat is still stale (the student already saw and
// answered it), so FIX 5's per-round exclusion stays: items already answered
// in THIS (session_id, round) are excluded below, derived from `events` off
// the AUTHENTICATED student, never the request body. When that exclusion
// starves the pool this route returns a DISTINCT 409 ('round exhausted') from
// the genuinely-too-small-pool case ('not enough term items'), so the page
// can treat "the round is naturally over" as a graceful ending rather than a
// failure.
//
// REDEFINED 22 Aug 2026, revision 2 of the answer-scoring anchor design
// (docs/architecture/answer-scoring-anchor-design.md, "Rule 2 -- a hard
// ORDERING, never an exclusion"): this (session_id, round) exclusion is a
// FAIL-OPEN QUALITY FILTER, explicitly NOT a security boundary. Before the
// token above existed, re-serving an already-answered item would 409 the
// student's own submit (the old dedupe key included session_id and round,
// both of which this exclusion also reads), which made the exclusion
// load-bearing for correctness, not just UX. That is no longer true: Rule 1
// (app/api/word/answer/route.ts) resolves and writes its OWN nonce off
// durable (student, item) state, regardless of what this filter does or
// doesn't exclude -- so forging or omitting session_id/round here can only
// ever make this filter MORE or LESS conservative about which item gets
// offered NEXT, never let an already-scored item be re-scored. See Rule 2's
// OTHER half -- the least-recently-answered lastSeen ranking just below --
// which IS load-bearing (it's the bound on how fast one item can be
// re-served at all) and is fail-CLOSED for exactly that reason, unlike this
// filter.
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
  const sessionId = searchParams.get('session_id')
  if (!sessionId) return Response.json({ ok: false, error: 'missing session_id' }, { status: 400 })

  // Required (FIX 5): the per-round exclusion below is keyed on this round
  // number. Missing or non-numeric means the caller cannot possibly be
  // scoping a round -- same treatment as a missing session_id, not a
  // silent "no preference" fallback the way `difficulty` gets.
  const roundParam = searchParams.get('round')
  if (roundParam === null || !/^\d+$/.test(roundParam)) {
    return Response.json({ ok: false, error: 'missing round' }, { status: 400 })
  }
  const round = Number(roundParam)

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
    // quiz has one. This tokenless, DB-less path stays exactly as it always
    // has: playable, and it writes nothing (there is nothing to dedupe).
    console.warn('word/question: database not configured, cannot serve an item')
    return serviceUnavailable()
  }

  // Deploy-ordering guard (Change 6, see the module header): refuse to start
  // a round at all if db/035's index isn't live yet, rather than issuing a
  // token that every submit against it will then fail on. Same 409 shape as
  // a genuine content shortage -- from the student's point of view "the round
  // can't start" looks identical either way, and this must never look like a
  // different, scarier failure mode.
  if (!(await nonceIndexExists(sql))) {
    console.error('word/question: events_answer_nonce_uidx is not live yet, refusing to issue a token')
    return serviceUnavailable()
  }
  if (!(await serveBucketIndexExists(sql))) {
    console.error('word/question: Word marker supply indexes are not live yet, refusing to issue a token')
    return serviceUnavailable()
  }

  // Course scoping (see header): resolved server-side from the student's own
  // enrollment, never a client-supplied hint. Fails closed on the same
  // 'not enough term items' 409 this route already uses for a genuine
  // content shortage -- an unresolved course IS a content shortage from
  // this student's point of view, never a cue to fall back to the whole pool.
  const course = await resolveCurrentStudentCourseId()
  if (!course.ok) {
    if (course.reason === 'error') return serviceUnavailable()
    if (course.reason === 'no-session') {
      return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })
    }
    console.warn('word/question: could not resolve a course for this student, refusing to serve any item', {
      student_id: student.id,
    })
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }
  const courseId = course.courseId
  const db = sql
  const currentStudent = student

  const wordGame = getGame(WORD_GAME_TYPE)
  if (wordGame.points.kind !== 'flat') return serviceUnavailable()
  const wrongPoints = wordGame.points.wrong

  // An existing marker takes precedence over the active-release pool. Its
  // content is joined to the marker's own published release in the helper, so
  // a release switch cannot selectively omit a question already issued.
  async function resumeOrClosePending(): Promise<Response | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const pending = await loadPendingWordServeAnchor(db, currentStudent.id, courseId)
      if (pending.outcome !== 'found') {
        return pending.outcome === 'error' ? serviceUnavailable() : null
      }
      const anchor = pending.anchor

      if (anchor.expired || (anchor.lever === 'time' && anchor.remainingTimeSeconds === 0)) {
        // The function locks the marker and compares the database clock before
        // inserting the forced wrong answer. For time-off, expiration is only
        // the 24-hour authorization lifecycle: it never creates a countdown.
        const closed = await expireElapsedWordAttempt(db, {
          studentId: currentStudent.id,
          courseId,
          wrongPoints,
        })
        if (!closed) return serviceUnavailable()
        if (closed.outcome === 'expired' || closed.outcome === 'replay' || closed.outcome === 'invalid') continue
        // The deadline was still in the future when the DB acquired the row
        // lock; preserve the exact pending item rather than guessing from the
        // app server clock.
      }

      const token = issueBoardToken(
        [anchor.itemId], currentStudent.id, false, undefined, WORD_GAME_TYPE,
        anchor.createdAtIat, undefined, undefined, anchor.nonce,
        Math.floor(anchor.expiresAtMs / 1000)
      )
      return Response.json({
        ok: true,
        itemId: anchor.itemId,
        clue: anchor.question.clue,
        options: anchor.question.options,
        difficultyHonored: false,
        token,
        timeLimit: anchor.timeLimit,
        remainingTimeSeconds: anchor.remainingTimeSeconds,
        resumed: true,
      })
    }
    return serviceUnavailable()
  }

  const recovery = await resumeOrClosePending()
  if (recovery) return recovery

  // The treatment window is fixed at serve time from the enrolled arm. A
  // lookup failure cannot silently turn a time-tight serve into an untimed
  // one, so refuse to issue a marker until the arm can be resolved.
  const armResult = await getCurrentStudentArmResult()
  if (!armResult.ok) {
    console.error('word/question: experimental-arm lookup failed, refusing to issue an unclassified deadline')
    return serviceUnavailable()
  }
  const serveTiming = resolveWordServeTiming(armResult.arm)

  let allRows: Array<{ id: string; clue: string; term: string; distractors: string[]; difficulty: number | null }>
  try {
    const rows = (await sql`
      select ci.id, ci.clue, ci.term, ci.distractors, ci.difficulty
      from content_items ci
      join sources s on s.id = ci.source_id
      join courses c on c.id = s.course_id
      where ci.kind = 'term_definition'
        and s.course_id = ${courseId}
        and ci.content_release_id = c.active_content_release_id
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
    return serviceUnavailable()
  }
  if (allRows.length === 0) {
    // Genuine content shortage -- not something a round exclusion below could
    // have caused. Distinct from the 'round exhausted' 409 further down.
    console.warn('word/question: no eligible term_definition items exist')
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  // Least-recently-answered ranking (Rule 2, revision 2 of the design doc --
  // see the module header's REDEFINED note): keyed on the AUTHENTICATED
  // student only, scoped to their whole history with choose-the-right-word
  // (any session, any round), and passed to selectItems (lib/games/item-
  // select.ts) as the PRIMARY sort key (recency first, difficulty distance
  // only a tiebreak) -- `order by last_answered_at asc nulls first` in
  // effect. This is now the actual BOUND on how fast one item can be
  // re-served -- the write-side rekey (app/api/word/answer/route.ts) closes
  // CONCURRENT re-minting, but not a sequential GET-redeem-GET cycle, so this
  // ranking is what makes farming a single item cost cycling the whole ~50-
  // item pool instead of a repeated single-item hammer.
  //
  // FAIL CLOSED on the lookup itself -- the opposite of the old posture
  // (which fell back to an empty map, treating a lookup failure the same as
  // "no history yet"). That was fine when this was only a nicety; it is not
  // fine now that it is the bound Rule 2 depends on -- a lookup error here
  // means this route genuinely does not know which item was served least
  // recently, so it refuses to serve rather than silently degrade to
  // "everything ranks as never-served," which would let repeated GETs
  // re-select the SAME item every time a transient Neon error happens to
  // land. Same 409 shape as a genuine content shortage, for the same reason
  // the deploy-ordering guard above uses it: from the student's point of view
  // "the round can't start" looks identical either way.
  let lastSeen: Map<string, number>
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
    console.error('word/question: last-served lookup failed, refusing to serve (Rule 2 is fail-closed)', err)
    return serviceUnavailable()
  }

  // FIX 5: exclude items already answered THIS (session_id, round) -- a
  // repeat would be stale to show, not exploitable to re-serve any more (see
  // the module header's REDEFINED note: the token below is what actually
  // stops re-scoring; this is a UX filter). Scoped to this session+round
  // only, never the student's whole history -- a whole-history hard
  // exclusion is exactly the mistake match/board.ts's header documents and
  // rejected (starves a student permanently at this pool size).
  //
  // FIX 6 (adversarial review, 21 Aug 2026, kept as a filter-quality fix even
  // though it is no longer security-relevant): this used to ALSO filter on
  // `student_id = student.id`, which let a preserve-anonymously row
  // (student_id null, added when 4271ea9 taught app/api/word/answer/route.ts
  // to null student_id + course_id together on a course-resolution failure)
  // evade this exclusion -- the row is real and belongs to this same
  // authenticated request, but its stored student_id no longer matches
  // `student.id`, so it silently dropped out of the WHERE clause and the
  // item got RE-OFFERED (not re-scored, now that the token is what enforces
  // that) in the same round -- a filter-quality wart, not a hole.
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
  //
  // Rule 2 (design doc): this filter stays FAIL-OPEN (a lookup error below
  // just leaves `answeredThisRound` empty, so nothing gets excluded) and is
  // explicitly NOT a security boundary -- unlike the lastSeen ranking above,
  // which now IS the bound and is fail-closed for exactly that reason. Do
  // not "fix" this by making it fail closed too; that would 409 a student's
  // whole round over a transient lookup failure for a filter whose only job
  // is picking which item comes NEXT.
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
    console.warn('word/question: this round has exhausted the eligible pool', {
      session_id: sessionId,
      round,
      poolSize: allRows.length,
    })
    return Response.json({ ok: false, error: 'round exhausted' }, { status: 409 })
  }

  // A new marker is only attempted after enrollment-level recovery found no
  // open item. db/050 serializes this remaining read/insert race across every
  // candidate item; db/035's bucket key continues to limit re-serving an item
  // after its prior attempt has been consumed.
  const serveBucket = computeServeBucket()

  let pool = poolForRound
  let chosen: (typeof poolForRound)[number] | null = null
  let difficultyHonored = false
  let token: string | null = null
  let chosenAnchor: WordTokenAnchor | null = null

  for (;;) {
    const selection = selectItems(pool, lastSeen, targetDifficulty, 1, Math.random, MIN_CALIBRATED_FOR_DIFFICULTY)
    if (!selection) {
      // Either `pool` (the round-exclusion-filtered set) started out empty --
      // unreachable given the poolForRound.length === 0 check above -- or a
      // prior iteration of this loop excluded every remaining candidate.
      // Same 409 shape as the round-exclusion case: the round is genuinely
      // over for now, not a failure.
      console.warn('word/question: no servable item remains for this bucket', {
        session_id: sessionId,
        round,
        poolSize: pool.length,
      })
      return Response.json({ ok: false, error: 'round exhausted' }, { status: 409 })
    }
    const candidate = selection.rows[0]

    // `difficultyHonored` is the server's decision about whether this item
    // was actually chosen by difficulty rank, and it must reach the client:
    // the page gates its "Level N" badge on it, so that a student is never
    // shown a level that changed nothing. All 50 term_definition rows
    // currently have a NULL difficulty, so this is false in practice today --
    // but the page defaults a missing field to false, which makes "the route
    // forgot to send it" and "difficulty genuinely was not honoured" look
    // identical. Sending it explicitly is what makes the badge meaningful
    // once calibration lands.

    // The global one-open attempt check ran before active-release selection.
    // This insert is the concurrency authority for the small race between
    // that read and this write; a losing request recovers the winner below.
    const candidateToken = issueBoardToken([candidate.id], student.id, selection.difficultyHonored, undefined, WORD_GAME_TYPE)
    const candidateNonce = readBoardToken(candidateToken)?.nonce
    if (!candidateNonce) {
      console.error('word/question: freshly issued token failed to decode, refusing to serve it')
      return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
    }

    const outcome = await insertServeMarker(sql, {
      sessionId,
      studentId: student.id,
      courseId,
      itemId: candidate.id,
      gameType: WORD_GAME_TYPE,
      nonce: candidateNonce,
      serveBucket,
      round,
      lever: serveTiming.lever,
      timeLimit: serveTiming.timeLimit,
    })

    if (outcome.outcome === 'error') {
      // A genuine driver failure, not a supply conflict -- fail the request
      // outright rather than silently degrade into an exclude-and-retry loop
      // over the whole item pool. insertServeMarker has already logged the
      // underlying error.
      return serviceUnavailable()
    }

    if (outcome.outcome === 'inserted') {
      // This request's own candidate nonce won the supply race -- the
      // candidate token minted above is already correct as-is, no re-issue
      // needed.
      chosen = candidate
      chosenAnchor = outcome.anchor
      difficultyHonored = selection.difficultyHonored
      token = issueBoardToken(
        [candidate.id], student.id, difficultyHonored, undefined, WORD_GAME_TYPE,
        outcome.anchor.createdAtIat, undefined, undefined, outcome.anchor.nonce,
        Math.floor(outcome.anchor.expiresAtMs / 1000)
      )
      break
    }

    // A conflicting marker may name a DIFFERENT item under the new global
    // index. Resolve the enrollment attempt, never just this candidate, so a
    // racing refresh cannot omit the winner and fall through to another item.
    const racedRecovery = await resumeOrClosePending()
    if (racedRecovery) return racedRecovery

    // The winning marker was consumed between the conflict and its recovery
    // read. This candidate is no longer available in its current bucket.
    pool = pool.filter((r) => r.id !== candidate.id)
  }

  if (!chosen || !token || !chosenAnchor) {
    // Unreachable -- the loop above only exits via `break` (both `chosen` and
    // `token` set together) or an early `return`. Kept as a defensive
    // fallback rather than a non-null assertion.
    console.error('word/question: selection loop exited without choosing an item')
    return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
  }

  const options = shuffle(itemOptions(chosen.term, chosen.distractors))

  return Response.json({
    ok: true,
    itemId: chosen.id,
    clue: chosen.clue,
    options,
    difficultyHonored,
    token,
    timeLimit: chosenAnchor.timeLimit,
  })
}
