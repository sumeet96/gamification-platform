'use client'

import { useState } from 'react'
import ReviewItem from './review-item'
import { submitReviews, unapproveItems } from './actions'
import GlassPanel from '@/components/GlassPanel'
import { CheckCircle2, Loader2, XCircle, CheckSquare, Undo2 } from 'lucide-react'
import { REJECTION_REASONS, REJECTION_REASON_LABELS, DEFAULT_REJECTION_REASON, type RejectionReason } from '@/lib/instructor/rejection-reason'

export default function ReviewQueue({
  items,
  approvedItems,
  courseId,
  releaseId,
  emptyTitle,
  emptyHint,
}: {
  items: any[]
  // Task 2: the approved view (reviewed_at is not null, retired_at is null),
  // scoped identically to `items` in page.tsx. Shown as a second top-level
  // tab on this same queue rather than a separate route, so the instructor
  // never navigates away from their review work to see what they already
  // approved.
  approvedItems: any[]
  courseId: number
  releaseId: string
  // Candidate-release views need accurate empty copy while generation or
  // validation is still running; the historic all-course queue keeps its
  // upload-oriented guidance.
  emptyTitle?: string
  emptyHint?: string
}) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isSubmitting, setIsSubmitting] = useState(false)

  // Reason recorded on content_items.retired_reason for whatever gets
  // rejected by handleRejectRemaining -- see submitReviews (actions.ts) for
  // why this is validated server-side against the same allowlist rather than
  // trusted as-is.
  const [rejectReason, setRejectReason] = useState<RejectionReason>(DEFAULT_REJECTION_REASON)

  // Pending vs. approved. Kept separate from the mcq/term_definition
  // `activeTab` below -- one picks the item SET, the other filters within it.
  const [view, setView] = useState<'pending' | 'approved'>('pending')
  const items_for_view = view === 'pending' ? items : approvedItems

  // `items` (from the server) is keyed by each row's id at the time this page
  // was rendered. A ReviewItem's edit can retire-and-replace that row, which
  // mints a new id -- `liveIds` maps the ORIGINAL id (the stable React key,
  // used as the map's key here too) to the CURRENT live id, so selection,
  // approve, and reject all act on the row that is actually still servable,
  // even before the next revalidated fetch replaces `items` itself. Editing
  // is disabled in the approved view (hideEdit below), so approvedItems never
  // triggers this, but the map is shared across both views without conflict --
  // pending and approved ids never collide.
  const [liveIds, setLiveIds] = useState<Record<string, string>>({})
  const getLiveId = (originalId: string) => liveIds[originalId] ?? originalId

  const handleIdChange = (originalId: string, newId: string) => {
    const oldLiveId = getLiveId(originalId)
    if (oldLiveId === newId) return
    setLiveIds(prev => ({ ...prev, [originalId]: newId }))
    setSelectedIds(prev => {
      if (!prev.has(oldLiveId)) return prev
      const next = new Set(prev)
      next.delete(oldLiveId)
      next.add(newId)
      return next
    })
  }

  const handleToggle = (id: string) => {
    setSelectedIds(prev => {
      const newSet = new Set(prev)
      if (newSet.has(id)) {
        newSet.delete(id)
      } else {
        newSet.add(id)
      }
      return newSet
    })
  }

  const [activeTab, setActiveTab] = useState<'mcq' | 'term_definition'>('mcq')

  const filteredItems = items_for_view.filter(item => item.kind === activeTab)
  const totalCount = filteredItems.length

  // Only count selected items that are in the current view+tab -- keyed by
  // the LIVE id, not the original prop id, so a selection survives an in-tab
  // edit.
  const filteredLiveIds = new Set(filteredItems.map(item => getLiveId(item.id)))
  const currentTabSelectedIds = new Set(
    Array.from(selectedIds).filter(id => filteredLiveIds.has(id))
  )
  const selectedCount = currentTabSelectedIds.size
  const remainingCount = totalCount - selectedCount

  const handleSelectAll = () => {
    if (selectedCount === totalCount) {
      // Deselect all in current tab
      setSelectedIds(prev => {
        const next = new Set(prev)
        filteredItems.forEach(item => next.delete(getLiveId(item.id)))
        return next
      })
    } else {
      // Select all in current tab
      setSelectedIds(prev => {
        const next = new Set(prev)
        filteredItems.forEach(item => next.add(getLiveId(item.id)))
        return next
      })
    }
  }

  const handleApproveSelected = async () => {
    if (currentTabSelectedIds.size === 0) return

    setIsSubmitting(true)
    const result = await submitReviews(Array.from(currentTabSelectedIds), [], courseId, releaseId)
    setIsSubmitting(false)

    if (!result.success) {
      alert('Failed to submit approvals')
    } else {
      setSelectedIds(prev => {
        const next = new Set(prev)
        currentTabSelectedIds.forEach(id => next.delete(id))
        return next
      })
    }
  }

  const handleRejectRemaining = async () => {
    // Everything currently on screen (in this tab) that is NOT selected,
    // resolved to each item's live id.
    const unselectedIds = filteredItems
      .filter(item => !currentTabSelectedIds.has(getLiveId(item.id)))
      .map(item => getLiveId(item.id))

    if (unselectedIds.length === 0) return

    setIsSubmitting(true)
    const result = await submitReviews([], unselectedIds, courseId, releaseId, rejectReason)
    setIsSubmitting(false)

    if (!result.success) {
      alert('Failed to submit rejections')
    }
  }

  // Approved view's only bulk action: send selected items back to the
  // pending queue. No "remaining" complement here (unlike reject, which acts
  // on what's NOT selected) -- an approved item's default state is already
  // "approved", so this only ever acts on what the instructor explicitly
  // picked.
  const handleSendBackSelected = async () => {
    if (currentTabSelectedIds.size === 0) return

    setIsSubmitting(true)
    const result = await unapproveItems(Array.from(currentTabSelectedIds), courseId, releaseId)
    setIsSubmitting(false)

    if (!result.success) {
      alert('Failed to send items back to pending')
    } else {
      setSelectedIds(prev => {
        const next = new Set(prev)
        currentTabSelectedIds.forEach(id => next.delete(id))
        return next
      })
    }
  }

  if (items.length === 0 && approvedItems.length === 0) {
    return (
      <GlassPanel className="p-12 text-center">
        <p className="text-slate-400 mb-2">{emptyTitle ?? 'No pending questions to review.'}</p>
        <p className="text-sm text-slate-500">{emptyHint ?? 'Upload some course materials to generate more!'}</p>
      </GlassPanel>
    )
  }

  const mcqCount = items_for_view.filter(i => i.kind === 'mcq').length
  const termCount = items_for_view.filter(i => i.kind === 'term_definition').length

  return (
    <div>
      {/* Pending / Approved segmented control */}
      <div className="flex gap-2 mb-4">
        <button
          onClick={() => setView('pending')}
          disabled={isSubmitting}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${view === 'pending' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'text-slate-400 border-slate-800 hover:text-slate-200'} ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          Pending ({items.length})
        </button>
        <button
          onClick={() => setView('approved')}
          disabled={isSubmitting}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors border ${view === 'approved' ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'text-slate-400 border-slate-800 hover:text-slate-200'} ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          Approved ({approvedItems.length})
        </button>
      </div>

      {/* Tabs */}
      <div className="flex gap-2 mb-4 border-b border-slate-800 pb-2">
        <button
          onClick={() => setActiveTab('mcq')}
          disabled={isSubmitting}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${activeTab === 'mcq' ? 'bg-emerald-500/20 text-emerald-400' : 'text-slate-400 hover:text-slate-200'} ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          Multiple Choice ({mcqCount})
        </button>
        <button
          onClick={() => setActiveTab('term_definition')}
          disabled={isSubmitting}
          className={`px-4 py-2 rounded-lg text-sm font-semibold transition-colors ${activeTab === 'term_definition' ? 'bg-emerald-500/20 text-emerald-400' : 'text-slate-400 hover:text-slate-200'} ${isSubmitting ? 'opacity-50 cursor-not-allowed' : ''}`}
        >
          Terms & Definitions ({termCount})
        </button>
      </div>

      {filteredItems.length === 0 ? (
        <GlassPanel className="p-8 text-center bg-slate-900/30">
          <p className="text-slate-400">
            {view === 'pending' ? 'All caught up in this tab!' : 'No approved questions in this tab yet.'}
          </p>
        </GlassPanel>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-4 mb-4 bg-slate-900/50 p-4 rounded-xl border border-slate-800">
        <div className="flex items-center gap-4">
          <button
            onClick={handleSelectAll}
            className="flex items-center gap-2 text-sm text-slate-400 hover:text-white transition-colors"
          >
            <CheckSquare className="w-4 h-4" />
            {selectedCount === totalCount ? 'Deselect All' : 'Select All'}
          </button>
          <div className="h-4 w-px bg-slate-700"></div>
          <div className="text-sm text-slate-400">
            Selected <span className="text-white font-bold">{selectedCount}</span> of <span className="text-white font-bold">{totalCount}</span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {view === 'pending' ? (
            <>
              <button
                onClick={handleApproveSelected}
                disabled={isSubmitting || selectedCount === 0}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors
                  ${isSubmitting || selectedCount === 0
                    ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500 shadow-lg shadow-emerald-900/20'
                  }
                `}
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Approve Selected
              </button>

              <select
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value as RejectionReason)}
                disabled={isSubmitting}
                className="bg-slate-900 text-slate-300 text-sm border border-slate-700 rounded-lg px-2 py-2 disabled:opacity-50 disabled:cursor-not-allowed"
                title="Reason recorded for rejected items"
              >
                {REJECTION_REASONS.map((r) => (
                  <option key={r} value={r}>{REJECTION_REASON_LABELS[r]}</option>
                ))}
              </select>

              <button
                onClick={handleRejectRemaining}
                disabled={isSubmitting || remainingCount === 0}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors border
                  ${isSubmitting || remainingCount === 0
                    ? 'bg-transparent text-slate-600 border-slate-800 cursor-not-allowed'
                    : 'bg-red-500/10 hover:bg-red-500/20 text-red-400 border-red-500/20'
                  }
                `}
              >
                {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                Reject Remaining ({remainingCount})
              </button>
            </>
          ) : (
            <button
              onClick={handleSendBackSelected}
              disabled={isSubmitting || selectedCount === 0}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg font-semibold transition-colors border
                ${isSubmitting || selectedCount === 0
                  ? 'bg-slate-800 text-slate-500 cursor-not-allowed border-slate-700'
                  : 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border-amber-500/20'
                }
              `}
            >
              {isSubmitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Undo2 className="w-4 h-4" />}
              Send Back to Pending ({selectedCount})
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4">
        {filteredItems.map((item) => {
          const liveId = getLiveId(item.id)
          return (
            <ReviewItem
              key={item.id}
              item={item}
              isSelected={selectedIds.has(liveId)}
              onToggle={() => handleToggle(liveId)}
              disabled={isSubmitting}
              courseId={courseId}
              releaseId={releaseId}
              onIdChange={(newId) => handleIdChange(item.id, newId)}
              hideEdit={view === 'approved'}
            />
          )
        })}
      </div>
      </>
      )}
    </div>
  )
}
