const origin = process.env.PILOT_URL ?? 'https://gamification-platform-six.vercel.app'
const secret = process.env.CRON_SECRET
if (!secret) throw new Error('CRON_SECRET is required')
const response = await fetch(`${origin}/api/cron/stale-board-expiry`, {
  headers: { authorization: `Bearer ${secret}` },
})
const body = await response.json().catch(() => null)
if (!response.ok || !body?.ok || typeof body.examine !== 'undefined' || typeof body?.examined !== 'number') {
  throw new Error(`cron verification failed (${response.status}): ${JSON.stringify(body)}`)
}
console.log(JSON.stringify({ status: response.status, examined: body.examined, closed: body.closed }))
