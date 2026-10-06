'use client'

import { CheckCircle2, Loader2, Play, Send, Upload } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMemo, useState, useTransition } from 'react'
import { publishSelectedRelease, startSelectedRelease } from './release-actions'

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

function formatCreatedAt(iso: string | null) {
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
 * Instructor-only selected-source release workflow. It displays immutable
 * server summaries and forwards source ids to server actions; it never decides
 * a deck belongs to the course or that a candidate may be published.
 */
export default function ReleaseManager({ courseId, sources, releases, activeReleaseId }: Props) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [notice, setNotice] = useState<string | null>(null)
  const [isStarting, startTransition] = useTransition()
  const [isPublishing, publishTransition] = useTransition()
  const sourceNames = useMemo(() => new Map(sources.map((source) => [source.id, source.title])), [sources])
  const canStart = selectedIds.size >= 2 && !isStarting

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

      {releases.length > 0 && (
        <div className="space-y-3" aria-label="Content release status">
          {releases.map((release) => {
            const isActive = release.id === activeReleaseId
            const canAuthorConnections = !isActive && ['review', 'ready'].includes(release.status)
            const selectedTitles = release.selectedSourceIds.map((id) => sourceNames.get(id) ?? 'Archived deck')
            return (
              <article key={release.id} className={`rounded-xl border p-4 ${isActive ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-700/70 bg-slate-900/55'}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-bold text-white">{isActive ? 'Active release' : 'Candidate release'}</h3>
                    <p className="mt-1 text-xs text-slate-500">Created {formatCreatedAt(release.createdAt)} · <span className={statusTone(release.status)}>{release.status}</span></p>
                  </div>
                  {isActive && <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-300"><CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Serving students</span>}
                </div>

                <p className="mt-3 text-sm text-slate-300">Sources: {selectedTitles.join(', ') || 'No source manifest recorded'}</p>

                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {release.yieldByGame.map((game) => (
                    <div key={game.game} className="rounded-lg bg-slate-950/40 px-3 py-2 text-sm">
                      <div className="flex justify-between gap-3 text-slate-200"><span>{game.game}</span><span className={game.status === 'ready' ? 'text-emerald-300' : 'text-amber-200'}>{game.status === 'ready' ? 'Ready' : 'Blocked'}</span></div>
                      <p className="mt-0.5 text-xs text-slate-500">{game.generated} generated · {game.reviewed} reviewed</p>
                    </div>
                  ))}
                </div>

                <p className="mt-3 text-sm text-slate-400">{release.reviewSummary}</p>
                {!isActive && (
                  <p className="mt-2 text-xs text-slate-500">
                    {release.canPublish
                      ? 'This candidate can publish with its ready games. Blocked games will be unavailable to students in this release.'
                      : 'Publication needs at least one ready timer-sensitive game (Quiz, Match, Choose the Right Word, or Crossword).'}
                  </p>
                )}
                {!isActive && (
                  <div className="mt-4 flex flex-wrap items-center gap-3">
                    {['review', 'ready'].includes(release.status) && (
                      <Link href={`/instructor/courses/${courseId}?release=${encodeURIComponent(release.id)}`}
                        className="text-sm font-bold text-emerald-300 hover:text-emerald-200 hover:underline">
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
                    <button
                      type="button"
                      onClick={() => publishRelease(release.id)}
                      disabled={!release.canPublish || isPublishing}
                      className="flex items-center gap-2 rounded-lg border border-emerald-500/60 px-3 py-2 text-sm font-bold text-emerald-200 transition-colors hover:bg-emerald-500/10 disabled:cursor-not-allowed disabled:border-slate-700 disabled:text-slate-500"
                    >
                      {isPublishing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
                      Publish as active release
                    </button>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
