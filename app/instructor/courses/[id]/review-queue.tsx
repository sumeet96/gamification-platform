'use client'

import { useState } from 'react'
import ReviewItem from './review-item'
import { submitReviews } from './actions'
import GlassPanel from '@/components/GlassPanel'
import { CheckCircle2, Loader2, XCircle, CheckSquare } from 'lucide-react'

export default function ReviewQueue({ items, courseId }: { items: any[], courseId: number }) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isSubmitting, setIsSubmitting] = useState(false)

  // `items` (from the server) is keyed by each row's id at the time this page
  // was rendered. A ReviewItem's edit can retire-and-replace that row, which
  // mints a new id -- `liveIds` maps the ORIGINAL id (the stable React key,
  // used as the map's key here too) to the CURRENT live id, so selection,
  // approve, and reject all act on the row that is actually still servable,
  // even before the next revalidated fetch replaces `items` itself.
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

  const filteredItems = items.filter(item => item.kind === activeTab)
  const totalCount = filteredItems.length

  // Only count selected items that are in the current tab -- keyed by the
  // LIVE id, not the original prop id, so a selection survives an in-tab edit.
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
    const result = await submitReviews(Array.from(currentTabSelectedIds), [], courseId)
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
    const result = await submitReviews([], unselectedIds, courseId)
    setIsSubmitting(false)

    if (!result.success) {
      alert('Failed to submit rejections')
    }
  }

  if (items.length === 0) {
    return (
      <GlassPanel className="p-12 text-center">
        <p className="text-slate-400 mb-2">No pending questions to review.</p>
        <p className="text-sm text-slate-500">Upload some course materials to generate more!</p>
      </GlassPanel>
    )
  }

  const mcqCount = items.filter(i => i.kind === 'mcq').length
  const termCount = items.filter(i => i.kind === 'term_definition').length

  return (
    <div>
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
          <p className="text-slate-400">All caught up in this tab!</p>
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
              onIdChange={(newId) => handleIdChange(item.id, newId)}
            />
          )
        })}
      </div>
      </>
      )}
    </div>
  )
}
