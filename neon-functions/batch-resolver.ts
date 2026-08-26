import { Hono } from 'hono'
import { Pool } from 'pg'
import { GoogleGenAI } from '@google/genai'

const app = new Hono()
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY })

app.post('/sync-batch', async (c) => {
  const { sourceId } = await c.req.json<{ sourceId: string }>()
  
  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)

  // 1. Fetch batch_job_id from DB
  const { rows } = await pool.query(
    `SELECT batch_job_id, status FROM sources WHERE id = $1`,
    [sourceId]
  )
  if (rows.length === 0) return c.json({ error: 'Source not found' }, 404)
  
  const source = rows[0]
  if (!source.batch_job_id) return c.json({ error: 'No batch job associated' }, 400)

  // COLLISION CHECK: If the user used Turbo Mode, the status will already be 'ready'
  if (source.status === 'ready') {
    return c.json({ message: 'Source already processed via Turbo Mode. Discarding batch results.' })
  }

  try {
    const job = await genai.batches.get({ name: source.batch_job_id })
    if (job.state === 'JOB_STATE_SUCCEEDED') {
      // NOTE: Processing the output JSONL file and inserting into content_items goes here.
      // The outputUri is found in job.outputConfig.gcsDestination.outputUriPrefix (if using GCS)
      // or handled via the GenAI SDK directly.
      await pool.query(`UPDATE sources SET status = 'ready', processing_message = 'Batch complete' WHERE id = $1`, [sourceId])
      return c.json({ success: true, message: 'Batch synced successfully' })
    } else {
      return c.json({ success: false, state: job.state })
    }
  } catch (err) {
    console.error('Failed to sync batch', err)
    return c.json({ error: 'Failed to sync batch' }, 500)
  }
})

export default app
