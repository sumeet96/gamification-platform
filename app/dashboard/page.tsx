import Link from 'next/link'
import GlassPanel from '@/components/GlassPanel'
import StatCard from '@/components/StatCard'
import GameTile from '@/components/GameTile'
import LogoutButton from '@/components/LogoutButton'
import CourseSwitcher, { type EnrolledCourse } from '@/components/CourseSwitcher'
import { GAME_REGISTRY, type GameEntry } from '@/lib/games/registry'
// Server Component reading straight from the route handlers' own exported GET
// functions — not fetch('/api/stats') over HTTP. Both handlers already derive
// identity from the session cookie via getCurrentStudent(), so calling them
// in-process here gets the same auth + query logic as the client fetch used
// to have, without a second HTTP round trip and without duplicating the SQL
// (which lives in app/api/*/route.ts, out of scope for this change).
import { GET as getStats } from '@/app/api/stats/route'
import { GET as getMe } from '@/app/api/auth/me/route'
import { getSql } from '@/lib/db/client'
import { getCurrentStudentCourseId } from '@/lib/auth/current-student'
import { getCurrentStudentGameAvailability, type StudentGameAvailability } from '@/lib/content/game-availability'
import type { ExperimentalArm } from '@/lib/game/experimental-arm'
import LeaderboardPanel from './leaderboard-panel'

interface StatsOk {
  ok: true
  net: number
  gross: number
  potential: number
  answered: number
  correct: number
  wrong: number
  rounds_played: number
  continues: number
  sessions: number
  accuracyPct: number | null
  lastPlayedAt: string | null
  byGame: Array<{
    gameId: string
    answered: number
    correct: number
    boards: number
    net: number
    played: boolean
    pctCorrect: number | null
  }>
}
interface ApiErr {
  ok: false
  error: string
}
type StatsResponse = StatsOk | ApiErr

interface MeOk {
  ok: true
  id: string
  name: string | null
  // Factor A only (lib/game/experimental-arm.ts) -- getMe() actually returns
  // this. Factor B (comparison_arm) is deliberately NOT on this route; see
  // getCurrentStudentComparisonArm's header (lib/auth/current-student.ts) for
  // why. Not currently read below -- see the destructuring call site.
  arm: ExperimentalArm | null
}
type MeResponse = MeOk | ApiErr

// Only games with a real route go here; the not-yet-built games never
// navigate (GameTile renders them as a non-clickable div when enabled=false),
// so they don't need an entry. Match owns its own lever-setup screen
// (app/games/match/page.tsx) rather than going through /game-setup, since
// that page's constants (roundLength, quiz-only points) are quiz-specific.
const HREF_BY_ID: Record<string, string> = {
  quiz: '/game-setup',
  'quiz-normal': '/game-setup?mode=normal',
  'quiz-rapid': '/game-setup?mode=rapid',
  match: '/games/match',
  'choose-word': '/games/word',
  // Package A5: routes/page shipped, registry `enabled` still false pending a
  // live Neon play (docs/NEXT_SESSION_BUILD_BRIEF.md's acceptance checklist)
  // -- wired here now so flipping that one flag is enough to make the tile
  // playable, rather than also needing this file touched at the same time.
  connections: '/games/connections',
  // Package A6: routes + page shipped, registry `enabled` still false --
  // crossword's `lever: 'both'` is declared but genuinely not consumed yet
  // (see app/games/crossword/page.tsx's header), which is the hard
  // constraint blocking `enabled: true` (lib/games/registry.ts's crossword
  // comment). Wired here now for the same reason Connections was: flipping
  // that one flag is enough once the lever mechanic exists.
  crossword: '/games/crossword',
}

// The quiz tile is one conceptual game; its availability reader verifies both
// internal serving modes before allowing a fresh start.
const AVAILABILITY_KEY_BY_TILE: Record<string, keyof StudentGameAvailability['games']> = {
  quiz: 'quiz',
  match: 'match',
  'choose-word': 'choose-word',
  connections: 'connections',
  crossword: 'crossword',
}

// The tile blurb is the student's only advance notice of what a game pays, so it has to
// stay truthful as points shapes are added. Exhaustive switch, not a ternary: the `never`
// default makes a new Points kind a compile error here instead of a tile that silently
// describes the wrong economy.
function pointsBlurb(entry: GameEntry): string {
  const p = entry.points
  switch (p.kind) {
    case 'flat':
      return `+${p.correct} / ${p.wrong} pts per answer`
    case 'guessCount':
      return `Up to +${p.byGuessCount[0]} pts, scored by guess count`
    case 'board':
      return `+${p.perPair} per pair, +${p.perfectBonus} for a clean board`
    case 'partition':
      return `+${p.perGroup} per group, +${p.perfectBonus} for zero mistakes`
    case 'grid':
      return `+${p.perEntry} / ${p.perWrong} per word, +${p.perfectBonus} for a clean grid`
    default: {
      const exhaustive: never = p
      throw new Error(`pointsBlurb: unhandled points kind ${JSON.stringify(exhaustive)}`)
    }
  }
}

