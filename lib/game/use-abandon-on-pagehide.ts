'use client'

import { useEffect, useRef } from 'react'

// Closes the last gaps in the three board games' abandoned-board logging
// (HANDOFF.md §52 covered the header Exit button). This hook now backs THREE
// exit paths behind one implementation: 'pagehide' (tab close, refresh,
// navigate-away-by-URL), unmount (browser Back and any client-side/App
// Router navigation -- neither fires 'pagehide', since no document unload
// happens for either), and the page's own Exit button, which fires the
// returned function instead of keeping a second copy of the abandon logic.
// match/connections/crossword each already have a working abandon call
// (submitBoard/completeBoard with terminalReason 'abandoned'); this hook only
// decides WHEN to fire it, via a callback, not what to send -- the three call
// sites have different signatures and stay that way.
//
// DELIBERATELY 'pagehide' ONLY for the unload case. Do not add
// 'visibilitychange': it fires on an ordinary tab switch or alt-tab, which is
// NOT abandonment, and wiring the abandon submit to it would zero-score
// boards a student is still actively playing -- destroying legitimate play,
// which corrupts the research record far worse than the missing rows this
// hook recovers (AGENTS.md: "an over-rejecting guard is not automatically
// the safe direction -- check yield, not just precision"). 'beforeunload' is
// also excluded: unreliable, and on some browsers it is ignored (or prompts)
// without a preceding user gesture.
//
// KNOWN, ACCEPTED LIMITATION -- do not "fix" this here: on mobile, an OS-level
// tab-kill after an app switch often emits only 'visibilitychange' and never
// 'pagehide' or an unmount, so those boards are still lost. Closing that
// needs server-side stale-board expiry, deliberately out of scope for this
// change.
export function useAbandonOnPagehide(shouldAbandon: () => boolean, abandon: () => void): () => void {
  // Refs, not state -- updated on every render so the single listener
  // registered below (empty dep array) always calls into the CURRENT
  // predicate/callback rather than whichever closure existed when the effect
  // last ran. Reading stale closure state here would abandon the wrong board,
  // or fail to abandon the right one.
  const shouldAbandonRef = useRef(shouldAbandon)
  const abandonRef = useRef(abandon)
  useEffect(() => {
    shouldAbandonRef.current = shouldAbandon
    abandonRef.current = abandon
  })

  // Shared across pagehide, unmount AND the page's own Exit button (via the
  // returned function) so the three can never double-fire for one exit --
  // e.g. Exit calls the returned function, which fires this, and the
  // router.push it then does unmounts the component a moment later; the
  // unmount call below sees hasFiredRef already set and no-ops. Reset at the
  // top of the effect below so React 19 StrictMode's dev double-mount
  // (mount -> cleanup -> mount again) never carries a fired flag from the
  // first, torn-down mount into the second, real one.
  const hasFiredRef = useRef(false)

  // Re-created every render (cheap -- closes only over the stable refs
  // above), and mirrored into fireRef so the empty-dep effect below and the
  // returned function can always reach the latest version without needing it
  // in a dependency array.
  function fire() {
    if (hasFiredRef.current) return
    // Called at call time, not captured at registration time, so it always
    // reflects what the page is doing right now, not what it was doing when
    // this effect (or the last render) ran.
    if (!shouldAbandonRef.current()) return
    hasFiredRef.current = true
    abandonRef.current()
  }
  const fireRef = useRef(fire)
  fireRef.current = fire

  useEffect(() => {
    hasFiredRef.current = false

    function onPageHide(event: PageTransitionEvent) {
      // `persisted` means the page is going into the back/forward cache and
      // MAY BE RESTORED with this board still on screen and still playable --
      // adding a 'pagehide' listener does not disqualify bfcache the way
      // 'unload' would, so this really happens on an ordinary back
      // navigation. Abandoning here would be the same over-rejection the
      // 'visibilitychange' note above rejects, only worse: the board is
      // scored 0 server-side, the student comes back to an intact board,
      // plays on, and their real submit is then refused as a duplicate of
      // the abandon we wrote (match's insertBoardCompleteAtomic dedupes on
      // the token nonce; connections/crossword return duplicate: true). That
      // silently destroys completed work. A board bfcached and then DISCARDED
      // without a restore is lost instead -- the same trade the rest of this
      // hook makes, and the safe side of it. Bfcache also means this cleanup
      // below never runs for a persisted pagehide -- the browser suspends the
      // whole tab in memory rather than unmounting the React tree -- so the
      // unmount-fire path can never re-litigate this skip.
      if (event.persisted) return
      fireRef.current()
    }

    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      // Unmount -- covers browser Back and any client-side (App Router)
      // navigation away from a playing board, neither of which fires
      // 'pagehide'. Safe under StrictMode's dev mount -> cleanup -> mount
      // cycle: this first cleanup runs synchronously, before the board fetch
      // that would first make shouldAbandon() true can possibly resolve, so
      // `board` (whichever page's predicate this is) is still null and the
      // predicate is false -- confirmed against the three pages' `useState`
      // initial value, not assumed.
      fireRef.current()
    }
  }, [])

  return () => fireRef.current()
}
