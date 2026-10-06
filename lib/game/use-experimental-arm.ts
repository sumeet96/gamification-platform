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
// UNASSIGNED FALLBACK -- both while the fetch is in flight and if the
// student genuinely has no live arm: lever 'none' (resolveLever makes this
// structurally inert, lib/game/engine.ts) and TIGHT_TIME_DOSE, never a live
// lever or a live/generous dose. This is resolveArmLever/resolveArmTimeDose's
// own contract on a null arm -- see that pair's doc comment for why,
// including the game-setup bug (kept a 'time'/TIGHT_TIME_DOSE default on a
// null arm instead of falling back to an inert one) this hook's default
// replaces.
//
// A FAILED fetch is NOT the same as a null arm (P3 fix, 1 Sep 2026). Before
// this fix, a network error or a non-ok /api/auth/me response both landed on
// the same inert fallback AND set resolved: true, which enabled Start on
// every consumer page -- so a transient error let a time-tight student begin
// an untimed round while their events stayed labelled time-tight. This is
// the same "we could not find out" vs "not assigned" collapse AGENTS.md
// already forbids for time-off->none and comparison-hidden->NULL. A bounded
// retry (below) lets a transient Neon blip self-heal invisibly; only after
// every attempt fails does the hook give up, and it gives up onto `failed:
// true` with `resolved: false` -- never onto the resolved-and-inert shape --
// so callers can render an honest failure state instead of quietly enabling
// Start under a guessed condition. A 200 carrying `arm: null` (a genuinely
// unenrolled student) is unaffected: that path still resolves normally with
// `failed: false`.

import { useEffect, useState } from 'react'
import { resolveArmLever, resolveArmTimeDose, type ExperimentalArm } from './experimental-arm.ts'
import { TIGHT_TIME_DOSE, type Lever } from './engine.ts'

export interface ArmResolution {
  lever: Lever
  timeDose: number
  // False until the /api/auth/me fetch has settled to a genuine success
  // (arm resolved, including a genuinely null arm). Callers gate their Start
  // control on this so a round can never begin on the unassigned fallback
  // just because the fetch hadn't returned yet, or because it failed --
  // see `failed` below.
  resolved: boolean
  // True once every retry attempt has been exhausted and the arm still could
  // not be resolved. Mutually exclusive with `resolved` -- a failure must
  // never also report resolved: true, or a consumer's `resolved` gate would
  // enable Start on the inert fallback while the student's real arm is
  // unknown. Callers should render a distinct failure/retry affordance,
  // never their normal "Loading…" state, when this is true.
  failed: boolean
}

const UNRESOLVED: ArmResolution = { lever: 'none', timeDose: TIGHT_TIME_DOSE, resolved: false, failed: false }

// 1 initial attempt + 2 retries, short linear backoff -- enough for a
// transient Neon blip to clear on its own without the student noticing, not
// so much that a genuine outage leaves Start disabled for long past when the
// failure state (below) should already have taken over.
const MAX_ATTEMPTS = 3
const RETRY_DELAY_MS = 300

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function useExperimentalArm(): ArmResolution {
  const [state, setState] = useState<ArmResolution>(UNRESOLVED)

  useEffect(() => {
    let cancelled = false

    async function resolveWithRetry() {
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        try {
          const res = await fetch('/api/auth/me', { cache: 'no-store' })
          if (res.ok) {
            const data = await res.json()
            if (cancelled) return
            const arm = (data?.ok ? (data.arm as ExperimentalArm | null) : null) ?? null
            setState({ lever: resolveArmLever(arm), timeDose: resolveArmTimeDose(arm), resolved: true, failed: false })
            return
          }
          // Non-ok status (401/500) -- same as a network failure below: retry,
          // never fall back to the resolved-and-inert shape on the first miss.
        } catch {
          // Network or JSON-parse failure -- fall through to retry below.
        }
        if (cancelled) return
        if (attempt < MAX_ATTEMPTS) await delay(RETRY_DELAY_MS * attempt)
      }
      if (!cancelled) {
        setState({ lever: resolveArmLever(null), timeDose: resolveArmTimeDose(null), resolved: false, failed: true })
      }
    }

    resolveWithRetry()
    return () => {
      cancelled = true
    }
  }, [])

  return state
}