// BUG FIX: this used to be an inline `played.answered > 0` check at the tile-render
// call site below, which is only true for the four games that write question_answered
// (quiz-normal, quiz-rapid, choose-word, match) -- Connections and Crossword write
// guess_submitted/group_solved/board_complete and check_spent/board_complete instead
// (see app/api/connections/submit/route.ts and app/api/crossword/submit/route.ts), so
// both permanently read "Not played yet" no matter how much a student actually played.
// `played`/`pctCorrect` on each byGame row now come from the server
// (lib/games/play-summary.ts's playSummaryForGame, via app/api/stats/route.ts), computed
// from each game's own event vocabulary -- this function only decides how to word it.
function gameActivityBlurb(gameId: string, g: StatsOk['byGame'][number] | undefined): string {
  if (!g || !g.played) return 'Not played yet'
  if (gameId === 'connections' || gameId === 'crossword') {
    // No "items answered" concept for these two -- boards completed is the
    // analogous count. `pctCorrect` is null (never shown as "0%") until at
    // least one board_complete row exists, even if the student has already
    // made guesses/checks (played === true) on the current board.
    if (g.boards === 0) return 'In progress'
    const noun = gameId === 'connections' ? 'board' : 'grid'
    const boardsLabel = `${g.boards} ${noun}${g.boards === 1 ? '' : 's'} completed`
    return g.pctCorrect !== null ? `${boardsLabel} · ${g.pctCorrect}% correct` : boardsLabel
  }
  return g.pctCorrect !== null ? `${g.answered} answered · ${g.pctCorrect}% correct` : `${g.answered} answered`
}

function formatLastPlayed(iso: string | null): string {
  if (!iso) return 'Never'
  // This renders on the server (UTC on Vercel), but the pilot cohort is Prof.
  // Singh's course at XLRI — IST throughout — so the display zone is pinned
  // explicitly rather than left to follow the server's clock: without this an
  // IST student playing at 01:00 on 5 Aug would see "4 Aug" here.
  // Locale and timezone both pinned. `undefined` locale means "whatever the runtime defaults to",
  // which differs between a dev machine and Vercel, and the pilot cohort is IST either way. Pinning
  // also keeps this safe to move into a client component later without a hydration mismatch.
  return new Date(iso).toLocaleDateString('en-IN', { month: 'short', day: 'numeric', timeZone: 'Asia/Kolkata' })
}

/** The dashboard spine (package D1) — points, activity, and every game in
 *  GAME_REGISTRY as a tile, per the professor's first instruction: "you need
 *  to have a dashboard kind of a thing where quiz is one part of it." */
