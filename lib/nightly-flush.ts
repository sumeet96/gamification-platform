import { Pool } from 'pg'
import { GoogleGenerativeAI } from '@google/generative-ai'

/**
 * Nightly Flush Module (Parked)
 * 
 * This module is designed to run on a cron schedule (e.g. via Vercel Cron).
 * It analyzes the 'events' table to find concepts that students are consistently
 * struggling with, and compiles those insights into the course's Vault Index.
 * 
 * NOTE: This is currently PARKED to minimize LLM token costs. Do not wire this
 * up to the live app unless explicit approval is given.
 */

const pool = new Pool({ connectionString: process.env.DATABASE_URL_UNPOOLED })
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!)

export async function nightlyFlush(courseId: string) {
  console.log(`Starting nightly flush for course: ${courseId}`)
  const model = genAI.getGenerativeModel({ model: process.env.GEMINI_MODEL || 'gemini-3.7-flash' })

  // 1. Gather student mistake events from the last 24 hours
  const { rows: mistakeEvents } = await pool.query(`
    SELECT e.content_item_id, ci.subject, ci.term, ci.stem, count(*) as mistake_count
    FROM events e
    JOIN content_items ci ON e.content_item_id = ci.id
    WHERE e.course_id = $1
      AND e.event_type = 'question_answered'
      AND (e.details->>'correct')::boolean = false
      AND e.created_at > NOW() - INTERVAL '1 day'
    GROUP BY e.content_item_id, ci.subject, ci.term, ci.stem
    ORDER BY mistake_count DESC
    LIMIT 20
  `, [courseId])

  if (mistakeEvents.length === 0) {
    console.log('No significant mistakes logged today. Skipping flush.')
    return
  }

  // 2. Ask LLM to synthesize learning gaps
  const prompt = `
You are an AI learning assistant analyzing student performance logs for the day.
Here are the concepts and questions that students struggled with the most today:

${mistakeEvents.map(e => `- Concept: ${e.term || 'MCQ'} | Stem: ${e.stem || 'N/A'} | Mistakes: ${e.mistake_count}`).join('\n')}

Identify 3 high-level "Learning Gaps" that the instructor should address based on these struggles.
Output your findings as a short, structured markdown summary.
  `

  const result = await model.generateContent(prompt)
  const synthesis = result.response.text()

  // 3. (Optional) Append to the Vault Index or notify the instructor
  // Currently, we just log it, but in the future, we could update the sources table
  // or send an email.
  console.log('--- NIGHTLY FLUSH INSIGHTS ---')
  console.log(synthesis)
  console.log('------------------------------')
}
