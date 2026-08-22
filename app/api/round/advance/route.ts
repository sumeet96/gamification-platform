import { getCurrentStudent } from '@/lib/auth/current-student'
import { issueRoundToken, verifyRoundToken } from '@/lib/auth/round-token'

// POST /api/round/advance -- MED 5 fix (22 Aug 2026 round-token rework):
// closes a round's token EXPLICITLY the moment a round ends WITHOUT the
// normal continue-fetch-serves-next-round flow ever catching it -- an early
// exit (quiz's Exit button, choose-word's Exit-mid-round / a question-fetch
// failure) mid-round, before the round is genuinely full.
//
// Without this, the abandoned round's token stays pinned at its own round
// number with fewer than roundLength answers committed. The NEXT time the
// student starts a fresh round (Start Round again, same still-valid token --
// this is a genuine, non-expired token, so HIGH 2's fresh-sitting-on-invalid-
// token fix does not apply here), decideRoundToken/decideQuizRoundToken sees
// `answeredInRound < roundLength` and CONTINUES the old, already-abandoned
// round instead of starting a new one: the next 15 (say) answers silently
// merge into a round the client already told the server, via round_stop, had
// ended. Called from lib/game/game-context.tsx's abandonRound -- the single
// chokepoint every abandonment path in the app already goes through -- so
// every abandonment closes its round's door, not just the ones a caller
// remembered to handle specially.
//
// This is a pure "close whatever round this token names" operation, not a
// scoring decision: it always advances by exactly one round, regardless of
// how many items were actually answered, because abandonment itself IS the
// round ending (there is nothing left to wait for). It never reads or writes
// `events` -- the round's own answered rows (however many there are) are
// already committed by whatever POST /api/answer or POST /api/word/answer
// calls happened before the abandonment; this route only retires the TOKEN.
//
// Deliberately tolerant of a token that can't be advanced (missing, tampered,
// wrong student, or already expired): none of those are errors from this
// route's point of view, they just mean there is nothing to close -- the
// next serve request will mint whatever it needs (a fresh sitting, per HIGH 2,
// for an expired/invalid token). Never a 4xx/5xx for "nothing to do".
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return Response.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const student = await getCurrentStudent()
  if (!student) return Response.json({ ok: false, error: 'not signed in' }, { status: 401 })

  const verified = verifyRoundToken(typeof body.round_token === 'string' ? body.round_token : null)
  if (!verified || verified.payload.studentId !== student.id) {
    // No genuine, this-student's round to advance -- nothing to do. Not an
    // error: a caller with no token yet (round never actually started) or a
    // token belonging to someone else (should be unreachable, but never
    // trusted regardless) both land here.
    return Response.json({ ok: true, roundToken: null })
  }
  if (verified.expired) {
    // Already dead. The next serve request mints a brand-new sitting anyway
    // (HIGH 2), so advancing an expired token's round number would be
    // pointless -- nothing will ever read it again.
    return Response.json({ ok: true, roundToken: null })
  }

  const advanced = issueRoundToken(verified.payload.sittingId, verified.payload.round + 1, student.id, verified.payload.gameType)
  return Response.json({ ok: true, roundToken: advanced })
}
