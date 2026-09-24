import { redirect } from 'next/navigation'
import { getSql } from '@/lib/db/client'
import { getCurrentInstructor } from '@/lib/auth/current-instructor'
import GlassPanel from '@/components/GlassPanel'
import { ChevronLeft, Layers } from 'lucide-react'
import Link from 'next/link'
import GroupPicker from './group-picker'
import { getInstructorAuthoringRelease } from '@/lib/content/releases'

export const dynamic = 'force-dynamic'

// Increment 7 of the "one upload, all six tiles" plan: lets an instructor turn Connections DRAFT
// groups (proposed automatically from content_items, increment 5) into a playable board. A draft is
// a connection_groups row with no connection_board_groups link -- see the `not exists` query below,
// which is the same one games-actions.ts's retireDraftGroup and formConnectionsBoard re-check
// server-side rather than trust from this render.
export default async function ConnectionsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ release?: string | string[] }>
}) {
  const instructor = await getCurrentInstructor()
  if (!instructor) redirect('/login')

  const sql = getSql()
  if (!sql) throw new Error('DB not configured')

  const { id } = await params
  const courseId = parseInt(id, 10)
  if (isNaN(courseId)) redirect('/instructor')

  // Ownership check first -- same pattern as page.tsx:44-48.
  const [course] = await sql`
    select id, name, join_code from courses
    where id = ${courseId} and instructor_id = ${instructor.id}
  `
  if (!course) redirect('/instructor')

  // A course becomes release-owned as soon as it has its first release row.
  // From then on a missing `?release=` must not resurrect historical
  // subject-scoped drafts beside a current candidate.
  const [anyRelease] = await sql`
    select id from content_releases where course_id = ${courseId} limit 1
  `

  // Legacy rows predate releases and retain the historical join-code subject.
  // It is never used once a release is requested: a sanitized subject is a
  // lossy value and cannot decide candidate membership.
  const subject = (course.join_code as string).replace(/[^a-zA-Z0-9_-]/g, '')
  const rawRelease = (await searchParams).release
  const requestedRelease = typeof rawRelease === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(rawRelease)
    ? rawRelease
    : null
  const releaseParamInvalid = rawRelease !== undefined && requestedRelease === null
  // The helper checks both ownership and that this is an authorable candidate
  // release. An active or retired release is never accepted as a candidate.
  const authoringReleaseId = requestedRelease
    ? await getInstructorAuthoringRelease(courseId, instructor.id, requestedRelease)
    : null
  const releaseUnavailable = requestedRelease !== null && authoringReleaseId === null
  const legacyCourse = rawRelease === undefined && !anyRelease
  const releaseSelectionRequired = rawRelease === undefined && Boolean(anyRelease)

  const draftGroupRows = authoringReleaseId
    ? await sql`
        select cg.id, cg.label, cg.created_at as "createdAt"
        from connection_groups cg
        where cg.content_release_id = ${authoringReleaseId}
          and cg.retired_at is null
          and not exists (select 1 from connection_board_groups bg where bg.group_id = cg.id)
        order by cg.created_at desc
      `
    : legacyCourse
      ? await sql`
          select cg.id, cg.label, cg.created_at as "createdAt"
          from connection_groups cg
          where cg.subject = ${subject}
            and cg.retired_at is null
            and not exists (select 1 from connection_board_groups bg where bg.group_id = cg.id)
          order by cg.created_at desc
        `
      : []

  const draftGroupIds = draftGroupRows.map((g) => g.id as string)

  // Members + provenance + approval state, for every draft group at once. Empty when there are no
  // drafts -- `= any([])` is legal but pointless, so this is skipped entirely in that case.
  const memberRows = draftGroupIds.length
    ? await sql`
        select gm.group_id as "groupId", gm.ordinal, ci.id as "contentItemId", ci.term,
          ci.reviewed_at as "reviewedAt", s.title as "sourceTitle"
        from connection_group_members gm
        join content_items ci on ci.id = gm.content_item_id
        join sources s on s.id = ci.source_id
        where gm.group_id = any(${draftGroupIds})
        order by gm.group_id, gm.ordinal
      `
    : []

  const membersByGroup = new Map<string, Array<{
    contentItemId: string
    term: string
    reviewedAt: string | null
    sourceTitle: string
  }>>()
  for (const m of memberRows) {
    const list = membersByGroup.get(m.groupId) ?? []
    list.push({
      contentItemId: m.contentItemId,
      term: m.term,
      reviewedAt: m.reviewedAt ? new Date(m.reviewedAt).toISOString() : null,
      sourceTitle: m.sourceTitle,
    })
    membersByGroup.set(m.groupId, list)
  }

  const draftGroups = draftGroupRows.map((g) => ({
    id: g.id as string,
    label: g.label as string,
    members: membersByGroup.get(g.id as string) ?? [],
  }))

  // Candidate terms for the member-swap dropdowns in the inline editor below (GroupPicker). This
  // deliberately mirrors scripts/propose-connections-groups.mjs:78-101's candidate query rather
  // than sharing a module with it -- see that script's header and DECISIONS.md "Connections groups
  // are proposed from content_items, not from the PDF" for why this course-scoped,
  // subject-fallback shape exists. The same query already lives a third time in
  // neon-functions/content-processor.ts:880-915 (the deployed compute function); unifying all
  // three would mean touching a deployed function, a bigger, riskier change than an inline editor
  // warrants.
  const candidateRows = authoringReleaseId
    ? await sql`
        select ci.id, ci.term, ci.reviewed_at as "reviewedAt"
        from content_items ci
        where ci.content_release_id = ${authoringReleaseId}
          and ci.kind = 'term_definition'
          and ci.retired_at is null
          and ci.term is not null and trim(ci.term) <> ''
          and ci.clue is not null and trim(ci.clue) <> ''
          and ci.recipe is distinct from 'connections-tile-v1'
        order by ci.term
      `
    : legacyCourse
      ? await sql`
          select ci.id, ci.term, ci.reviewed_at as "reviewedAt"
          from content_items ci
          join sources s on s.id = ci.source_id
          where ci.kind = 'term_definition'
            and ci.retired_at is null
            and ci.term is not null and trim(ci.term) <> ''
            and ci.clue is not null and trim(ci.clue) <> ''
            and ci.recipe is distinct from 'connections-tile-v1'
            and (s.course_id = ${courseId} or (s.course_id is null and ci.subject = ${subject}))
          order by ci.term
        `
      : []
  // A term that resolves to more than one live row is unusable as a swap-in member -- the same
  // ambiguity exclusion propose-connections-groups.mjs applies before ever offering a term as a
  // candidate.
  const termKeyCounts = new Map<string, number>()
  for (const r of candidateRows) {
    const key = (r.term as string).trim().toLowerCase()
    termKeyCounts.set(key, (termKeyCounts.get(key) ?? 0) + 1)
  }
  const candidates = candidateRows
    .filter((r) => termKeyCounts.get((r.term as string).trim().toLowerCase()) === 1)
    .map((r) => ({
      contentItemId: r.id as string,
      term: r.term as string,
      approved: r.reviewedAt !== null,
    }))

  // Existing live boards for this subject, so the instructor can see what already exists before
  // forming another one -- the plan's requirement, and the natural place to notice a duplicate.
  const boardRows = authoringReleaseId
    ? await sql`
        select cb.id, cb.created_at as "createdAt",
          array_agg(cg.label order by cbg.ordinal) as "groupLabels"
        from connection_boards cb
        join connection_board_groups cbg on cbg.board_id = cb.id
        join connection_groups cg on cg.id = cbg.group_id
        where cb.content_release_id = ${authoringReleaseId} and cb.retired_at is null
        group by cb.id, cb.created_at
        order by cb.created_at desc
      `
    : legacyCourse
      ? await sql`
          select cb.id, cb.created_at as "createdAt",
            array_agg(cg.label order by cbg.ordinal) as "groupLabels"
          from connection_boards cb
          join connection_board_groups cbg on cbg.board_id = cb.id
          join connection_groups cg on cg.id = cbg.group_id
          where cb.subject = ${subject} and cb.retired_at is null
          group by cb.id, cb.created_at
          order by cb.created_at desc
        `
      : []

  return (
    <main className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-8">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center gap-4 mb-8">
          <Link
            href={`/instructor/courses/${courseId}`}
            className="p-2 hover:bg-slate-800/50 rounded-lg transition-colors"
          >
            <ChevronLeft className="w-5 h-5 text-slate-400" />
          </Link>
          <div>
            <h1 className="text-3xl font-black text-white flex items-center gap-2">
              <Layers className="w-7 h-7 text-emerald-400" />
              Connections Boards
            </h1>
            <p className="text-slate-400 text-sm">{course.name}</p>
          </div>
        </div>

        {(releaseParamInvalid || releaseUnavailable || releaseSelectionRequired) && (
          <GlassPanel className="mb-8 p-6">
            <h2 className="text-lg font-bold text-white">{releaseSelectionRequired ? 'Choose a candidate release' : 'Release unavailable'}</h2>
            <p className="mt-2 text-sm text-slate-400">
              {releaseSelectionRequired
                ? 'Open a candidate release from the course page to author its Connections boards.'
                : 'This link does not point to a candidate release you can author. Return to the course page and open an available candidate release.'}
            </p>
          </GlassPanel>
        )}

        {/* Existing live boards, so the instructor sees what already exists before forming
            another one -- board-level approval gating (increment 8, not this pass) is what
            actually decides whether students can see it. */}
        {!releaseParamInvalid && !releaseUnavailable && !releaseSelectionRequired && <GlassPanel className="p-6 mb-8">
          <h2 className="text-lg font-bold text-white mb-4">Existing Boards ({boardRows.length})</h2>
          {boardRows.length === 0 ? (
            <p className="text-sm text-slate-500">No Connections boards exist for this course yet.</p>
          ) : (
            <ul className="space-y-2">
              {boardRows.map((b) => (
                <li key={b.id as string} className="text-sm text-slate-300 border-b border-slate-800/50 last:border-0 py-2">
                  <span className="font-mono text-xs text-slate-500 mr-2">{(b.id as string).slice(0, 12)}…</span>
                  {(b.groupLabels as string[]).join(' · ')}
                </li>
              ))}
            </ul>
          )}
        </GlassPanel>}

        {!releaseParamInvalid && !releaseUnavailable && !releaseSelectionRequired && <GlassPanel className="p-6">
          <h2 className="text-lg font-bold text-white mb-2">Draft Groups ({draftGroups.length})</h2>
          <p className="text-sm text-slate-400 mb-6">
            {authoringReleaseId
              ? 'Proposed automatically from this candidate release. Pick exactly 4 to form a new board.'
              : 'Proposed automatically from uploaded material. Pick exactly 4 to form a new board. Uploading a later session can produce groups spanning earlier sessions too, since drafts are proposed across the whole course, not just one upload.'}
          </p>
          {draftGroups.length === 0 ? (
            <p className="text-sm text-slate-500">No draft groups awaiting selection right now.</p>
          ) : (
            <GroupPicker courseId={courseId} releaseId={authoringReleaseId} groups={draftGroups} candidates={candidates} />
          )}
        </GlassPanel>}
      </div>
    </main>
  )
}
