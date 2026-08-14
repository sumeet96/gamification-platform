import { NextResponse } from 'next/server'
import { getSql } from '@/lib/db/client'
import { verifyPassword } from '@/lib/auth/password'
import { signSession, sessionCookieOptions, SESSION_COOKIE } from '@/lib/auth/session'

const INVALID = 'Invalid email or password.'
// Compared against when the email doesn't exist, so a missing account takes the same
// scrypt cost as a wrong password instead of returning early and leaking timing.
const DUMMY_HASH = '0'.repeat(32) + ':' + '0'.repeat(128)

// POST /api/auth/login — verifies credentials and signs in. Unknown email and wrong
// password return the identical generic message, so responses never reveal which one it was.
export async function POST(req: Request) {
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }
  // JSON.parse('null') and JSON.parse('[]') both succeed, so the catch above does
  // not cover them; reading a property off null then throws an uncaught 500.
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: 'bad json' }, { status: 400 })
  }

  const email = (typeof body.email === 'string' ? body.email.trim() : '').toLowerCase()
  const password = typeof body.password === 'string' ? body.password : ''
  if (!email || !password) {
    return NextResponse.json({ ok: false, error: INVALID }, { status: 401 })
  }

  const sql = getSql()
  if (!sql) return NextResponse.json({ ok: false, error: 'database not configured' }, { status: 500 })

  // Both account types log in here. Querying only `students` left every instructor
  // permanently locked out the moment they used the logout button: signup writes to
  // `instructors`, so the lookup missed, and signing up again collides with
  // instructors_email_lower_idx and 409s. Email uniqueness is per-table, so the same
  // address can legitimately exist in both -- hence union all rather than a join, and
  // a loop rather than rows[0].
  const rows = (await sql`
    select id, password_hash from students    where email = ${email}
    union all
    select id, password_hash from instructors where email = ${email}
  `) as Array<{ id: string; password_hash: string | null }>

  let account: { id: string } | null = null
  if (rows.length === 0) {
    // No such email: still pay one scrypt so a missing account costs the same as a
    // wrong password and the response time does not reveal which it was.
    await verifyPassword(password, DUMMY_HASH)
  } else {
    for (const row of rows) {
      if (await verifyPassword(password, row.password_hash ?? DUMMY_HASH)) {
        account = { id: row.id }
        break
      }
    }
  }

  if (!account) {
    return NextResponse.json({ ok: false, error: INVALID }, { status: 401 })
  }

  const res = NextResponse.json({ ok: true, id: account.id })
  res.cookies.set(SESSION_COOKIE, signSession(account.id), sessionCookieOptions())
  return res
}
