'use client'

// Shared client-side arm resolution (gap-closure package, 14 Aug 2026):
// app/game-setup/page.tsx (quiz), app/games/match/page.tsx, and
// app/games/word/page.tsx each need the exact same thing -- the student's
// server-authoritative experimental arm (GET /api/auth/me), mapped through
// resolveArmLever/resolveArmTimeDose (lib/game/experimental-arm.ts) -- plus a
// `resolved` flag so the caller can gate its Start control until the fetch
// has actually settled, rather than let a student start on whatever the
// pre-fetch default happens to be. Extracted once here instead of a third
// copy of game-setup's original effect (which match/word never had at all --
// they kept their own in-page adaptive/time picker instead of reading the
// arm, the gap this package closes).
//
// UNASSIGNED FALLBACK -- both while the fetch is in flight and if it fails or
// the student genuinely has no live arm: lever 'none' (resolveLever makes
// this structurally inert, lib/game/engine.ts) and TIGHT_TIME_DOSE, never a
// live lever or a live/generous dose. This is resolveArmLever/
// resolveArmTimeDose's own contract on a null arm -- see that pair's doc
// comment for why, including the game-setup bug (kept a 'time'/
// TIGHT_TIME_DOSE default on a null arm instead of falling back to an inert
// one) this hook's default replaces.

import { useEffect, useState } from 'react'
import { resolveArmLever, resolveArmTimeDose, type ExperimentalArm } from './experimental-arm.ts'
import { TIGHT_TIME_DOSE, type Lever } from './engine.ts'

export interface ArmResolution {
  lever: Lever
  timeDose: number
  // False until the /api/auth/me fetch has settled one way or another
  // (success, explicit null arm, or failure). Callers gate their Start
  // control on this so a round can never begin on the unassigned fallback
  // just because the fetch hadn't returned yet -- the fetch-race gap this
  // package closes alongside the missing-arm-handling one above.
  resolved: boolean
}

const UNRESOLVED: ArmResolution = { lever: 'none', timeDose: TIGHT_TIME_DOSE, resolved: false }

export function useExperimentalArm(): ArmResolution {
  const [state, setState] = useState<ArmResolution>(UNRESOLVED)

  useEffect(() => {
    let cancelled = false
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return
        const arm = (data?.ok ? (data.arm as ExperimentalArm | null) : null) ?? null
        setState({ lever: resolveArmLever(arm), timeDose: resolveArmTimeDose(arm), resolved: true })
      })
      .catch(() => {
        // Network/parse failure -- unassigned fallback, never a live arm.
        if (!cancelled) setState({ lever: resolveArmLever(null), timeDose: resolveArmTimeDose(null), resolved: true })
      })
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
