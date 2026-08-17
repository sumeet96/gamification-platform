'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, XCircle, Loader2, Trash2, AlertTriangle } from 'lucide-react'
import { formConnectionsBoard, retireDraftGroup } from '../games-actions'

type Member = {
  contentItemId: string
  term: string
  reviewedAt: string | null
  sourceTitle: string
}
type DraftGroup = {
  id: string
  label: string
  members: Member[]
}

// Checkbox selection over Connections draft groups (increment 7). Submit is enabled only at
// exactly 4 selected -- formConnectionsBoard re-checks that server-side too, this is purely so the
// instructor isn't told "select exactly 4" only after clicking. Same client-island pattern as
// RebuildGamesButton: server actions already revalidatePath(), router.refresh() is what makes this
// render pick the revalidated data up.
export default function GroupPicker({ courseId, groups }: { courseId: number; groups: DraftGroup[] }) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [retiringId, setRetiringId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
    setError(null)
  }

  const selectedGroups = groups.filter((g) => selectedIds.has(g.id))

  // Client-side collision detection: drafts deliberately allow the SAME term to appear as a
  // candidate member of more than one proposed group (overlapping alternatives) -- that is
  // expected right up until two such groups are selected together, at which point the term would
  // occupy two tiles on one board. Caught here, before submit, rather than left to surface as a
  // formConnectionsBoard error after a round trip.
  const collisions = useMemo(() => {
    const owner = new Map<string, string>() // lower-trimmed term -> label that claimed it first
    const found: Array<{ term: string; labelA: string; labelB: string }> = []
    for (const g of selectedGroups) {
      for (const m of g.members) {
        const key = m.term.trim().toLowerCase()
        const priorLabel = owner.get(key)
        if (priorLabel && priorLabel !== g.label) {
          found.push({ term: m.term, labelA: priorLabel, labelB: g.label })
        } else if (!priorLabel) {
          owner.set(key, g.label)
        }
      }
    }
    return found
  }, [selectedIds, groups])

  const canSubmit = selectedIds.size === 4 && collisions.length === 0 && !isSubmitting

  const handleSubmit = async () => {
    if (!canSubmit) return
    setIsSubmitting(true)
    setError(null)
    try {
      const result = await formConnectionsBoard(courseId, Array.from(selectedIds))
      if (!result.success) {
        setError(result.error ?? 'Failed to form board')
      } else {
        setSelectedIds(new Set())
        router.refresh()
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleDismiss = async (groupId: string) => {
    setRetiringId(groupId)
    setError(null)
    try {
      const result = await retireDraftGroup(groupId, courseId)
      if (!result.success) {
        setError(result.error ?? 'Failed to dismiss group')
      } else {
        setSelectedIds((prev) => {
          if (!prev.has(groupId)) return prev
          const next = new Set(prev)
          next.delete(groupId)
          return next
        })
        router.refresh()
      }
    } finally {
      setRetiringId(null)
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-4 mb-4 bg-slate-900/50 p-4 rounded-xl border border-slate-800">
        <div className="text-sm text-slate-400">
          Selected <span className="text-white font-bold">{selectedIds.size}</span> of 4
        </div>
        <button
          onClick={handleSubmit}
          disabled={!canSubmit}
          className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors border
            ${canSubmit
              ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-lg shadow-emerald-900/20'
              : 'bg-slate-800 text-slate-500 cursor-not-allowed border-slate-700'
            }`}
        >
          {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
          Form Board
        </button>
      </div>

      {collisions.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-300 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
          <div className="space-y-1">
            {collisions.map((c, i) => (
              <div key={i}>
                &quot;{c.term}&quot; appears in both selected groups &quot;{c.labelA}&quot; and &quot;{c.labelB}&quot; --
                a tile may only belong to one group per board. Deselect one of them.
              </div>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {groups.map((g) => {
          const isSelected = selectedIds.has(g.id)
          return (
            <div
              key={g.id}
              className={`rounded-xl border p-4 transition-colors ${
                isSelected ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-800 bg-slate-900/30'
              }`}
            >
              <div className="flex items-start justify-between gap-2 mb-3">
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => toggle(g.id)}
                    disabled={isSubmitting}
                    className="mt-1 accent-emerald-500"
                  />
                  <span className="font-semibold text-white">{g.label}</span>
                </label>
                <button
                  onClick={() => handleDismiss(g.id)}
                  disabled={retiringId === g.id || isSubmitting}
                  title="Dismiss this draft"
                  className="p-1.5 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded transition-colors disabled:opacity-50 shrink-0"
                >
                  {retiringId === g.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                </button>
              </div>
              <ul className="space-y-1.5">
                {g.members.map((m) => (
                  <li key={m.contentItemId} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-slate-300 truncate">{m.term}</span>
                    <span className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-slate-500 truncate max-w-[10rem]">{m.sourceTitle}</span>
                      {m.reviewedAt ? (
                        <span className="flex items-center gap-1 text-xs text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" /> Approved
                        </span>
                      ) : (
                        <span className="flex items-center gap-1 text-xs text-amber-400">
                          <XCircle className="w-3 h-3" /> Unapproved
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </div>
  )
}