export default async function DashboardPage() {
  const [statsRes, meRes, gameAvailability] = await Promise.all([getStats(), getMe(), getCurrentStudentGameAvailability()])
  const statsData = (await statsRes.json()) as StatsResponse
  const meData = (await meRes.json()) as MeResponse

  if (!statsData.ok) {
    // proxy.ts already redirects a fully signed-out visitor to /login before this
    // component ever renders, so the only way to land here is a cookie that expires
    // mid-request or a DB hiccup — handle it sensibly rather than crashing on
    // undefined stats.
    return (
      <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-16 flex items-center justify-center">
        <GlassPanel className="max-w-md p-8 text-center">
          <p className="text-slate-300 font-semibold mb-4">
            {statsData.error === 'not signed in'
              ? "You're signed out."
              : "Couldn't load your dashboard right now — try refreshing in a bit."}
          </p>
          <Link href="/login" className="text-emerald-300 font-black hover:text-emerald-200">
            Go to login →
          </Link>
        </GlassPanel>
      </main>
    )
  }

  const stats = statsData
  const name = meData.ok ? meData.name : null
  // Pooled across every game the student has played (app/api/stats/route.ts's
  // accuracyPct, from lib/games/play-summary.ts's correctRatioForGame) -- no longer
  // lifetime question_answered/is_correct alone, which left Connections and Crossword
  // activity out of this headline number even after the per-game tiles were fixed to
  // read from their own event vocabulary (see that module's header). Null, not 0%, when
  // the student has no countable activity at all.
  // Negative marking is real: gross is what was earned before penalties, net is what
  // was kept, and the gap between them is what negative marking actually cost.
  const gap = stats.gross - stats.net

  // Every course this student is enrolled in -- no longer `limit 1`. A student
  // at XLRI takes several electives, and the platform now lets one account hold
  // all of them (app/api/courses/join/route.ts).
  //
  // Which one is ACTIVE is not decided here. resolveCurrentStudentCourseId()
  // (lib/auth/current-student.ts) is the single authority, reading the
  // active-course cookie and validating it against these same rows; this page
  // asks it rather than re-deriving, so the switcher can never show a different
  // course from the one the game routes are actually serving.
  const sql = getSql()
  let courses: EnrolledCourse[] = []
  let activeCourseId: string | null = null
  if (sql && meData.ok) {
    try {
      const enrollRes = await sql`
        select c.id, c.name, c.join_code
        from course_enrollments ce
        join courses c on c.id = ce.course_id
        where ce.student_id = ${meData.id}
        order by ce.enrolled_at asc
      `
      // The Neon driver types rows as Record<string, any>, so the shape is
      // asserted here rather than in the callback parameter.
      courses = (enrollRes as Array<{ id: number | string; name: string; join_code: string }>).map((r) => ({
        id: String(r.id),
        name: r.name,
        joinCode: r.join_code,
      }))
      activeCourseId = await getCurrentStudentCourseId()
    } catch (e) {
      // Ignore if DB fails -- the switcher simply renders nothing, and every
      // game route fails closed on its own course resolution anyway.
    }
  }

  // byGame may contain a 'unknown' bucket for events logged before game_type existed
  // (see app/api/stats/route.ts). It never matches a GAME_REGISTRY id, so the loop
  // below simply never gives it a tile — its rows are still counted in the lifetime
  // totals above (net/gross/answered/etc. come from the whole-events aggregate, not
  // from byGame), so nothing is silently dropped, it's just not shown per-game.
  const byGameMap = new Map(stats.byGame.map((g) => [g.gameId, g]))

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        <div className="mb-8">
          <div className="flex justify-between items-center mb-4">
            <CourseSwitcher courses={courses} activeCourseId={activeCourseId} />
            <LogoutButton />
          </div>
          <div className="text-center">
            <h1 className="text-4xl font-black text-white mb-2">
              {stats.rounds_played === 0 
                ? `Welcome${name ? `, ${name}` : ''}!` 
                : `Welcome back${name ? `, ${name}` : ''}!`}
            </h1>
            <p className="text-slate-400 text-lg">
              {stats.rounds_played === 0
                ? 'Pick a game and play your first round.'
                : "Ready to sharpen your mind? Let's keep it going! 🔥"}
            </p>
          </div>
        </div>

        {/* Points: gross vs net vs the gap between them — negative marking is real, so
            a student must see what they earned versus what they kept, not just net. */}
        <section className="mb-10">
          <h2 className="text-white font-black text-xl mb-4">Points</h2>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <StatCard label="Gross" value={stats.gross} accent="amber" hint="earned before penalties" />
            <StatCard label="Net" value={stats.net} accent="emerald" hint="after negative marking" />
            <StatCard label="Lost to penalties" value={gap} accent="violet" hint="gross minus net" />
            <StatCard label="Potential" value={stats.potential} accent="sky" hint="if every answer were correct" />
          </div>
        </section>

        {/* Activity */}
        <section className="mb-10">
          <h2 className="text-white font-black text-xl mb-4">Activity</h2>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <GlassPanel className="p-4 text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-1">Rounds</p>
              <p className="text-2xl font-black text-white">{stats.rounds_played}</p>
            </GlassPanel>
            <GlassPanel className="p-4 text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-1">Accuracy</p>
              <p className="text-2xl font-black text-white">
                {stats.accuracyPct !== null ? `${stats.accuracyPct}%` : '—'}
              </p>
            </GlassPanel>
            <GlassPanel className="p-4 text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-1">Continues</p>
              <p className="text-2xl font-black text-white">{stats.continues}</p>
            </GlassPanel>
            <GlassPanel className="p-4 text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-1">Sessions</p>
              <p className="text-2xl font-black text-white">{stats.sessions}</p>
            </GlassPanel>
            <GlassPanel className="p-4 text-center">
              <p className="text-slate-400 text-xs uppercase font-semibold mb-1">Last played</p>
              <p className="text-2xl font-black text-white">{formatLastPlayed(stats.lastPlayedAt)}</p>
            </GlassPanel>
          </div>
        </section>

        <LeaderboardPanel />

        {/* Games — the spine. Driven entirely by GAME_REGISTRY, never a hardcoded
            list, so a game added to the registry later needs no change here.

            DISABLED ENTRIES ARE FILTERED OUT (1 Sep 2026). They used to render as
            greyed, non-clickable tiles: fill-blanks (WP A2) and wordle (WP A4),
            neither ever built. A student cannot act on a tile that will never open
            during the pilot, so it was noise on the one screen that has to stay
            legible. This does not contradict the professor's first instruction
            quoted on DashboardPage above -- "a dashboard kind of a thing where quiz
            is one part of it" asks for a multi-game spine, which the six enabled
            tiles are; it never asked for unbuilt games to be displayed.

            The REGISTRY ENTRIES STAY. GuessCountPoints exists solely for wordle's
            scoring shape, and LeverSupport's doc comment cites wordle's 'none' entry
            as the precedent crossword's 'time' case generalises from -- deleting
            them would orphan a type and dangle an explanation. `enabled` is the
            display gate; the registry stays the record of what was considered.

            Filtering on entry.enabled ALONE, deliberately -- NOT on `playable`
            below. An enabled game with no HREF_BY_ID route is a MISCONFIGURATION,
            and it must stay visible as a dead tile rather than silently vanishing
            from the dashboard, which is exactly how it would go unnoticed. */}
        <section>
          <h2 className="text-white font-black text-xl mb-4">Games</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {GAME_REGISTRY.filter((entry) => entry.enabled).map((entry) => {
              const href = HREF_BY_ID[entry.id]
              // A tile is only actually playable if the registry says so AND a route
              // exists for it here. Checking entry.enabled alone would let someone
              // flip enabled: true (the documented way to ship A1-A4) before wiring
              // HREF_BY_ID, rendering a full-colour, clickable tile that goes to '#'
              // and does nothing. Locked-until-both-are-true is the safe default —
              // throwing instead would take down the whole dashboard (the spine) for
              // every student over one missing route entry.
              const routeAvailable = entry.enabled && Boolean(href)
              const availabilityKey = AVAILABILITY_KEY_BY_TILE[entry.id]
              const availability = availabilityKey ? gameAvailability.games[availabilityKey] : null
              // A release status is authoritative only when it was resolved
              // server-side for this student and active course. An unresolved
              // lookup blocks a new start; an old live attempt remains the
              // one exception, so it can be resumed after publication moves
              // to a newer release.
              const canResume = gameAvailability.resolved && Boolean(availability?.resumable)
              const canStart = gameAvailability.resolved && Boolean(availability?.available)
              const playable = routeAvailable && (canStart || canResume)
              // A recovered quiz anchor is mode-bound. Sending a saved rapid
              // attempt through setup's normal default would make its server
              // recovery path select the wrong mode after a release change.
              const tileHref = entry.id === 'quiz' && canResume
                ? `/game-setup?mode=${availability?.resumeMode ?? 'normal'}`
                : href ?? '#'
              let played = byGameMap.get(entry.id)
              if (entry.id === 'quiz') {
                const normal = byGameMap.get('quiz-normal')
                const rapid = byGameMap.get('quiz-rapid')
                const legacy = byGameMap.get('quiz')
                const items = [normal, rapid, legacy].filter((x): x is NonNullable<typeof x> => Boolean(x))
                if (items.length > 0) {
                  const answered = items.reduce((sum, x) => sum + x.answered, 0)
                  const correct = items.reduce((sum, x) => sum + x.correct, 0)
                  const hasPlayed = items.some((x) => x.played)
                  const pctCorrect = answered > 0 ? Math.round((correct / answered) * 100) : null
                  played = {
                    gameId: 'quiz',
                    answered,
                    correct,
                    boards: 0,
                    net: items.reduce((sum, x) => sum + x.net, 0),
                    played: hasPlayed,
                    pctCorrect,
                  }
                }
              }
              const unavailableMessage = !gameAvailability.resolved
                ? 'Availability unavailable'
                : !canStart
                  ? 'Not available in this release'
                  : undefined
              const blurb = canResume && !canStart
                ? 'Resume your saved round'
                : playable
                  ? gameActivityBlurb(entry.id, played)
                  : unavailableMessage ?? pointsBlurb(entry)
              return (
                <GameTile
                  key={entry.id}
                  id={entry.id}
                  displayName={entry.displayName}
                  primitive={entry.primitive}
                  enabled={playable}
                  href={tileHref}
                  blurb={blurb}
                  unavailableMessage={unavailableMessage}
                />
              )
            })}
          </div>
        </section>
      </div>
    </main>
  )
}
