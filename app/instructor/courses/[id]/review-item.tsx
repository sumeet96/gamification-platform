'use client'

import { useState } from 'react'
import GlassPanel from '@/components/GlassPanel'
import { updateContentItem } from './actions'
import { Pencil, Check, X, Loader2 } from 'lucide-react'

const inputClass = 'w-full bg-slate-900/50 border border-slate-700/50 rounded-lg px-3 py-2 text-white placeholder-slate-500 focus:border-emerald-500/50 focus:ring-1 focus:ring-emerald-500/50 outline-none transition-all'

export default function ReviewItem({
  item,
  isSelected,
  onToggle,
  disabled,
  courseId,
  releaseId,
  onIdChange,
  hideEdit,
}: {
  item: any,
  isSelected: boolean,
  onToggle: () => void,
  disabled?: boolean,
  courseId: number,
  releaseId: string,
  onIdChange: (newId: string) => void,
  // The approved view (Task 2, send-back-to-pending) reuses this component
  // read-only -- editing is out of scope for that pass. `isEditing` never
  // becomes true when this is set, since the only control that flips it
  // (the Edit button below) isn't rendered.
  hideEdit?: boolean,
}) {
  // `current` is what's rendered read-only; it starts as the server-provided
  // item and is swapped for the saved values on a successful edit so the item
  // shows its new content immediately, without waiting on a full page reload.
  // `current.id` can change after a save (the retire-and-replace path mints a
  // new content_items row) -- `onIdChange` tells the parent right away, so its
  // selection state (and any approve/reject the instructor triggers before the
  // next revalidated fetch lands) acts on the new, live id instead of the now-
  // retired one.
  const [current, setCurrent] = useState(item)
  const [isEditing, setIsEditing] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [draftStem, setDraftStem] = useState(current.stem ?? '')
  const [draftOptions, setDraftOptions] = useState<string[]>(current.options ?? [])
  const [draftAnswer, setDraftAnswer] = useState<number>(current.answer ?? 0)
  const [draftTerm, setDraftTerm] = useState(current.term ?? '')
  const [draftClue, setDraftClue] = useState(current.clue ?? '')

  const startEdit = () => {
    setDraftStem(current.stem ?? '')
    setDraftOptions(current.options ?? [])
    setDraftAnswer(current.answer ?? 0)
    setDraftTerm(current.term ?? '')
    setDraftClue(current.clue ?? '')
    setError(null)
    setIsEditing(true)
  }

  const cancelEdit = () => {
    setError(null)
    setIsEditing(false)
  }

  const save = async () => {
    setIsSaving(true)
    setError(null)

    const fields =
      current.kind === 'mcq'
        ? { stem: draftStem, options: draftOptions, answer: draftAnswer }
        : { term: draftTerm, clue: draftClue }

    try {
      const result = await updateContentItem(current.id, courseId, releaseId, fields)

      if (!result.success) {
        setError(result.error)
        return
      }

      if (result.item.id !== current.id) onIdChange(result.item.id)
      setCurrent((prev: any) => ({ ...prev, ...result.item }))
      setIsEditing(false)
    } catch {
      // updateContentItem is a server action -- a rejected promise (a thrown
      // error on the server, a network failure) lands here, not in an
      // `if (!result.success)` branch. Without this catch, isSaving is never
      // reset and the Save button spins forever.
      setError('Failed to save. Please try again.')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <GlassPanel className={`p-5 transition-all duration-300 border-2
      ${disabled ? 'opacity-50 pointer-events-none cursor-not-allowed' : isEditing ? '' : 'cursor-pointer'}
      ${isSelected ? 'border-emerald-500/50 bg-emerald-950/20' : 'border-transparent hover:border-slate-700'}
    `}
    onClick={disabled || isEditing ? undefined : onToggle}
    >
      <div className="flex gap-4">
        <div className="flex items-start pt-1">
          <div className={`w-5 h-5 rounded border flex items-center justify-center transition-colors
            ${isSelected ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-slate-600 bg-slate-900'}
          `}>
            {isSelected && (
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
                <polyline points="20 6 9 17 4 12"></polyline>
              </svg>
            )}
          </div>
        </div>

        <div className="flex-grow">
          <div className="mb-2 flex items-center justify-between gap-3">
            <span className="inline-block px-2 py-0.5 rounded text-xs font-mono bg-slate-800 text-slate-400">
              {current.kind === 'mcq' ? 'Multiple Choice' : 'Term/Definition'}
            </span>
            {!isEditing && !hideEdit && (
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); startEdit() }}
                className="flex items-center gap-1.5 text-xs text-slate-400 hover:text-emerald-400 transition-colors"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
            )}
          </div>

          {error && (
            <div className="mb-3 p-2 bg-red-500/10 border border-red-500/40 rounded-lg text-xs text-red-300">
              {error}
            </div>
          )}

          {isEditing ? (
            <div onClick={(e) => e.stopPropagation()} className="space-y-3">
              {current.kind === 'mcq' ? (
                <>
                  <textarea
                    value={draftStem}
                    onChange={(e) => setDraftStem(e.target.value)}
                    rows={2}
                    className={inputClass}
                    placeholder="Question stem"
                  />
                  <div className="space-y-2">
                    {draftOptions.map((opt, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <input
                          type="radio"
                          name={`answer-${current.id}`}
                          checked={draftAnswer === i}
                          onChange={() => setDraftAnswer(i)}
                          className="w-4 h-4 accent-emerald-500 shrink-0"
                          title="Correct option"
                        />
                        <input
                          value={opt}
                          onChange={(e) => {
                            const next = [...draftOptions]
                            next[i] = e.target.value
                            setDraftOptions(next)
                          }}
                          className={inputClass}
                          placeholder={`Option ${i + 1}`}
                        />
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <input
                    value={draftTerm}
                    onChange={(e) => setDraftTerm(e.target.value)}
                    className={inputClass}
                    placeholder="Term"
                  />
                  <textarea
                    value={draftClue}
                    onChange={(e) => setDraftClue(e.target.value)}
                    rows={2}
                    className={inputClass}
                    placeholder="Clue"
                  />
                </>
              )}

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
          ) : current.kind === 'mcq' ? (
            <div>
              <p className="font-medium text-white mb-3 text-lg leading-snug">{current.stem}</p>
              <ul className="space-y-2">
                {current.options?.map((opt: string, i: number) => (
                  <li key={i} className={`text-sm px-3 py-2 rounded-lg ${i === current.answer ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-slate-800/50 text-slate-400'}`}>
                    {opt}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div>
              <p className="font-bold text-white text-lg mb-1">{current.term}</p>
              <p className="text-slate-300 text-sm italic mb-2">"{current.clue}"</p>
            </div>
          )}
        </div>
      </div>
    </GlassPanel>
  )
}
