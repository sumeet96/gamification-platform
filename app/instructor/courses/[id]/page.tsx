import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { ChevronLeft, Upload, Search, Users, Puzzle, Layers } from 'lucide-react'
import Link from 'next/link'
import ReviewQueue from './review-queue'
import PdfUploader from './pdf-uploader'
import type { TrackedJob } from './pdf-uploader'
import RebuildGamesButton from './rebuild-games-button'
import RecomposeBoardsButton from './recompose-boards-button'
import { deriveGamesState, getGamesMessage, getConnectionsIssueDetail, deriveJobState } from '@/lib/instructor/upload-status'

export const dynamic = 'force-dynamic'

// Only alphanumerics and underscore -- matches the `src_` + hex ids
// createUploadSession mints (upload-actions.ts:23). Anything else is treated
// as absent, never as an error.
const SOURCE_ID_RE = /^[A-Za-z0-9_]{1,64}$/

// Was 50, which silently truncated the Approved list: 68 items were already
// approved on the pilot course while the stats panel beside it counted them
// uncapped, so the oldest 18 could not be selected or sent back to pending and
// nothing said so. A cap still exists so a runaway bank cannot render
// unbounded, but it now sits well above a realistic single course (~20
// sessions of material), rather than below the count already on disk.
const REVIEW_LIST_LIMIT = 5000

