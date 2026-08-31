// Experimental arm assignment (package: server-authoritative arm assignment,
// Aug 2026). Each student is randomised to exactly one arm once, at signup
// (app/api/auth/signup/route.ts), and it is stored on their enrollment row --
// course_enrollments.experimental_arm (db/022_add_instructors_and_courses.sql)
// -- never on `students`, which has no such column: the table comment says
// "maps students to courses and assigns their experimental lever", i.e. the
// arm belongs to the (student, course) pair, not the student alone.
//
// CLIENT-SAFE MODULE. The random draw itself needs node:crypto and lives in
// experimental-arm.server.ts instead -- see that file's header, and
// lib/game/questions.ts / questions.server.ts for the same split applied to
// the answer key. This file holds only the type and the pure arm -> lever
// mapping, both safe to import from app/game-setup/page.tsx ('use client').

import { GENEROUS_TIME_DOSE, TIGHT_TIME_DOSE, type Lever } from './engine.ts'

// 2x2 factorial (31 Aug 2026, DECISIONS.md "The experimental design is a 2x2
// factorial"): Factor A moved from a DOSE contrast (tight vs generous, 2x
// apart) to a PRESENCE/ABSENCE contrast (timer on vs off). 'time-generous'
// is retired from the draw but NOT from the type -- 3 live rows already carry
// it in course_enrollments and must keep type-checking and resolving forever.
// 'time-off' is the new live arm: timer off, points still earned.
export type ExperimentalArm = 'time-tight' | 'time-generous' | 'time-off'

/** Every value the CHECK constraint accepts, i.e. every value that can
 *  legally sit in course_enrollments.experimental_arm -- current draw
 *  outputs plus the retired 'time-generous'. Do NOT draw from this: use
 *  LIVE_EXPERIMENTAL_ARMS below. Kept distinct so a reviewer can see at a
 *  glance which const is "what may exist in the DB" vs "what assignment may
 *  produce today" -- conflating them is exactly how the draw would silently
 *  go three-way again. */
export const EXPERIMENTAL_ARMS: readonly ExperimentalArm[] = ['time-tight', 'time-generous', 'time-off']

/** The two-way draw, in draw order. experimental-arm.server.ts's
 *  assignExperimentalArm() reads ONLY this list. 'time-generous' must never
 *  be added back here -- the dose contrast it represented was superseded by
 *  the presence/absence design, and a third value in the draw silently turns
 *  a 2-arm factor into a 3-arm one no analysis expects. */
export const LIVE_EXPERIMENTAL_ARMS: readonly ExperimentalArm[] = ['time-tight', 'time-off']

/** Maps a student's assigned arm to the Lever their games actually run under.
 *  'time-tight' and 'time-generous' resolve to 'time' (they differ in how
 *  tight the clock should be -- see armToTimeDose below, not in which lever
 *  runs). 'time-off' resolves to 'none', same as an unassigned student:
 *  resolveLever's 'none' branch (lib/game/engine.ts) is already inert, so the
 *  untimed arm needed no game-code changes, only this mapping. Written as an
 *  exhaustive switch anyway (mirrors initialLeverState in lib/game/engine.ts)
 *  so a fourth arm value is a compile error here instead of a silent pass-
 *  through, and so app/game-setup/page.tsx reads the lever THROUGH the arm
 *  rather than hardcoding 'time' itself. */
export function armToLever(arm: ExperimentalArm): Lever {
  switch (arm) {
    case 'time-tight':
    case 'time-generous':
      return 'time'
    case 'time-off':
      return 'none'
    default: {
      const exhaustive: never = arm
      throw new Error(`armToLever: unhandled arm ${exhaustive}`)
    }
  }
}

/** Maps a student's assigned arm to the time-lever DOSE (Wave 2) their games
 *  actually run under -- the piece armToLever's old comment flagged as not
 *  wired up. 'time-tight' gets TIGHT_TIME_DOSE (today's unscaled curve),
 *  'time-generous' gets GENEROUS_TIME_DOSE (a clean 2x dilation of it, legacy
 *  rows only) -- see those constants' comment in lib/game/engine.ts for why
 *  2x and why a dilation rather than a second curve. 'time-off' returns
 *  TIGHT_TIME_DOSE too, but the value is UNUSED: armToLever maps 'time-off'
 *  to the 'none' lever, whose branch of resolveLever never reads timeDose, so
 *  this is a safe placeholder to keep the switch exhaustive, not a meaningful
 *  dose. Same exhaustive-switch shape as armToLever, for the same reason: a
 *  fourth arm value must fail to compile here, not silently fall through to a
 *  dose no arm asked for. */
export function armToTimeDose(arm: ExperimentalArm): number {
  switch (arm) {
    case 'time-tight':
      return TIGHT_TIME_DOSE
    case 'time-generous':
      return GENEROUS_TIME_DOSE
    case 'time-off':
      return TIGHT_TIME_DOSE
    default: {
      const exhaustive: never = arm
      throw new Error(`armToTimeDose: unhandled arm ${exhaustive}`)
    }
  }
}

/** Normalises a raw `course_enrollments.experimental_arm` column value to one
 *  of the live arms, or null for anything else -- no enrollment row, the
 *  legacy 'none' value pre-dating this package, or any other unrecognised
 *  string. 'time-off' MUST normalise to itself, never to null: null means
 *  "never assigned" and is excluded from analysis, while 'time-off' is a
 *  student drawn into the untimed control condition and is half of what the
 *  Factor A main effect is computed from -- collapsing the two destroys the
 *  control group. 'time-generous' also still normalises to itself (legacy
 *  rows). The one comparison every DB read of this column must apply, so it
 *  lives here instead of being hand-copied: lib/auth/current-student.ts's
 *  getCurrentStudentArm and app/api/auth/me/route.ts's joined lookup both
 *  call this rather than each writing their own arm-string check and risking
 *  the two drifting apart. */
export function normalizeArm(raw: string | null | undefined): ExperimentalArm | null {
  return raw === 'time-tight' || raw === 'time-generous' || raw === 'time-off' ? raw : null
}

/** Safe fallback values for a student with no LIVE arm -- an unresolved
 *  fetch, no enrollment row, a legacy 'none' value, or anything normalizeArm
 *  above rejects. getCurrentStudentArm's own doc comment
 *  (lib/auth/current-student.ts) states the rule these two functions
 *  actually enforce: null means "not assigned," and callers must never
 *  silently default that into a live lever or a live (let alone generous)
 *  dose. `resolveArmLever` -> 'none' rather than 'time' or 'adaptive' is what
 *  keeps an unassigned student's rounds inert-but-playable (resolveLever's
 *  'none' branch, lib/game/engine.ts) and cleanly excludable from analysis,
 *  rather than indistinguishable from a genuine 'time-tight' assignment --
 *  the bug this pair of functions replaces (game-setup/page.tsx used to keep
 *  a 'time'/TIGHT_TIME_DOSE default on a null arm instead of falling back to
 *  an inert one). Shared by every caller that needs to turn an
 *  ExperimentalArm | null into concrete values: the client hook
 *  (lib/game/use-experimental-arm.ts) for the quiz/match/word setup screens,
 *  and crossword's routes directly (crossword has no client setup screen, so
 *  its dose is resolved server-side -- see lib/games/crossword-lever.ts). */
export function resolveArmLever(arm: ExperimentalArm | null): Lever {
  return arm ? armToLever(arm) : 'none'
}

export function resolveArmTimeDose(arm: ExperimentalArm | null): number {
  return arm ? armToTimeDose(arm) : TIGHT_TIME_DOSE
}
