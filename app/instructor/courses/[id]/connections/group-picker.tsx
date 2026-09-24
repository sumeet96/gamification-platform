'use client'

import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { CheckCircle2, XCircle, Loader2, Trash2, AlertTriangle, Pencil, Check, X } from 'lucide-react'
import { formConnectionsBoard, retireDraftGroup, editDraftGroup } from '../games-actions'

const inputClass = 'w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 outline-none transition-all'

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
type Candidate = {
  contentItemId: string
  term: string
  approved: boolean
}

// Checkbox selection over Connections draft groups (increment 7), now with an inline editor
// (increment: "Edit Connections draft groups") so an instructor can fix a repetitive proposal --
// relabel, swap a member -- instead of only select-or-dismiss. Submit is enabled only at exactly 4
// selected -- formConnectionsBoard re-checks that server-side too, this is purely so the
// instructor isn't told "select exactly 4" only after clicking. Same client-island pattern as
// RebuildGamesButton: server actions already revalidatePath(), router.refresh() is what makes this
// render pick the revalidated data up.
export default function GroupPicker({
  courseId,
  releaseId,
  groups,
  candidates,
}: {
  courseId: number
  // Null only for the pre-release legacy course view. Candidate authoring
  // receives the server-resolved release id from page.tsx.
  releaseId: string | null
  groups: DraftGroup[]
  candidates: Candidate[]
}) {
  const router = useRouter()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [retiringId, setRetiringId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Feedback for the merge case (editDraftGroup returns mergedInto instead of a new groupId) --
  // owned here, not inside the per-group editor, because the edited group's own row disappears
  // from `groups` on the next router.refresh() and would take a locally-held message with it.
  const [notice, setNotice] = useState<string | null>(null)
  const authorable = releaseId !== null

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

  const canSubmit = authorable && selectedIds.size === 4 && collisions.length === 0 && !isSubmitting

  const handleSubmit = async () => {
    if (!canSubmit || !releaseId) return
    setIsSubmitting(true)
    setError(null)
    try {
      const result = await formConnectionsBoard(courseId, releaseId, Array.from(selectedIds))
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
    if (!releaseId) return
    setRetiringId(groupId)
    setError(null)
    try {
      const result = await retireDraftGroup(groupId, courseId, releaseId)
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

  // Called by a GroupCard after a successful editDraftGroup. `oldId` is the id the card was
  // rendered under; `result.groupId`/`result.mergedInto` come straight back from the action.
  const handleGroupSaved = (oldId: string, result: { groupId?: string; mergedInto?: string }) => {
    const idChanged = result.mergedInto !== undefined || (result.groupId !== undefined && result.groupId !== oldId)
    // Draft churn: a member swap (or a merge) retires `oldId` and the list reorders under the
    // instructor. A stale checkbox selection for an id that no longer exists would otherwise still
    // count toward "selected 4 of 4" and get sent to formConnectionsBoard on the next click.
    if (idChanged) {
      setSelectedIds((prev) => {
        if (!prev.has(oldId)) return prev
        const next = new Set(prev)
        next.delete(oldId)
        return next
      })
    }
    setNotice(result.mergedInto ? 'That edit matched an existing group -- merged into it instead of creating a duplicate.' : null)
    router.refresh()
  }

  // Historical groups remain inspectable for a course that predates releases,
  // but cannot be mutated or combined into new boards. Candidate releases are
  // the sole authoring surface, so every new board has immutable provenance.
  if (!releaseId) {
    return (
      <div>
        <p className="mb-4 rounded-lg border border-slate-700 bg-slate-900/50 px-4 py-3 text-sm text-slate-400">
          These are historical draft groups. Create a selected-deck release to author new Connections boards.
        </p>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {groups.map((group) => (
            <div key={group.id} className="rounded-xl border border-slate-800 bg-slate-900/30 p-4">
              <h3 className="font-semibold text-white">{group.label}</h3>
              <ul className="mt-3 space-y-1.5">
                {group.members.map((member) => (
                  <li key={member.contentItemId} className="flex items-center justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-slate-300">{member.term}</span>
                    <span className="shrink-0 text-xs text-slate-500">{member.sourceTitle}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    )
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

      {notice && (
        <div className="mb-4 rounded-lg border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-sm text-sky-300">
          {notice}
        </div>
      )}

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
        {groups.map((g) => (
          <GroupCard
            key={g.id}
            courseId={courseId}
            releaseId={releaseId}
            group={g}
            candidates={candidates}
            isSelected={selectedIds.has(g.id)}
            onToggle={() => toggle(g.id)}
            onDismiss={() => handleDismiss(g.id)}
            isDismissing={retiringId === g.id}
            disabled={isSubmitting}
            onSaved={(result) => handleGroupSaved(g.id, result)}
          />
        ))}
      </div>
    </div>
  )
}

// One draft group's card: checkbox + label + member list, plus an inline editor (pencil toggle,
// label input, 4 member <select>s, Save/Cancel) -- same shape as review-item.tsx's editor for
// generated questions (pencil toggle, per-field draft state, save() calling a server action and
// swapping the rendered content on success).
function GroupCard({
  courseId,
  releaseId,
  group,
  candidates,
  isSelected,
  onToggle,
  onDismiss,
  isDismissing,
  disabled,
  onSaved,
}: {
  courseId: number
  releaseId: string
  group: DraftGroup
  candidates: Candidate[]
  isSelected: boolean
  onToggle: () => void
  onDismiss: () => void
  isDismissing: boolean
  disabled: boolean
  onSaved: (result: { groupId?: string; mergedInto?: string }) => void
}) {
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draftLabel, setDraftLabel] = useState(group.label)
  const [draftMemberIds, setDraftMemberIds] = useState<string[]>(group.members.map((m) => m.contentItemId))

  const startEdit = () => {
    setDraftLabel(group.label)
    setDraftMemberIds(group.members.map((m) => m.contentItemId))
    setError(null)
    setIsEditing(true)
  }

  const cancelEdit = () => {
    setError(null)
    setIsEditing(false)
  }

  // The 4 dropdowns must always be able to render the group's CURRENT members even if the page's
  // candidate query has since excluded one (e.g. a term that became ambiguous, or was approved
  // under a different id, after this draft was proposed) -- falling back to the group's own
  // members keeps a select from showing a blank/mismatched value for its own current selection.
  const options = useMemo(() => {
    const byId = new Map(candidates.map((c) => [c.contentItemId, c]))
    for (const m of group.members) {
      if (!byId.has(m.contentItemId)) {
        byId.set(m.contentItemId, { contentItemId: m.contentItemId, term: m.term, approved: m.reviewedAt !== null })
      }
    }
    return [...byId.values()].sort((a, b) => a.term.localeCompare(b.term))
  }, [candidates, group.members])

  const save = async () => {
    setIsSaving(true)
    setError(null)
    try {
      const label = draftLabel.trim()
      const result = await editDraftGroup(courseId, releaseId, group.id, { label, memberIds: draftMemberIds })
      if (!result.success) {
        setError(result.error ?? 'Failed to save')
        return
      }
      setIsEditing(false)
      onSaved(result)
    } catch {
      // editDraftGroup is a server action -- a rejected promise lands here, not in an
      // `if (!result.success)` branch. Without this catch, isSaving spins forever.
      setError('Failed to save. Please try again.')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div
      className={`rounded-xl border p-4 transition-colors ${
        isSelected ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-800 bg-slate-900/30'
      }`}
    >
      <div className="flex items-start justify-between gap-2 mb-3">
        {isEditing ? (
          <input
            value={draftLabel}
            onChange={(e) => setDraftLabel(e.target.value)}
            className={inputClass}
            placeholder="Group label"
          />
        ) : (
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isSelected}
              onChange={onToggle}
              disabled={disabled}
              className="mt-1 accent-emerald-500"
            />
            <span className="font-semibold text-white">{group.label}</span>
          </label>
        )}
        <div className="flex items-center gap-1 shrink-0">
          {!isEditing && (
            <button
              type="button"
              onClick={startEdit}
              disabled={disabled || isDismissing}
              title="Edit this draft"
              className="p-1.5 hover:bg-slate-700/50 text-slate-500 hover:text-emerald-400 rounded transition-colors disabled:opacity-50"
            >
              <Pencil className="w-4 h-4" />
            </button>
          )}
          {!isEditing && (
            <button
              onClick={onDismiss}
              disabled={isDismissing || disabled}
              title="Dismiss this draft"
              className="p-1.5 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded transition-colors disabled:opacity-50"
            >
              {isDismissing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-3 p-2 bg-red-500/10 border border-red-500/40 rounded-lg text-xs text-red-300">
          {error}
        </div>
      )}

      {isEditing ? (
        <div className="space-y-3">
          <div className="space-y-2">
            {[0, 1, 2, 3].map((slot) => (
              <select
                key={slot}
                value={draftMemberIds[slot] ?? ''}
                onChange={(e) => {
                  const next = [...draftMemberIds]
                  next[slot] = e.target.value
                  setDraftMemberIds(next)
                }}
                className={inputClass}
              >
                {options.map((o) => (
                  <option key={o.contentItemId} value={o.contentItemId}>
                    {o.term}{o.approved ? '' : ' (unapproved)'}
                  </option>
                ))}
              </select>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={save}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Save
            </button>
            <button
              type="button"
              onClick={cancelEdit}
              disabled={isSaving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-400 hover:text-white border border-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <X className="w-3.5 h-3.5" />
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <ul className="space-y-1.5">
          {group.members.map((m) => (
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
      )}
    </div>
  )
}
