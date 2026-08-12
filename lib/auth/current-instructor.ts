import { cookies } from 'next/headers'
import { readSession, SESSION_COOKIE } from './session'

export async function getCurrentInstructor(): Promise<{ id: string } | null> {
  const cookieStore = await cookies()
  const token = cookieStore.get(SESSION_COOKIE)?.value
  const session = readSession(token)

  if (!session || !session.id.startsWith('i_')) {
    return null
  }

  return { id: session.id }
}
