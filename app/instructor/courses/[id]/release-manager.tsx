'use client'

import {
  Archive,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Play,
  RotateCcw,
  Send,
  Upload,
} from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import {
  publishSelectedRelease,
  reactivateSelectedRelease,
  setReleaseArchivedAction,
  startSelectedRelease,
} from './release-actions'

export type LibrarySource = {
  id: string
  title: string
  status: string
  createdAt: string | null
  itemCount: number
  approvedItemCount: number
}

export type GameYield = {
  game: string
  generated: number
  reviewed: number
  status: 'ready' | 'blocked'
  playable: boolean
}

export type ReleaseSummary = {
  id: string
  status: string
  createdAt: string | null
  publishedAt?: string | null
  archivedAt?: string | null
  isArchived?: boolean
  canReactivate?: boolean
  canArchive?: boolean
  hasPendingGeneration?: boolean
  selectedSourceIds: string[]
  yieldByGame: GameYield[]
  reviewSummary: string
  playableGames: string[]
  canPublish: boolean
}

type Props = {
  courseId: number
  sources: LibrarySource[]
  releases: ReleaseSummary[]
  activeReleaseId: string | null
}

function formatCreatedAt(iso: string | null | undefined) {
  if (!iso) return 'Unknown upload date'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return 'Unknown upload date'
  return date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

function statusTone(status: string) {
  if (status === 'active' || status === 'published' || status === 'ready') return 'text-emerald-300'
  if (status === 'failed' || status === 'blocked') return 'text-red-300'
  return 'text-amber-200'
}

/**
 * Instructor-only selected-source release workflow.
 * Partitions visible releases into the working list and a collapsed archive.
 * Archiving only changes visibility; release content and history stay retained.
 */
export default function ReleaseManager({ courseId, sources, releases, activeReleaseId }: Props) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [notice, setNotice] = useState<string | null>(null)
  const [showArchivedBucket, setShowArchivedBucket] = useState(false)
  const [isStarting, startTransition] = useTransition()
  const [isPublishing, publishTransition] = useTransition()
  const [isActing, actionTransition] = useTransition()

  const sourceNames = useMemo(() => new Map(sources.map((source) => [source.id, source.title])), [sources])
  const canStart = selectedIds.size >= 2 && !isStarting

  const activeReleases = useMemo(() => releases.filter((r) => !r.isArchived), [releases])
  const archivedReleases = useMemo(() => releases.filter((r) => r.isArchived), [releases])

  function toggleSource(sourceId: string) {
    setSelectedIds((current) => {
      const next = new Set(current)
      if (next.has(sourceId)) next.delete(sourceId)
      else next.add(sourceId)
      return next
    })
  }

  function startRelease() {
    if (!canStart) return
    setNotice(null)
    startTransition(async () => {
      const result = await startSelectedRelease(courseId, [...selectedIds])
      if (result.success) {
        setSelectedIds(new Set())
        setNotice('A candidate release is being generated from the selected decks.')
        router.refresh()
      } else {
        setNotice(result.error)
      }
    })
  }

  function publishRelease(releaseId: string) {
    setNotice(null)
    publishTransition(async () => {
      const result = await publishSelectedRelease(courseId, releaseId)
      setNotice(result.success ? 'The selected content release is now active.' : result.error)
      if (result.success) router.refresh()
    })
  }

  function reactivateRelease(releaseId: string) {
    setNotice(null)
    actionTransition(async () => {
      const result = await reactivateSelectedRelease(courseId, releaseId)
      setNotice(result.success ? 'Release reactivated! It is now serving students.' : result.error)
      if (result.success) router.refresh()
    })
  }

  function setReleaseArchived(releaseId: string, archived: boolean) {
    setNotice(null)
    actionTransition(async () => {
      const result = await setReleaseArchivedAction(courseId, releaseId, archived)
      setNotice(
        result.success
          ? archived
            ? 'Release archived. Its content and history are retained.'
            : 'Release restored to the main list.'
          : result.error,
      )
      if (result.success) router.refresh()
    })
  }

  return (
    <section aria-labelledby="content-releases-heading" className="space-y-4">
      <div>
        <h2 id="content-releases-heading" className="flex items-center gap-2 text-xl font-bold text-white">
          <Upload className="h-5 w-5 text-emerald-400" aria-hidden="true" />
          Content releases
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          Select existing PDF decks to create a replacement candidate. Students continue using the active release until publication.
        </p>
      </div>

      {notice && (
        <p role="status" className="rounded-lg border border-slate-700 bg-slate-900/60 px-3 py-2 text-sm text-slate-300">
          {notice}
        </p>
      )}

      {/* Deck Library */}
      <div className="rounded-xl border border-slate-700/70 bg-slate-900/55 p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h3 className="font-bold text-white">Deck library</h3>
          <span className="text-xs font-semibold text-slate-400">{selectedIds.size} selected</span>
        </div>

        {sources.length === 0 ? (
          <p className="text-sm text-slate-400">Upload PDF decks before creating a content release.</p>
        ) : (
          <fieldset>
            <legend className="sr-only">Select source decks for a new content release</legend>
            <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
              {sources.map((source) => {
                const checked = selectedIds.has(source.id)
                return (
                  <label
                    key={source.id}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors ${
                      checked ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-slate-800 bg-slate-950/30 hover:border-slate-700'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSource(source.id)}
                      disabled={isStarting}
                      className="mt-1 h-4 w-4 accent-emerald-500"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-slate-200">{source.title}</span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        Uploaded {formatCreatedAt(source.createdAt)} · {source.approvedItemCount}/{source.itemCount} items reviewed · {source.status}
                      </span>
                    </span>
                  </label>
                )
              })}
            </div>
          </fieldset>
        )}

        <button
          type="button"
          onClick={startRelease}
          disabled={!canStart}
          className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
        >
          {isStarting ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
          Start replacement release
        </button>
        <p className="mt-2 text-xs text-slate-500">
          Select at least two decks. The server verifies the manifest and applies the final Crossword source cap after clue loss.
        </p>
      </div>

      {/* Main Active & In-Progress Releases List */}
      {activeReleases.length > 0 && (
        <div className="space-y-3" aria-label="Active and pending content releases">
          {activeReleases.map((release) => {
            const isActive = release.id === activeReleaseId
            const canAuthorConnections = !isActive && ['review', 'ready'].includes(release.status)
            const selectedTitles = release.selectedSourceIds.map((id) => sourceNames.get(id) ?? 'Archived deck')

            return (
              <article
                key={release.id}
                className={`rounded-xl border p-4 transition-colors ${
                  isActive ? 'border-emerald-500/50 bg-emerald-500/5 shadow-sm' : 'border-slate-700/70 bg-slate-900/55'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-white">
                      {isActive ? 'Active release' : release.status === 'retired' ? 'Retired release' : 'Candidate release'}
                    </h3>
                    <p className="mt-1 text-xs text-slate-500">
                      Created {formatCreatedAt(release.createdAt)} · <span className={statusTone(release.status)}>{release.status}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {isActive && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-bold text-emerald-300">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Serving students
                      </span>
                    )}
                    {!isActive && release.canArchive && (
                      <button
                        type="button"
                        onClick={() => setReleaseArchived(release.id, true)}
                        disabled={isActing}
                        title="Remove this release from the main list. You can restore it later."
                        className="flex items-center gap-1 rounded-lg border border-slate-700/80 px-2.5 py-1 text-xs text-slate-400 transition-colors hover:border-slate-500 hover:bg-slate-800 hover:text-slate-200 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                        Archive
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-3 text-sm text-slate-300">Sources: {selectedTitles.join(', ') || 'No source manifest recorded'}</p>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {release.yieldByGame.map((game) => (
                    <div key={game.game} className="rounded-lg bg-slate-950/40 px-3 py-2 text-sm">
                      <div className="flex justify-between gap-3 text-slate-200">
                        <span>{game.game}</span>
                        <span className={game.status === 'ready' ? 'text-emerald-300' : 'text-amber-200'}>
                          {game.status === 'ready' ? 'Ready' : 'Blocked'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">{game.generated} generated · {game.reviewed} reviewed</p>
                    </div>
                  ))}
                </div>

                <p className="mt-3 text-sm text-slate-400">{release.reviewSummary}</p>
                {release.hasPendingGeneration && (
                  <p className="mt-2 text-xs text-amber-200">
                    Generation is still in progress. This release will stay in the main list until that work finishes.
                  </p>
                )}

                {!isActive && (
                  <p className="mt-2 text-xs text-slate-500">
                    {release.canPublish
                      ? 'This candidate can publish with its ready games. Blocked games will be unavailable to students in this release.'
                      : release.canReactivate
                      ? 'This release was previously published and can be reactivated directly.'
                      : 'Publication needs at least one ready timer-sensitive game (Quiz, Match, Choose the Right Word, or Crossword).'}
                  </p>
                )}

                {!isActive && (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    {['review', 'ready'].includes(release.status) && (
                      <Link
                        href={`/instructor/courses/${courseId}?release=${encodeURIComponent(release.id)}`}
                        className="text-sm font-bold text-emerald-300 hover:text-emerald-200 hover:underline"
                      >
                        Review this release
                      </Link>
                    )}
                    {canAuthorConnections && (
                      <Link
                        href={`/instructor/courses/${courseId}/connections?release=${encodeURIComponent(release.id)}`}
                        className="text-sm font-bold text-sky-300 hover:text-sky-200 hover:underline"
                      >
                        Author Connections boards
                      </Link>
                    )}
                    {release.canPublish && (
                      <button
                        type="button"
                        onClick={() => publishRelease(release.id)}
                        disabled={isPublishing}
                        className="flex items-center gap-2 rounded-lg border border-emerald-500/60 px-3 py-2 text-sm font-bold text-emerald-200 transition-colors hover:bg-emerald-500/10 disabled:cursor-not-allowed disabled:border-slate-700 disabled:text-slate-500"
                      >
                        {isPublishing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                        Publish as active release
                      </button>
                    )}
                    {release.canReactivate && (
                      <button
                        type="button"
                        onClick={() => reactivateRelease(release.id)}
                        disabled={isActing}
                        className="flex items-center gap-2 rounded-lg bg-emerald-600/80 px-3 py-2 text-sm font-bold text-white transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isActing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" aria-hidden="true" />}
                        Reactivate this release
                      </button>
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}

      {/* Reversible archive, collapsed by default to keep the working list concise. */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/40">
        <button
          type="button"
          onClick={() => setShowArchivedBucket((prev) => !prev)}
          className="flex w-full items-center justify-between p-4 text-left transition-colors hover:bg-slate-900/40"
        >
          <div className="flex items-center gap-2.5">
            <Archive className="h-4 w-4 text-slate-400" aria-hidden="true" />
            <span className="text-sm font-bold text-slate-300">Archived releases</span>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-xs font-semibold text-slate-400">
              {archivedReleases.length}
            </span>
          </div>
          {showArchivedBucket ? (
            <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden="true" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400" aria-hidden="true" />
          )}
        </button>

        {showArchivedBucket && (
          <div className="border-t border-slate-800/80 p-4 space-y-3">
            <p className="text-xs text-slate-500">
              Archived releases are removed from the main list. Their content and history are retained, and you can restore them here.
            </p>
            {archivedReleases.length === 0 ? (
              <p className="text-xs text-slate-500">No archived releases.</p>
            ) : (
              archivedReleases.map((release) => {
                const selectedTitles = release.selectedSourceIds.map((id) => sourceNames.get(id) ?? 'Archived deck')
                return (
                  <article key={release.id} className="rounded-lg border border-slate-800 bg-slate-900/30 p-3.5">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="font-semibold text-slate-300 text-sm">{release.id}</h4>
                          <span className="text-xs text-slate-500">({release.status})</span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-500">
                          Created {formatCreatedAt(release.createdAt)}
                          {release.archivedAt && ` · Archived on ${formatCreatedAt(release.archivedAt)}`}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setReleaseArchived(release.id, false)}
                          disabled={isActing}
                          className="flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs font-semibold text-slate-300 transition-colors hover:border-slate-600 hover:text-white disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          Restore
                        </button>
                        {release.canReactivate && (
                          <button
                            type="button"
                            onClick={() => reactivateRelease(release.id)}
                            disabled={isActing}
                            className="flex items-center gap-1.5 rounded-md bg-emerald-600/80 px-2.5 py-1 text-xs font-semibold text-white transition-colors hover:bg-emerald-500 disabled:opacity-50"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                            Reactivate
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-slate-400">Sources: {selectedTitles.join(', ') || 'None recorded'}</p>
                  </article>
                )
              })
            )}
          </div>
        )}
      </div>
    </section>
  )
}
