import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { ChevronLeft, Upload, Search, Users, Layers, BarChart3 } from 'lucide-react'
import Link from 'next/link'
import ReviewQueue from './review-queue'
import PdfUploader from './pdf-uploader'
import ReleaseManager from './release-manager'
import SectionTimerControls, { type SectionTimerInfo } from './section-timer-toggle'
import { getCourseReleaseOverview } from '@/lib/content/releases'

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
const REVIEW_LIST_LIMIT = 500

export default async function CourseManagementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ source?: string | string[]; release?: string | string[] }>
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

  // Release membership, readiness and active-release state are all resolved
  // server-side. The UI only receives the instructor-scoped projection; it
  // never infers course membership from a URL or a selected checkbox.
  const releaseOverview = await getCourseReleaseOverview(courseId, instructor.id)
  const releaseRequested = (await searchParams).release
  const isReviewableCandidateRelease = (release: (typeof releaseOverview.releases)[number]) =>
    release.id !== releaseOverview.activeReleaseId
    && ['review', 'ready', 'generating', 'candidate'].includes(release.status)
  const requestedRelease = typeof releaseRequested === 'string'
    ? releaseOverview.releases.find((release) => release.id === releaseRequested && isReviewableCandidateRelease(release)) ?? null
    : null
  const reviewReleaseInvalid = releaseRequested !== undefined && requestedRelease === null
  const selectedReviewReleaseId = releaseRequested !== undefined
    ? requestedRelease?.id ?? null
    : (releaseOverview.releases.find(isReviewableCandidateRelease)?.id ?? null)
  // The review surface only reads a validated candidate. An invalid or absent
  // candidate must return an empty queue, never silently turn into an
  // all-course review surface that includes published or legacy material.
  const reviewFilterReleaseId = selectedReviewReleaseId ?? '__unavailable_review_release__'
  const authoringRelease = releaseOverview.releases.find((release) => release.id !== releaseOverview.activeReleaseId
    && ['review', 'ready'].includes(release.status)) ?? null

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
          and (${reviewFilterReleaseId}::text is null or ci.content_release_id = ${reviewFilterReleaseId}::text)
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `
    : await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
          and (${reviewFilterReleaseId}::text is null or ci.content_release_id = ${reviewFilterReleaseId}::text)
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
          and (${reviewFilterReleaseId}::text is null or ci.content_release_id = ${reviewFilterReleaseId}::text)
        order by ci.created_at desc
        limit ${REVIEW_LIST_LIMIT}
      `
    : await sql`
        select ci.id, ci.kind, ci.stem, ci.options, ci.answer, ci.term, ci.clue, ci.retired_at, ci.retired_reason, ci.source_id
        from content_items ci
        join sources s on s.id = ci.source_id
        where ci.retired_at is null and ci.reviewed_at is not null
          and s.uploaded_by = ${instructor.id} and s.course_id = ${courseId}
          and (${reviewFilterReleaseId}::text is null or ci.content_release_id = ${reviewFilterReleaseId}::text)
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
      and (${reviewFilterReleaseId}::text is null or ci.content_release_id = ${reviewFilterReleaseId}::text)
  `

  const sectionSettings = await sql`
    select cr.section,
      coalesce(s.timer_arm, case when cr.section = 'Section B' then 'time-off' else 'time-tight' end) as timer_arm,
      count(*)::int as student_count,
      count(cr.claimed_by)::int as claimed_count
    from course_roster cr
    left join course_section_settings s on s.course_id = cr.course_id and s.section = cr.section
    where cr.course_id = ${courseId} and cr.section is not null and btrim(cr.section) <> ''
    group by cr.section, s.timer_arm
    order by cr.section
  `

  const sectionsList: SectionTimerInfo[] = sectionSettings.length > 0
    ? sectionSettings.map((r) => ({
        section: String(r.section),
        timerArm: (r.timer_arm === 'time-off' ? 'time-off' : 'time-tight') as 'time-tight' | 'time-off',
        studentCount: Number(r.student_count),
        claimedCount: Number(r.claimed_count),
      }))
    : [
        { section: 'Section A', timerArm: 'time-tight', studentCount: 0, claimedCount: 0 },
        { section: 'Section B', timerArm: 'time-off', studentCount: 0, claimedCount: 0 },
      ]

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
          {/* Candidate authoring requires an explicit release id. This link uses
              the newest authorable candidate; legacy courses retain the old view. */}
          <Link
            href={authoringRelease
              ? `/instructor/courses/${course.id}/connections?release=${encodeURIComponent(authoringRelease.id)}`
              : `/instructor/courses/${course.id}/connections`}
            className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-800/50"
          >
            <Layers className="w-4 h-4 text-emerald-400" />
            Connections
          </Link>
          <Link
            href={`/instructor/courses/${course.id}/performance`}
            className="flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-semibold text-slate-200 transition-colors hover:bg-slate-800/50"
          >
            <BarChart3 className="w-4 h-4 text-emerald-400" />
            Student Performance
          </Link>
        </div>

        <div className="mb-8">
          <ReleaseManager
            courseId={courseId}
            sources={releaseOverview.sources}
            releases={releaseOverview.releases}
            activeReleaseId={releaseOverview.activeReleaseId}
          />
        </div>

        <div className="mb-8">
          <SectionTimerControls courseId={courseId} sections={sectionsList} />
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
              
              <PdfUploader courseId={courseId} courseJoinCode={course.join_code} />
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

          </div>

          {/* Review Section (Right Col) */}
          <div className="lg:col-span-2">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Search className="w-5 h-5 text-emerald-400" />
                Review Generated Questions
              </h2>
            </div>

            {selectedReviewReleaseId && (
              <div className="mb-4 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-200">
                Reviewing release {selectedReviewReleaseId}. Its content remains hidden from students until publication.
              </div>
            )}

            {reviewReleaseInvalid && (
              <div className="mb-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
                That release is unavailable. Choose a candidate release from the content releases list.
              </div>
            )}

            {filterSource && (
              <div className="flex items-center justify-between gap-4 mb-4 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-4 py-3 text-sm">
                <span className="text-emerald-300">
                  Showing questions from <span className="font-semibold">{filterSource.title}</span> only.
                </span>
                <Link
                  href={`/instructor/courses/${courseId}${selectedReviewReleaseId ? `?release=${encodeURIComponent(selectedReviewReleaseId)}` : ''}`}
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

            {selectedReviewReleaseId ? (
              <ReviewQueue
                items={items}
                approvedItems={approvedItems}
                courseId={courseId}
                releaseId={selectedReviewReleaseId}
                emptyTitle="No content from this release is ready for review yet."
                emptyHint="Generation may still be running, or this release has no reviewable content."
              />
            ) : (
              <GlassPanel className="p-12 text-center">
                <p className="mb-2 text-slate-400">Choose a candidate release to review generated content.</p>
                <p className="text-sm text-slate-500">Published and legacy releases are retained for serving and research history, and cannot be changed here.</p>
              </GlassPanel>
            )}
          </div>
          
        </div>
      </div>
    </main>
  )
}