export default async function CourseManagementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ source?: string | string[] }>
}) {
  const instructor = await getCurrentInstructor()
  if (!instructor) redirect('/login')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  const { id } = await params;
  const courseId = parseInt(id, 10)
  if (isNaN(courseId)) redirect('/instructor')

  const [course] = await sql`
    select id, name, join_code from courses
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) redirect('/instructor')

  // `?source=` scopes the queue to one upload. `source` arrives as a string
  // normally but as string[] when the query string repeats the key
  // (?source=a&source=b) -- Next 16 does not collapse that for us. Any shape
  // other than a single plain string is treated as absent, not an error: a
  // stale or tampered tab must fall back to the unfiltered queue, never throw.
  const rawSource = (await searchParams).source
  const sourceParamPresent = rawSource !== undefined
  const sourceCandidate = typeof rawSource === 'string' ? rawSource : undefined
  const sourceSyntaxValid = sourceCandidate !== undefined && SOURCE_ID_RE.test(sourceCandidate)

  let filterSource: { id: string; title: string } | null = null
  if (sourceSyntaxValid) {
    // Ownership check -- without this, `?source=` is a straight IDOR into
    // another instructor's unreviewed items, with live approve/reject
    // buttons attached to them.
    // Scoped by course as well as uploader. Without the course_id half, an
    // instructor who runs two courses could pass a source id from course 9
    // while viewing course 8: the lookup would succeed, so the green "showing
    // questions from <title> only" banner would render, while the item
    // queries below -- which do require course_id -- returned nothing. The
    // instructor would see a named deck with zero questions and reasonably
    // conclude the upload produced none, instead of falling through to the
    // "filter could not be applied" notice that exists for exactly this.
    const [owned] = await sql`
      select id, title from sources
      where id = ${sourceCandidate}
        and uploaded_by = ${instructor.id}
        and course_id = ${courseId}
    `
    if (owned) filterSource = { id: owned.id, title: owned.title }
  }

  // A `source` param was supplied but did not survive validation/ownership --
  // note it, but never throw, redirect, or 404 for a stale tab.
  const sourceFilterIgnored = sourceParamPresent && !filterSource

  // Fetch content items for review, scoped to THIS instructor and THIS course
  // via content_items.source_id -> sources.{uploaded_by, course_id} (db/027).
  // Before this join existed, every instructor saw and could approve/reject
  // every other instructor's items -- a long-standing bug, now closed.
  //
  // A source with course_id IS NULL (the CLI content pipeline's rows --
  // scripts/generate-questions.mjs and generate-terms.mjs never set it)
  // never satisfies `s.course_id = ${courseId}`, so CLI-generated content is
  // excluded from this queue by design. That is deliberate, not a bug: it has
  // no owning instructor either (uploaded_by is also null there), so it has
  // nowhere scoped to appear.
  //
  // Two branches rather than one query with a nullable `?source=` parameter:
  // a bare `${x} is null or source_id = ${x}` leaves the Neon HTTP driver
  // without enough information to infer the parameter's type. The cost is
  // that the column lists below are duplicated -- KEEP THEM IDENTICAL. Adding
  // a column to one branch and not the other yields a queue whose contents
  // depend on whether a filter happens to be active. instructor.id and
  // courseId are never nullable, so they don't need the same branching --
  // only the optional `?source=` filter does, and it composes with (is
  // applied on top of, never instead of) the instructor+course scope.
  //
  // The filter uses `filterSource.id` -- the id the DB returned for a row
  // already proven to be this instructor's -- never the raw query parameter.
  const items = filterSource
    ? await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
          and ci.source_id = ${filterSource.id}
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `
    : await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `

  // Approved view (Task 2): same shape, same scoping, `reviewed_at is not
  // null` instead of `is null`. Composes with `?source=` the same way pending
  // does, so the "showing questions from X only" banner stays true no matter
  // which tab the instructor is on.
  const approvedItems = filterSource
    ? await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is not null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
          and ci.source_id = ${filterSource.id}
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `
    : await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is not null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `

  // Same instructor+course scope as the queries above -- an unscoped stats
  // query would leak counts of other instructors' (and other courses')
  // items even though the queue itself is now correctly scoped.
  const [stats] = await sql`
    select
      count(*) filter (where ci.retired_at is null and ci.reviewed_at is not null) as approved_count
    from content_items ci
    join sources s on s.id = ci.source_id
    where s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
  `

  // Games (board-building) status per source -- increment 6 of the six-tiles
  // plan. Scoped identically to every other query on this page
  // (s.uploaded_by AND s.course_id, db/027) so an instructor only ever sees,
  // and can only ever rebuild, sources they uploaded to a course they own.
  // deriveGamesState/getGamesMessage are the same functions the upload poller
  // in pdf-uploader.tsx uses -- this list is not polled (it is a plain server
  // render, refreshed via router.refresh() after a rebuild), so "now" here is
  // just the request time, not a live clock.
  // Extra columns beyond what the Game Boards panel below needs (dbStatus, createdAt,
  // processingMessage, processingUpdatedAt, hasSubmittedBatchWork) exist so this one query can also
  // seed the upload tracker (`initialJobs` below) -- one round trip rather than a second query
  // duplicating status-actions.ts's shape.
  const sourceRows = await sql`
    select
      s.id, s.title, s.games_status as "gamesStatus",
      s.games_built_at as "gamesBuiltAt", s.games_report as "gamesReport", s.lint_warnings as "lintWarnings",
      s.status as "dbStatus", s.created_at as "createdAt",
      s.processing_message as "processingMessage", s.processing_updated_at as "processingUpdatedAt",
      exists (
        select 1 from generation_work_items w
        where w.source_id = s.id and w.status = 'submitted'
      ) as "hasSubmittedBatchWork"
    from sources s
    where s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
    order by s.created_at desc
  `

  // Seeds the client-side upload tracker with any source still mid-pipeline when the page loads.
  // Without this, `jobs` in pdf-uploader.tsx starts empty on every reload -- populated only by an
  // upload made in that same browser session -- so the "Run sweep now" button (which only renders
  // while a tracked job is batch_parked) had no way to ever come back for a batch parked in a
  // previous session (review HIGH 1: the one control that rescues a parked batch vanished on
  // reload, in the exact case -- a multi-hour park -- it exists for). Scoped to 'pending' and
  // 'processing' only: a 'ready' or 'failed' source has nothing left for the tracker to show or the
  // sweep button to act on. deriveJobState/deriveGamesState are the SAME functions the client
  // poller (pdf-uploader.tsx) and status-actions.ts's poll response use, so a freshly loaded page
  // can never disagree with a live poll about what state a source is in.
  const initialJobs: TrackedJob[] = sourceRows
    .filter(s => s.dbStatus === 'pending' || s.dbStatus === 'processing')
    .map(s => ({
      fileName: s.title as string,
      sourceId: s.id as string,
      state: deriveJobState(
        s.dbStatus,
        s.createdAt.toISOString(),
        Date.now(),
        s.processingUpdatedAt ? s.processingUpdatedAt.toISOString() : undefined,
        s.hasSubmittedBatchWork
      ),
      // Unknown until the first client-side poll -- content_items isn't joined into this query,
      // and getJobMessage never reads itemCount for a non-'ready' state, so this is never shown.
      itemCount: 0,
      processingMessage: s.processingMessage,
      processingUpdatedAt: s.processingUpdatedAt ? s.processingUpdatedAt.toISOString() : null,
      hasSubmittedBatchWork: s.hasSubmittedBatchWork,
      gamesState: deriveGamesState(s.gamesStatus, s.gamesBuiltAt ? s.gamesBuiltAt.toISOString() : null, Date.now()),
      connectionsDrafted: s.gamesReport?.connections?.drafted ?? 0,
      connectionsIssueDetail: getConnectionsIssueDetail(s.gamesReport),
    }))

  const gamesRows = sourceRows.map(s => {
    const gamesState = deriveGamesState(s.gamesStatus, s.gamesBuiltAt ? s.gamesBuiltAt.toISOString() : null, Date.now())
    const connectionsDrafted = s.gamesReport?.connections?.drafted ?? 0
    return {
      id: s.id as string,
      title: s.title as string,
      lintWarnings: (s.lintWarnings || []) as string[],
      gamesState,
      message: getGamesMessage(gamesState, connectionsDrafted, getConnectionsIssueDetail(s.gamesReport)),
      // "Rebuild games" only where a retry is meaningful: never while a build
      // is actually in flight (that just races the worker's own claim), and
      // never on 'games_ready' (nothing to fix).
      canRebuild: gamesState === 'games_failed' || gamesState === 'games_partial' ||
        gamesState === 'games_stalled' || gamesState === 'not_attempted',
    }
  })

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <Link
            href="/instructor"
            className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-slate-400" />
          </Link>
          <div className="flex-1">
            <h1 className="text-3xl font-black text-white">
              {course.name}
            </h1>
            <p className="text-slate-400 text-sm">
              Course Code: <span className="font-mono text-emerald-400">{course.join_code}</span>
            </p>
          </div>
          {/* Without this the roster route has no way in at all. */}
          <Link
            href={`/instructor/courses/${course.id}/roster`}
            className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-800/50"
          >
            <Users className="w-4 h-4 text-emerald-400" />
            Roster
          </Link>
          {/* Increment 7: without this the Connections board-formation page has no way in either. */}
          <Link
            href={`/instructor/courses/${course.id}/connections`}
            className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-800/50"
          >
            <Layers className="w-4 h-4 text-emerald-400" />
            Connections
          </Link>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          
          {/* Upload Section (Left Col) */}
          <div className="lg:col-span-1 space-y-6">
            <GlassPanel className="p-6">
              <h2 className="text-xl font-bold text-white mb-4 flex items-center gap-2">
                <Upload className="w-5 h-5 text-emerald-400" />
                Upload Materials
              </h2>
              <p className="text-sm text-slate-400 mb-6">
                Upload your lecture slides or course PDFs. The AI will process these to generate new quiz questions and vocabulary terms.
              </p>
              
              <PdfUploader courseId={courseId} courseJoinCode={course.join_code} initialJobs={initialJobs} />
            </GlassPanel>

            <GlassPanel className="p-6">
              <h3 className="font-bold text-white mb-2">Review Queue Stats</h3>
              <div className="flex justify-between items-center text-sm py-2 border-b border-slate-800">
                <span className="text-slate-400">Pending Review</span>
                <span className="text-white font-bold">{items.length}</span>
              </div>
              <div className="flex justify-between items-center text-sm py-2">
                <span className="text-slate-400">Approved</span>
                <span className="text-emerald-400 font-bold">{stats.approved_count}</span>
              </div>
            </GlassPanel>

            {/* Game boards (crossword + Connections drafts) per source. A healthy run means the
                crossword is ready and N Connections groups await selection -- getGamesMessage
                already encodes that "drafted" is not "playable"; this panel never rewords it. */}
            {gamesRows.length > 0 && (
              <GlassPanel className="p-6">
                <h3 className="font-bold text-white mb-4 flex items-center gap-2">
                  <Puzzle className="w-5 h-5 text-emerald-400" />
                  Game Boards
                </h3>
                <div className="flex flex-col gap-3">
                  {gamesRows.map(row => (
                    <div key={row.id} className="flex flex-col gap-1 py-2 border-b border-slate-800 last:border-b-0">
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-sm text-slate-300 truncate">{row.title}</span>
                        {row.canRebuild && <RebuildGamesButton sourceId={row.id} courseId={courseId} />}
                      </div>
                      <span className={`text-xs ${row.gamesState === 'games_failed' || row.gamesState === 'games_stalled' ? 'text-red-400' : 'text-slate-400'}`}>
                        {row.gamesState === 'not_attempted' ? 'Not built yet.' : row.message}
                      </span>
                      {row.lintWarnings.length > 0 && (
                        <span className="text-xs text-amber-500 mt-1">
                          Warning: {row.lintWarnings.length} broken links ignored during vault ingestion.
                        </span>
                      )}
                    </div>
                  ))}
                </div>
                {/* Course-level, not per-source: POST /boards is subject-wide in its WORK even
                    though it takes a source id -- see recomposeBoards' doc comment. This is the only
                    affordance that pulls newly APPROVED terms into boards without waiting for the
                    next upload to trigger a build. */}
                <RecomposeBoardsButton
                  courseId={courseId}
                  anyBuilding={gamesRows.some(r => r.gamesState === 'building')}
                />
              </GlassPanel>
            )}
          </div>

          {/* Review Section (Right Col) */}
          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Search className="w-5 h-5 text-emerald-400" />
                Review Generated Questions
              </h2>
            </div>

            {filterSource && (
              <div className="flex items-center justify-between gap-4 mb-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm">
                <span className="text-emerald-300">
                  Showing questions from <span className="font-semibold">{filterSource.title}</span> only.
                </span>
                <Link
                  href={`/instructor/courses/${courseId}`}
                  className="font-semibold text-emerald-400 underline hover:text-emerald-300"
                >
                  Show all
                </Link>
              </div>
            )}

            {sourceFilterIgnored && (
              <div className="mb-4 rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3 text-sm text-slate-400">
                The link's source filter could not be applied, so this shows the full queue.
              </div>
            )}

            <ReviewQueue items={items} approvedItems={approvedItems} courseId={courseId} />
          </div>
          
        </div>
      </div>
    </main>
  )
}
