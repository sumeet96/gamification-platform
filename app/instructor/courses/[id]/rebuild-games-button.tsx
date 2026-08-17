'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2 } from 'lucide-react'
import { rebuildGames } from './games-actions'

// Small client island so the "Rebuild games" trigger can show a pending
// state -- the surrounding Games section in page.tsx stays a plain server
// component. Same router.refresh() idiom as login/signup pages.tsx: the
// server action already revalidatePath()s, but that only affects the Next
// cache for the *next* navigation -- this component's own render still holds
// the props it was mounted with until something asks the router to refetch.
export default function RebuildGamesButton({ sourceId, courseId }: { sourceId: string; courseId: number }) {
  const router = useRouter()
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleClick = async () => {
    setIsPending(true)
    setError(null)
    try {
      const res = await rebuildGames(sourceId, courseId)
      if (!res.success) {
        setError(res.error ?? 'Failed to start board building')
      }
      router.refresh()
    } finally {
      setIsPending(false)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={handleClick}
        disabled={isPending}
        className="shrink-0 flex items-center gap-1.5 text-blue-400 hover:underline hover:text-blue-300 text-sm font-semibold transition-colors disabled:opacity-50"
      >
        {isPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        Rebuild games
      </button>
      {error && <span className="text-xs text-red-400">{error}</span>}
    </div>
  )
}
