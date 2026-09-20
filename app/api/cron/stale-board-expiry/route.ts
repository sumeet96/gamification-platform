import { getSql } from '@/lib/db/client'
import { loadExpiredBoardAttempts } from '@/lib/games/board-attempt'
import { expireBoardAttempt } from '@/lib/games/expire-board-attempt'

export const runtime = 'nodejs'

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET
  return Boolean(secret) && req.headers.get('authorization') === `Bearer ${secret}`
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  const sql = getSql()
  if (!sql) return Response.json({ ok: false, error: 'database not configured' }, { status: 500 })
  const attempts = await loadExpiredBoardAttempts(sql)
  let closed = 0
  for (const attempt of attempts) {
    try {
      if (await expireBoardAttempt(sql, attempt)) closed++
    } catch (error) {
      console.error('stale-board-expiry: attempt finalization failed', { attemptId: attempt.id, error })
    }
  }
  return Response.json({ ok: true, examined: attempts.length, closed })
}
