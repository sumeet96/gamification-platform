import { readFile } from 'node:fs/promises'
import { neon } from '@neondatabase/serverless'

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required')
const sql = neon(process.env.DATABASE_URL)
const migration = await readFile(new URL('../db/043_complete_board_attempt_foundation.sql', import.meta.url), 'utf8')
await sql.query(migration)
console.log('db/043 applied')
