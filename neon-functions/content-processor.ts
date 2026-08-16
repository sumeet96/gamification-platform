import { Hono } from 'hono'
import { Pool } from 'pg'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { GoogleGenerativeAI } from '@google/generative-ai'
import { GoogleAIFileManager } from '@google/generative-ai/server'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { randomBytes } from 'crypto'
// esbuild bundles this function from its entry file, following relative imports anywhere on
// disk and inlining them into the uploaded bundle (docs/deployment -- Neon Functions bundling
// notes) -- so importing a plain .mjs module from outside neon-functions/ works at deploy time
// the same way it works locally. Shared with scripts/generate-questions.mjs rather than
// duplicated, so the source-leak pattern list cannot drift between the two pipelines.
import { validateQuestions } from '../scripts/lib/questions-validate.mjs'

// Initialize services at module scope
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 })
const s3Client = new S3Client({
  region: process.env.AWS_REGION || 'us-east-2',
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
})

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!)
const fileManager = new GoogleAIFileManager(process.env.GEMINI_API_KEY!)

const app = new Hono()

app.post('/process', async (c) => {
  // This used to compare against SESSION_SECRET -- the same secret that signs
  // student session cookies. That meant the cookie-signing key was transmitted to
  // this service on every upload, so anything that logged a request header here
  // leaked the ability to forge any student's or instructor's session. It also
  // welded two rotation schedules together: changing the pipeline's credential
  // logged out every student, and vice versa.
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  const auth = c.req.header('authorization')
  // Fail closed when unconfigured, rather than accepting `Bearer `.
  if (expected.length === 0 || auth !== `Bearer ${expected}`) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { sourceId } = await c.req.json<{ sourceId: string }>()
  
  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)

  // We do not await this function! We return immediately to the client and let the processing happen in the background.
  // Neon compute functions support this out of the box because the process stays alive.
  processSource(sourceId).catch(async (err) => {
    console.error('Background processing failed for source:', sourceId, err)
    try {
      await pool.query(`UPDATE sources SET status = 'failed' WHERE id = $1`, [sourceId])
    } catch (dbErr) {
      console.error('Failed to update source status:', dbErr)
    }
  })

  return c.json({ success: true, message: 'Processing started in background' })
})

