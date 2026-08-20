'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, RefreshCw } from 'lucide-react'
import { recomposeBoards } from './games-actions'

// Course-level sibling of RebuildGamesButton. Same client-island reason (the Game Boards panel in
// page.tsx is a server component and cannot hold pending state) and the same router.refresh()
// idiom: the action revalidatePath()s, but that only affects the *next* navigation, so this
// component would otherwise keep rendering the props it mounted with.
//
// Deliberately NOT styled as a destructive action. Recomposition retains every live board whose
// entries are all still in the candidate pool -- same board, same id -- and only adds boards from
// terms not already placed. The copy below says "new boards" rather than "rebuild" for that reason:
// an instructor who reads this as "this will regenerate everything" will avoid clicking it, which
// is the failure mode that made a course-level trigger necessary in the first place.
export default function RecomposeBoardsButton({
  courseId,
  anyBuilding,
}: {
  courseId: number
  anyBuilding: boolean
}) {
  const router = useRouter()
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [started, setStarted] = useState(false)

  const handleClick = async () => {
    setIsPending(true)
    setError(null)
    setStarted(false)
    try {
      const res = await recomposeBoards(courseId)
      if (!res.success) {
        setError(res.error ?? 'Failed to start recomposition')
      } else {
        setStarted(true)
      }
      router.refresh()
    } finally {
      setIsPending(false)
    }
  }

  const disabled = isPending || anyBuilding

  // Full width at the foot of the Game Boards panel, not a right-aligned link in its header: that
  // column is one of three and is narrow, and a header placement wrapped both the "Game Boards"
  // heading and this label onto two lines each (seen in a browser, 20 Aug 2026).
  return (
    <div className="mt-4 pt-4 border-t border-slate-800 flex flex-col gap-2">
      <button
        onClick={handleClick}
        disabled={disabled}
        title={
          anyBuilding
            ? 'A build is already running for this course.'
            : 'Pull newly approved terms into additional boards. Existing boards are kept as they are.'
        }
        className="w-full flex items-center justify-center gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-sm font-semibold text-blue-300 transition-colors hover:bg-blue-500/20 hover:text-blue-200 disabled:opacity-50 disabled:hover:bg-blue-500/10"
      >
        {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
        Recompose boards
      </button>
      {error ? (
        <span className="text-xs text-red-400">{error}</span>
      ) : started ? (
        <span className="text-xs text-slate-400">
          Started. Existing boards are kept; this adds boards from newly approved terms.
        </span>
      ) : (
        <span className="text-xs text-slate-500">
          Adds boards from newly approved terms. Existing boards are kept as they are.
        </span>
      )}
    </div>
  )
}
