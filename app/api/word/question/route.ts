import { getSql } from '@/lib/db/client'
import { getCurrentStudent, getCurrentStudentCourseId } from '@/lib/auth/current-student'
import { selectItems, shuffle } from '@/lib/games/item-select'
import { itemOptions } from '@/lib/games/word'
import { issueBoardToken, readBoardToken } from '@/lib/auth/board-token'
import {
  resolveWordTokenAnchor,
  insertServeMarker,
  computeServeBucket,
  ITEM_TOKEN_TTL_SECONDS,
} from '@/lib/games/word-token-anchor'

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
      where c.relname = 'events_serve_bucket_uidx' and i.indisvalid and i.indisready
    `) as Array<unknown>
    if (rows.length > 0) {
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
// (getCurrentStudentCourseId, lib/auth/current-student.ts) -- fails closed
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

// Revision 3 (Rule 1b, "Near-dead anchors"): an anchor with less than this
// much life left is never re-issued -- the item is treated as unavailable
// for this cycle and a different one is selected instead (see the
// selection/marker loop below). Without this, Rule 2's own ranking (nulls
// first -- a never-yet-answered item always sorts to the FRONT) would make
// an about-to-expire, still-unredeemed item the MOST likely thing to be
// re-picked on the very next GET, repeatedly handing out a token that is
// functionally already dead on arrival.
const NEAR_DEAD_THRESHOLD_SECONDS = 60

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
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

  // Deploy-ordering guard (Change 6, see the module header): refuse to start
  // a round at all if db/035's index isn't live yet, rather than issuing a
  // token that every submit against it will then fail on. Same 409 shape as
  // a genuine content shortage -- from the student's point of view "the round
  // can't start" looks identical either way, and this must never look like a
  // different, scarier failure mode.
  if (!(await nonceIndexExists(sql))) {
    console.error('word/question: events_answer_nonce_uidx is not live yet, refusing to issue a token')
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }
  if (!(await serveBucketIndexExists(sql))) {
    console.error('word/question: events_serve_bucket_uidx is not live yet, refusing to issue a token')
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
  }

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
    return Response.json({ ok: false, error: 'not enough term items' }, { status: 409 })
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

  // Revision 3 (Rule 1b, "constrain the SUPPLY of markers with an index" --
  // docs/architecture/answer-scoring-anchor-design.md): revision 2's plain
  // "look for a live anchor, else insert a fresh marker" was two separate
  // autocommit HTTP statements (lib/db/client.ts wraps nothing in a
  // transaction), so N concurrent GETs could all see no committed anchor and
  // all insert their OWN marker for the same deterministically-selected item
  // -- "marker banking". Sequential submits then redeemed the banked markers
  // one at a time, N-for-N. The loop below closes that: every candidate item
  // is tried against db/035's `events_serve_bucket_uidx` (student_id,
  // content_item_id, game_type, serve_bucket), the one thing that actually
  // serialises concurrent statements under the Neon HTTP driver -- see
  // lib/games/word-token-anchor.ts's `insertServeMarker`. A candidate is
  // skipped (excluded from THIS cycle, a different item tried next) rather
  // than refused outright in exactly two cases, both "same path, no new
  // branch" per the design doc:
  //   1. a live anchor for it exists but has under NEAR_DEAD_THRESHOLD_SECONDS
  //      of life left ("near-dead anchors") -- re-issuing it would hand out a
  //      token that is functionally already expired;
  //   2. its supply for this bucket is already spent by a REDEEMED marker
  //      (insertServeMarker conflicts, and the re-read anchor comes back
  //      null because resolveWordTokenAnchor's own query excludes redeemed
  //      rows) -- the item was already scored this bucket ("the lockout
  //      case"), so it is silently swapped for a different one; no error, no
  //      refusal. Item selection therefore never gets a SECOND chance to
  //      re-pick a just-excluded candidate: `pool` only ever shrinks within
  //      one request.
  //
  // Every request still serves something as long as the (shrinking) pool
  // isn't empty -- yield is untouched. Only when the pool genuinely empties
  // (every eligible item redeemed or near-dead this bucket) does this fall
  // through to the SAME 'round exhausted' 409 the this-round exclusion above
  // already uses -- the design doc's own accepted fallback, and the next
  // bucket restores the whole pool.
  const serveBucket = computeServeBucket()
  const nowSeconds = () => Math.floor(Date.now() / 1000)

  // Batched marker-state read (query-amplification fix, 22 Aug 2026): the
  // per-candidate loop below used to call resolveWordTokenAnchor for EVERY
  // ranked candidate it tried (1 read), and on a fresh item additionally
  // insertServeMarker (1 write) then, only on a concurrent-conflict, a second
  // resolveWordTokenAnchor (1 more read) -- up to 3 sequential Neon round
  // trips per skipped candidate. Once every item in the pool already has a
  // redeemed marker in the current bucket (the ordinary end state of an
  // active bucket, not an edge case), a single GET walked the ENTIRE pool
  // that way -- ~50 items * 3 round trips -- before returning the
  // 'round exhausted' 409, and the client's "keep going" loop repeated that
  // for the rest of the bucket. Fetching this bucket's marker rows for the
  // WHOLE candidate pool in one query and filtering in memory turns the
  // fully-exhausted-bucket case into exactly one round trip.
  //
  // `serve_bucket = ${serveBucket}` rather than `resolveWordTokenAnchor`'s own
  // `created_at >= now() - ttlSeconds` window: the two are equivalent here
  // because `ITEM_TOKEN_TTL_SECONDS === SERVE_BUCKET_MS / 1000` by
  // construction (word-token-anchor.ts's own invariant) and
  // `events_serve_bucket_uidx` already guarantees at most ONE
  // 'board_token_issued' marker per (student, item, game type, serve_bucket)
  // -- so there is no "oldest of several" tie to resolve the way the
  // single-item anchor query's `order by s.id asc limit 1` handles across a
  // TTL window; a bucket has at most one row per item to begin with.
  //
  // Fail-OPEN on a lookup error, matching resolveWordTokenAnchor's own
  // posture (this is a yield optimisation, never a security boundary, per
  // the design doc's Rule 1 closing paragraphs): an empty map here just means
  // every candidate falls through to the resolve-or-insert path below exactly
  // as it did before this fix, so a transient failure costs yield, not
  // correctness or an outright refusal.
  let markerState = new Map<string, { nonce: string; createdAtIat: number; redeemed: boolean }>()
  try {
    const markerRows = (await sql`
      select s.content_item_id as content_item_id, s.question_id as nonce,
        extract(epoch from s.created_at) as created_at_iat,
        exists (
          select 1 from events r
          where r.event_type = 'question_answered' and r.answer_nonce = s.question_id
        ) as redeemed
      from events s
      where s.event_type = 'board_token_issued' and s.game_type = ${WORD_GAME_TYPE}
        and s.student_id = ${student.id} and s.serve_bucket = ${serveBucket}
        and s.content_item_id = any(${poolForRound.map((r) => r.id)})
    `) as Array<{
      content_item_id: string
      nonce: string | null
      created_at_iat: string | number
      redeemed: boolean
    }>
    markerState = new Map(
      markerRows
        .filter((r) => r.nonce !== null)
        .map((r) => [
          r.content_item_id,
          { nonce: r.nonce as string, createdAtIat: Math.floor(Number(r.created_at_iat)), redeemed: r.redeemed },
        ])
    )
  } catch (err) {
    console.error('word/question: batched marker-state lookup failed, falling back to per-candidate resolution', err)
  }

  let pool = poolForRound
  let chosen: (typeof poolForRound)[number] | null = null
  let difficultyHonored = false
  let token: string | null = null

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

    // SERVE-SIDE RE-ISSUE (design doc, "Rule 1" closing paragraphs): a yield
    // optimisation, NOT a security property -- app/api/word/answer/route.ts's
    // own anchor resolution is what's actually safe regardless of what this
    // does. Rule 2's ranking above can legitimately pick the SAME never-yet-
    // answered item on back-to-back GETs (its rank doesn't change until it is
    // actually answered), and without this check every such GET would write a
    // brand new `board_token_issued` marker row for an item that already has
    // one sitting live and un-redeemed -- pure write noise. Sourced from the
    // batched `markerState` read above instead of a per-candidate DB call --
    // zero extra round trips for every candidate this bucket already marked.
    const existingMarker = markerState.get(candidate.id)

    if (existingMarker) {
      if (existingMarker.redeemed) {
        // "The lockout case" (design doc, Rule 1b): this item was already
        // scored this bucket, so its supply is spent. No refusal, just
        // exclude in memory and try the next-ranked candidate -- entirely
        // free now that redeemed status came from the batch read.
        pool = pool.filter((r) => r.id !== candidate.id)
        continue
      }
      const remainingLifeSeconds = existingMarker.createdAtIat + ITEM_TOKEN_TTL_SECONDS - nowSeconds()
      if (remainingLifeSeconds < NEAR_DEAD_THRESHOLD_SECONDS) {
        // Near-dead anchor (design doc, "Near-dead anchors"): unavailable for
        // this cycle, not re-issued. Exclude and try the next-ranked
        // candidate -- same 'round exhausted' fallback if that empties the
        // pool, no new response shape.
        pool = pool.filter((r) => r.id !== candidate.id)
        continue
      }
      // Live, not near-dead -- re-issue against it. Critically, stamp the
      // re-issued token with the ANCHOR's own original `iat` (`iatOverride`),
      // not "now". A fresh iat here would let the token look valid to
      // readBoardToken for a whole new TTL even after the anchor itself has
      // aged out of resolveWordTokenAnchor's own TTL window at submit time --
      // two stacked TTLs of exposure instead of one (see issueBoardToken's
      // own comment). No marker insert: one already exists and is live.
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = issueBoardToken([candidate.id], student.id, difficultyHonored, undefined, WORD_GAME_TYPE, existingMarker.createdAtIat)
      break
    }

    // No marker for this item in this bucket, per the batch read -- the
    // first survivor. This is the ONLY per-candidate DB round trip left in
    // the ordinary path: mint a candidate token/nonce and try to claim the
    // supply for (student, item, game type, bucket) with it. iat is "now"
    // (no override): this candidate nonce has no anchor row yet to derive one
    // from. The resolve-or-insert race handling from here down is UNCHANGED
    // from before this fix -- it is the security-relevant half (Rule 1b's
    // supply constraint), the batching above only removed the probing that
    // used to precede it.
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
    })

    if (outcome === 'error') {
      // A genuine driver failure, not a supply conflict -- fail the request
      // outright rather than silently degrade into an exclude-and-retry loop
      // over the whole item pool. insertServeMarker has already logged the
      // underlying error.
      return Response.json({ ok: false, error: 'failed to issue question' }, { status: 500 })
    }

    if (outcome === 'inserted') {
      // This request's own candidate nonce won the supply race -- the
      // candidate token minted above is already correct as-is, no re-issue
      // needed.
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = candidateToken
      break
    }

    // outcome === 'conflict': a concurrent GET already holds the supply for
    // this exact (student, item, game type, bucket) key -- this call's own
    // candidate token/nonce is discarded (it was never written anywhere).
    // Re-read the anchor to find out which nonce actually won. Not sourced
    // from `markerState`: that read ran before this race resolved, so it
    // cannot know the winner.
    const winningAnchor = await resolveWordTokenAnchor(sql, {
      studentId: student.id,
      itemId: candidate.id,
      gameType: WORD_GAME_TYPE,
      ttlSeconds: ITEM_TOKEN_TTL_SECONDS,
    })
    if (winningAnchor) {
      // A marker that just won an insert race cannot plausibly already be
      // near-dead (ITEM_TOKEN_TTL_SECONDS is minutes, the threshold is
      // seconds), so no near-dead check is needed on this path.
      chosen = candidate
      difficultyHonored = selection.difficultyHonored
      token = issueBoardToken([candidate.id], student.id, difficultyHonored, undefined, WORD_GAME_TYPE, winningAnchor.createdAtIat)
      break
    }

    // The conflicting marker's own anchor came back null -- it is already
    // REDEEMED (resolveWordTokenAnchor's own query excludes redeemed rows),
    // i.e. this item was already scored this bucket. "The lockout case": no
    // refusal, just try a different item.
    pool = pool.filter((r) => r.id !== candidate.id)
  }

  if (!chosen || !token) {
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
  })
}
