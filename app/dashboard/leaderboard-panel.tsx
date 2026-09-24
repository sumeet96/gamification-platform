'use client'

import { Trophy } from 'lucide-react'
import { useEffect, useState } from 'react'
import { nextLeaderboardBoundary } from '@/lib/leaderboard/boundary'

type LeaderboardEntry = {
  rank: number
  firstName: string
  points: number
  isYou: boolean
}

type LeaderboardResponse =
  | {
      ok: true
      // This is deliberately a server-owned exposure gate. A missing, false,
      // or malformed value must keep the panel hidden.
      enabled: boolean
      snapshotId: string | null
      boundaryAt: string | null
      arm: 'time-tight' | 'time-off' | null
      entries: LeaderboardEntry[]
    }
  | { ok: false; error: string }

function formatBoundary(iso: string | null) {
  if (!iso) return null
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
    timeZoneName: 'short',
  })
}

/**
 * Student-facing projection of an immutable, server-scoped standings snapshot.
 *
 * It intentionally receives neither an arm nor a local "show leaderboard" flag:
 * the API resolves the active enrollment, time arm, course, approval state, and
 * positive-score/rank cutoff. Rendering is therefore never an exposure control.
 */
export default function LeaderboardPanel() {
  const [data, setData] = useState<Extract<LeaderboardResponse, { ok: true }> | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const response = await fetch('/api/leaderboard', {
          cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
        })
        if (!response.ok) return
        const result = (await response.json()) as LeaderboardResponse
        setData(result.ok && result.enabled ? result : null)
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return
        console.error('Unable to load leaderboard snapshot', error)
      }
    }
    function schedule() {
      const delay = Math.max(1000, nextLeaderboardBoundary(new Date()).getTime() - Date.now() + 1000)
      timer = setTimeout(() => { void refresh(); schedule() }, delay)
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    void refresh()
    schedule()
    document.addEventListener('visibilitychange', onVisible)
    return () => { controller.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [])

  // This runs after React has committed the approved snapshot to the screen.
  // The server rechecks identity, course, arm, approval and snapshot ownership
  // before recording the exposure, so this acknowledgement cannot manufacture
  // a standing or cross an arm boundary.
  useEffect(() => {
    if (!data?.snapshotId) return
    void fetch('/api/leaderboard', {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshotId: data.snapshotId }),
    }).catch((error: unknown) => {
      // Logging failure must not hide a standing that was already shown.
      // A later dashboard visit records another exposure to this snapshot.
      if (error instanceof Error && error.name === 'AbortError') return
      console.error('Unable to acknowledge leaderboard snapshot', error)
    })
  }, [data?.snapshotId])

  // The default is intentionally no UI. This includes students in a hidden
  // comparison arm, courses without approval, and transient route failures.
  if (!data) return null

  const boundary = formatBoundary(data.boundaryAt)

  return (
    <section aria-labelledby="leaderboard-heading" className="mb-10">
      <div className="mb-4 flex items-end justify-between gap-4">
        <div>
          <h2 id="leaderboard-heading" className="flex items-center gap-2 text-xl font-black text-white">
            <Trophy className="h-5 w-5 text-amber-300" aria-hidden="true" />
            Standings
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Your timer group&apos;s course points across released content.
          </p>
        </div>
        {boundary && <p className="shrink-0 text-right text-xs text-slate-500">Updated {boundary}</p>}
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-700/70 bg-slate-900/55">
        {data.entries.length === 0 ? (
          <p className="px-5 py-5 text-sm text-slate-400">Standings will appear once someone has earned points.</p>
        ) : (
          <ol className="divide-y divide-slate-800" aria-label="Course standings">
            {data.entries.map((entry, index) => (
              <li
                // First names are intentionally non-unique roster projections.
                // The server's stable sort makes this index stable per snapshot.
                key={`${entry.rank}-${entry.firstName}-${index}`}
                className={`flex items-center gap-4 px-5 py-3 ${entry.isYou ? 'bg-emerald-500/10' : ''}`}
              >
                <span className="w-6 text-center text-sm font-black tabular-nums text-slate-400">{entry.rank}</span>
                <span className={`min-w-0 flex-1 truncate font-semibold ${entry.isYou ? 'text-emerald-200' : 'text-slate-200'}`}>
                  {entry.firstName}{entry.isYou ? ' (you)' : ''}
                </span>
                <span className="font-black tabular-nums text-amber-200">{entry.points}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