async function processSource(sourceId: string) {
  console.log(`Starting processing for source: ${sourceId}`)

  // 1. Fetch source details from DB
  const { rows } = await pool.query(
    `SELECT subject, filename, status FROM sources WHERE id = $1`,
    [sourceId]
  )
  if (rows.length === 0) {
    throw new Error(`Source ${sourceId} not found`)
  }
  const source = rows[0]
  if (source.status !== 'processing') {
    throw new Error(`Source ${sourceId} is not in processing state`)
  }

  const objectKey = `${source.subject}/${sourceId}.pdf`

  // 2. Download from S3 to /tmp using a presigned URL to avoid stream hanging
  console.log(`Downloading ${objectKey} from S3...`)
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner')
  const getUrl = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: 'lectures', Key: objectKey }), { expiresIn: 300 })
  
  const s3Res = await fetch(getUrl)
  if (!s3Res.ok) throw new Error(`Failed to fetch from S3: ${s3Res.status} ${s3Res.statusText}`)
  
  const arrBuffer = await s3Res.arrayBuffer()
  console.log(`Downloaded ${arrBuffer.byteLength} bytes.`)

  // 3. Upload to Google AI File Manager
  console.log(`Uploading to Google AI File Manager...`)
  const tmpFilePath = join(tmpdir(), `${sourceId}-${randomBytes(4).toString('hex')}.pdf`)
  await writeFile(tmpFilePath, Buffer.from(arrBuffer))
  
  const uploadResult = await fileManager.uploadFile(tmpFilePath, {
    mimeType: 'application/pdf',
    displayName: source.filename,
  })
  
  const fileUri = uploadResult.file.uri
  console.log(`Uploaded to Gemini as ${fileUri}`)

  let fileState = await fileManager.getFile(uploadResult.file.name)
  while (fileState.state === 'PROCESSING') {
    await new Promise(r => setTimeout(r, 3000))
    fileState = await fileManager.getFile(uploadResult.file.name)
  }

  if (fileState.state === 'FAILED') {
    throw new Error('Gemini failed to process the PDF')
  }

  // 4. Generate MCQs
  // Model id is pinned here rather than read from env because this function is
  // deployed separately from the app and does not share its environment.
  // VERIFY THIS ID IN GOOGLE AI STUDIO before relying on a batch: product names
  // and API ids differ, a wrong id fails at request time, and upload-actions.ts
  // deliberately swallows the trigger error -- so a bad id looks like an upload
  // that succeeded and then sat in 'processing' forever.
  const model = genAI.getGenerativeModel({ model: 'gemini-3.7-flash' })
  
  const mcqPrompt = `
    Analyze this presentation and generate 5 multiple choice questions.
    Each question must stand alone: the student answering it will not have the deck in front of
    them, so never refer to the slide, deck, document, presentation, chart, or figure it came from.
    Output as JSON array matching this schema:
    [
      {
        "topic": "The general topic",
        "difficulty": 3,
        "prompt": "The question text",
        "options": ["Option A", "Option B", "Option C", "Option D"],
        "answer": 0,
        "why_this_difficulty": "Why this is a 3"
      }
    ]
  `

  console.log(`Calling Gemini for MCQs...`)
  const mcqResponse = await model.generateContent({
    contents: [{
      role: 'user',
      parts: [
        { fileData: { fileUri, mimeType: 'application/pdf' } },
        { text: mcqPrompt }
      ]
    }],
    generationConfig: { responseMimeType: 'application/json' }
  })

  let questions: any[] = []
  try {
    questions = JSON.parse(mcqResponse.response.text())
  } catch(e) {
    console.error('Failed to parse Gemini MCQ JSON')
  }

  // 5. Generate Concepts Glossary (Stage 1)
  const glossaryPrompt = `You are building a CONCEPT GLOSSARY from a university lecture slide deck.
A concept is something with a definition that stands on its own — independent of any particular number, company, country, or year — that a student could be asked about in a context this deck never showed. A good disqualifying test: if stating the definition requires naming a specific company, country, or year, it is a DATA POINT, not a concept.

Explicitly EXCLUDE: chart titles, exhibit captions, data points, company names, country names, and section headings.
Do not list two concepts that are near-synonyms or that would share a definition.

For each concept you DO list, give:
- "term": the concept's name, at most 5 words, taken from or clearly named in the material.
- "gloss": one line stating what it means, on its own.

Output as JSON array matching this schema:
[
  { "term": "string", "gloss": "string" }
]
`
  
  console.log(`Calling Gemini for Glossary...`)
  const glossaryResponse = await model.generateContent({
    contents: [{
      role: 'user',
      parts: [
        { fileData: { fileUri, mimeType: 'application/pdf' } },
        { text: glossaryPrompt }
      ]
    }],
    generationConfig: { responseMimeType: 'application/json' }
  })

  let concepts: any[] = []
  try {
    concepts = JSON.parse(glossaryResponse.response.text())
  } catch(e) {
    console.error('Failed to parse Gemini Glossary JSON')
  }

  // 6. Generate Term Items (Stage 2)
  let terms: any[] = []
  if (concepts.length > 0) {
    const conceptList = concepts.map((c, i) => `${i + 1}. "${c.term}" — ${c.gloss}`).join('\n')
    const itemPrompt = `You previously helped build a concept glossary for this deck. Now write a full study item for EACH of the following concept(s):

${conceptList}

Each item you write feeds FOUR different games at once: a crossword clue, a match-the-following pairing, a fill-in-the-blanks sentence, and a Wordle hint. For each concept:
- "term": copy verbatim from the list above.
- "clue": a definition or description of the term. It must NOT contain the term itself, or any obvious variant of it.
- "example_sentence": a sentence from or faithful to the source material that CONTAINS the term verbatim.
- "variants": other acceptable answers for the term — abbreviations, plurals, common alternate spellings. Empty array if none.
- "distractors": exactly 3 wrong-answer options. Each must be plausible but WRONG — a near miss, never a synonym of the term. Where the term has a natural head noun, SHARE it across the distractor set rather than avoiding it. Never reuse the term itself as a distractor.
- "cognitive_level": "recall", "apply", "discriminate", "deduce", or "transfer".

Output as JSON array matching this schema:
[
  {
    "term": "string",
    "clue": "string",
    "example_sentence": "string",
    "variants": ["string"],
    "distractors": ["string", "string", "string"],
    "cognitive_level": "string"
  }
]
`
    console.log(`Calling Gemini for Term Items...`)
    const itemsResponse = await model.generateContent({
      contents: [{
        role: 'user',
        parts: [
          { fileData: { fileUri, mimeType: 'application/pdf' } },
          { text: itemPrompt }
        ]
      }],
      generationConfig: { responseMimeType: 'application/json' }
    })

    try {
      terms = JSON.parse(itemsResponse.response.text())
    } catch(e) {
      console.error('Failed to parse Gemini Terms JSON')
    }
  }

  // 6b. Validate MCQs before they ever reach the DB. `passed` is shuffled and reindexed by
  // validateQuestions, so it is the array actually inserted below -- `questions` itself is not.
  // Rejects are logged with rule + quote rather than silently dropped, so a yield collapse from
  // a future prompt change is visible in the function's logs rather than discovered later as a
  // gap in the bank.
  // Cast needed because questions-validate.mjs's JSDoc types `passed` as `object[]` -- accurate
  // but too loose for property access here. This file already treats generated content as `any`
  // throughout (questions/terms/concepts above), so this matches the existing style.
  const { passed: validQuestions, rejected } = validateQuestions(questions) as {
    passed: any[]
    rejected: { index: number; rule: string; quote: string }[]
  }
  if (rejected.length > 0) {
    console.warn(`Rejected ${rejected.length} of ${questions.length} MCQs before insert:`)
    for (const r of rejected) console.warn(`  [${r.index}] ${r.rule}: ${r.quote}`)
  }

  // 7. Insert into Database (content_items)
  console.log(`Inserting ${validQuestions.length} MCQs and ${terms.length} Terms into DB...`)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    for (const q of validQuestions) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, stem, options, answer, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
        [contentId, sourceId, source.subject, 'mcq', q.prompt, JSON.stringify(q.options), q.answer.toString()]
      )
    }

    for (const t of terms) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, term, clue, example_sentence, variants, distractors, cognitive_level, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
        [contentId, sourceId, source.subject, 'term_definition', t.term, t.clue, t.example_sentence, JSON.stringify(t.variants || []), JSON.stringify(t.distractors || []), t.cognitive_level]
      )
    }

    // 8. Update source status
    await client.query(
      `UPDATE sources SET status = 'ready' WHERE id = $1`,
      [sourceId]
    )
    
    await client.query('COMMIT')
    console.log(`Source ${sourceId} processing complete!`)
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

export default app
