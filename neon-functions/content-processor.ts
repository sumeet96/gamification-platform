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
// Same cross-boundary-import mechanism as questions-validate.mjs above -- esbuild follows these
// relative imports and inlines them at deploy time. Increment 5 of the "one upload -> all six game
// tiles" plan: POST /boards reuses the pure crossword/Connections authoring modules the CLI scripts
// already exercise, rather than reimplementing placement/proposal logic in this file.
import {
  buildPlacementPlan, autoResolveCollisions, assignOrdinals, mintClues, boardRowsFor,
} from '../scripts/lib/crossword-author.mjs'
import {
  buildProposalPrompt, PROPOSAL_SCHEMA, validateProposedGroup, computeDraftGroupId,
} from '../scripts/lib/connections-propose.mjs'
// createClient only -- NOT loadEnv. loadEnv() reads .env.local off disk via a CLI-relative path;
// this function's environment comes entirely from neon.ts's declared env block (GEMINI_API_KEY,
// GEMINI_MODEL, CONTENTPROCESSOR_TOKEN) plus the platform-injected DATABASE_URL/AWS_* vars. No
// module under scripts/lib/ may call loadEnv() at import time -- only CLI entrypoints do -- and
// createClient itself only ever reads process.env directly, never touches fs.
import { createClient } from '../scripts/lib/llm-client.mjs'

// The one shape a `page` value must have to reach the DB or the validator: a positive integer
// that fits Postgres `int4`. Gemini is prompted for a page number but nothing enforces its type,
// so it can come back as a numeric string, a non-numeric string, a float, zero, negative, or
// absurdly large -- `Number.isInteger` alone admits 0/negatives and lets an out-of-range value
// (e.g. 1e12) reach the `page int` column, where Postgres throws 22003 and rolls back the whole
// batch. Returns `undefined` for anything not usable so the caller can drop the key/fall back to
// NULL rather than pass a bad value through.
function normalizePage(value: unknown): number | undefined {
  let n: number
  if (typeof value === 'number') {
    n = value
  } else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    n = Number(value.trim())
  } else {
    return undefined
  }
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : undefined
}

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
  // c.req.url is this request's own full URL -- passed through so processSource can derive the
  // self-trigger URL for POST /boards without a new env var (the function does not reliably know
  // CONTENTPROCESSOR_URL; see upload-actions.ts's own CONTENTPROCESSOR_URL fallback for why that
  // variable is not a dependable source here either).
  processSource(sourceId, c.req.url).catch(async (err) => {
    console.error('Background processing failed for source:', sourceId, err)
    try {
      await pool.query(`UPDATE sources SET status = 'failed' WHERE id = $1`, [sourceId])
    } catch (dbErr) {
      console.error('Failed to update source status:', dbErr)
    }
  })

  return c.json({ success: true, message: 'Processing started in background' })
})

// --- POST /boards: increment 5's second route -- builds the crossword board and Connections draft
// groups for a source. Same Bearer auth as /process. Self-triggered by processSource below after
// its content transaction commits, and independently callable (the UI's "Rebuild games" action,
// increment 6) since a dropped request/cold start/scale-to-zero mid-run has no other retry path in
// a repo with no queue, no cron, and no waitUntil.
app.post('/boards', async (c) => {
  const expected = process.env.CONTENTPROCESSOR_TOKEN || ''
  const auth = c.req.header('authorization')
  if (expected.length === 0 || auth !== `Bearer ${expected}`) {
    return c.json({ error: 'Unauthorized' }, 401)
  }

  const { sourceId, stage } = await c.req.json<{ sourceId: string; stage?: 'crossword' | 'connections' | 'both' }>()
  if (!sourceId) return c.json({ error: 'sourceId required' }, 400)
  const resolvedStage: 'crossword' | 'connections' | 'both' = stage ?? 'both'
  if (!['crossword', 'connections', 'both'].includes(resolvedStage)) {
    return c.json({ error: 'stage must be "crossword", "connections", or "both"' }, 400)
  }

  // The lock. games_lease_id is a fresh random token this worker holds -- every subsequent write in
  // buildBoards carries `and games_lease_id = $leaseId`, so a stalled worker that finishes late after
  // the 15-minute staleness window let a newer run claim the row cannot clobber that newer run's
  // status. games_built_at is stamped on entry to 'building' (not only on success), because the
  // UI's 10-minute stall detection (lib/instructor/upload-status.ts's deriveGamesState) measures
  // elapsed time from it.
  const leaseId = randomBytes(16).toString('hex')
  const claim = await pool.query(
    `update sources
        set games_status = 'building', games_built_at = now(), games_lease_id = $2
      where id = $1
        and (games_status is distinct from 'building'
             or games_built_at is null
             or games_built_at < now() - interval '15 minutes')`,
    [sourceId, leaseId]
  )
  // LOW (:140): pg types rowCount as `number | null` -- `=== 0` is false when it's null, which
  // would fall through into starting a build without the lock ever actually being held.
  if ((claim.rowCount ?? 0) === 0) {
    return c.json({ error: 'Board building already in progress for this source' }, 409)
  }

  // Un-awaited, same fire-and-forget shape as /process above.
  buildBoards(sourceId, leaseId, resolvedStage).catch(async (err) => {
    console.error('Background board building failed for source:', sourceId, err)
    try {
      await pool.query(
        `update sources set games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $3::text)
          where id = $1 and games_lease_id = $2`,
        [sourceId, leaseId, String((err as Error)?.message ?? err)]
      )
    } catch (dbErr) {
      console.error('Failed to record board-building failure:', dbErr)
    }
  })

  return c.json({ success: true, message: 'Board building started in background' })
})

async function processSource(sourceId: string, requestUrl: string) {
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
    For each question, also report:
    - "page": the single page/slide number the question is drawn from.
    - "source_excerpt": the words on that page, transcribed verbatim, including words inside images.
    These two fields are stored as metadata only, for grounding later pipeline stages -- they are
    never shown to the student, so they must NOT change how you write the question text.
    Output as JSON array matching this schema:
    [
      {
        "topic": "The general topic",
        "difficulty": 3,
        "prompt": "The question text",
        "options": ["Option A", "Option B", "Option C", "Option D"],
        "answer": 0,
        "why_this_difficulty": "Why this is a 3",
        "page": 4,
        "source_excerpt": "The words on that page, transcribed verbatim"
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

Each item must stand alone: the student answering it will not have the deck in front of them, so
the term, clue, and example_sentence must never refer to the slide, deck, document, presentation,
chart, or figure it came from.

Each item you write feeds FOUR different games at once: a crossword clue, a match-the-following pairing, a fill-in-the-blanks sentence, and a Wordle hint. For each concept:
- "term": copy verbatim from the list above.
- "clue": a definition or description of the term. It must NOT contain the term itself, or any obvious variant of it.
- "example_sentence": a sentence from or faithful to the source material that CONTAINS the term verbatim.
- "variants": other acceptable answers for the term — abbreviations, plurals, common alternate spellings. Empty array if none.
- "distractors": exactly 3 wrong-answer options. Each must be plausible but WRONG — a near miss, never a synonym of the term. Where the term has a natural head noun, SHARE it across the distractor set rather than avoiding it. Never reuse the term itself as a distractor.
- "cognitive_level": "recall", "apply", "discriminate", "deduce", or "transfer".
- "page": the single page/slide number this concept and item are drawn from.
- "source_excerpt": the words on that page, transcribed verbatim, including words inside images.

The page and source_excerpt fields above are metadata only, for grounding later pipeline stages —
they are never shown to the student, so they must NOT change how you write the term, clue, or
example_sentence.

Output as JSON array matching this schema:
[
  {
    "term": "string",
    "clue": "string",
    "example_sentence": "string",
    "variants": ["string"],
    "distractors": ["string", "string", "string"],
    "cognitive_level": "string",
    "page": 4,
    "source_excerpt": "string"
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

  // 6a. Normalise `page` BEFORE validateQuestions sees it. questions-validate.mjs's provenance
  // check runs as soon as a `page` key exists at all, regardless of whether the value it holds is
  // usable -- so a numeric string ("4"), a non-numeric string ("Slide 4"), a float, zero, negative,
  // or an out-of-range number would otherwise reject the whole item. Coercing a usable numeric
  // string to a number and deleting anything else means the validator only ever sees a valid page
  // or no page at all -- the one shape it tolerates -- so a malformed page degrades the item to
  // NULL provenance instead of dropping it from the batch.
  for (const q of questions) {
    if (q && typeof q === 'object' && 'page' in q) {
      const normalized = normalizePage((q as any).page)
      if (normalized === undefined) delete (q as any).page
      else (q as any).page = normalized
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

    // Provenance (page, source_excerpt) is what lets the crossword clue minter ground a clue in
    // source text and the difficulty calibrator run at all -- both skip items with no
    // source_excerpt (docs/architecture/generator-spec.md). The model is prompted for both above,
    // but this path has no structured-output schema enforcing the shape (unlike
    // scripts/generate-questions.mjs's generateJSON), so a missing or malformed value falls back to
    // NULL rather than fail the item. That fallback is not unconditional, though: `page` is
    // re-normalised here (on top of the pre-validation pass above) with the same range check --
    // `Number.isInteger` alone would admit 0/negatives and let a value too large for `page int`
    // reach Postgres, which throws 22003 and rolls back this entire batch (MCQs and terms both) via
    // the catch below. A single malformed item degrades to NULL provenance; it does not take the
    // batch down.
    for (const q of validQuestions) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      const page = normalizePage(q.page) ?? null
      const sourceExcerpt = typeof q.source_excerpt === 'string' && q.source_excerpt.trim() ? q.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, stem, options, answer, page, source_excerpt, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())`,
        [contentId, sourceId, source.subject, 'mcq', q.prompt, JSON.stringify(q.options), q.answer.toString(), page, sourceExcerpt]
      )
    }

    for (const t of terms) {
      const contentId = 'itm_' + randomBytes(8).toString('hex')
      const page = normalizePage(t.page) ?? null
      const sourceExcerpt = typeof t.source_excerpt === 'string' && t.source_excerpt.trim() ? t.source_excerpt : null
      await client.query(
        `INSERT INTO content_items (id, source_id, subject, kind, term, clue, example_sentence, variants, distractors, cognitive_level, page, source_excerpt, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
        [contentId, sourceId, source.subject, 'term_definition', t.term, t.clue, t.example_sentence, JSON.stringify(t.variants || []), JSON.stringify(t.distractors || []), t.cognitive_level, page, sourceExcerpt]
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

  // 9. Self-trigger POST /boards now that the content transaction has committed. This whole block
  // must never throw back into processSource's own promise -- the /process route's .catch() marks
  // sources.status = 'failed' on any throw from here, and a board-building trigger failure must
  // never make a successful content generation look failed (same posture as
  // upload-actions.ts:95-99's swallowed pipeline-trigger error). games_status is set to 'pending'
  // before firing so the UI has something to show even if the fetch itself never lands.
  //
  // Review fixes (HIGH 1 / MED, uncommitted pass): a bare 'pending' write with no res.ok check and
  // only a network-error .catch() left the row stuck at 'pending' forever on a 401/409/500 response
  // or a dead process -- never stalled (deriveGamesState only watched 'building'), never terminal.
  // The fetch is now awaited (processSource itself already runs unawaited from the /process route,
  // so this does not block the HTTP response) so a non-ok response can be recorded explicitly.
  try {
    // HIGH 1(a): stamp games_built_at with the 'pending' write so deriveGamesState (fixed below)
    // has a start time to measure staleness from even if the self-trigger fetch never resolves.
    // MED (:455): guard with `is distinct from 'building'` so this can never clobber a worker that
    // has already claimed the row -- that guard is what /boards' own claim UPDATE relies on to
    // refuse a second builder; without it here, a retried /process could reset 'building' back to
    // 'pending' mid-run and let two builders race on the same source.
    await pool.query(
      `UPDATE sources SET games_status = 'pending', games_built_at = now()
        WHERE id = $1 AND games_status IS DISTINCT FROM 'building'`,
      [sourceId]
    )
    const boardsUrl = new URL(requestUrl)
    boardsUrl.pathname = boardsUrl.pathname.replace(/\/process$/, '/boards')
    // MED (:456-457): TLS most likely terminates upstream of this process, so requestUrl's scheme
    // can read as http:// even though the real inbound request was https://. A same-origin
    // http->https redirect would follow, and undici strips the Authorization header on any origin
    // change (scheme included) -- turning the self-trigger into a silent 401. Force https except
    // for local dev, where there is no TLS terminator and therefore no redirect to strip it.
    if (boardsUrl.hostname !== 'localhost' && boardsUrl.hostname !== '127.0.0.1') {
      boardsUrl.protocol = 'https:'
    }
    const selfTriggerRes = await fetch(boardsUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.CONTENTPROCESSOR_TOKEN || ''}`,
      },
      body: JSON.stringify({ sourceId }),
    })
    // HIGH 1(c): a non-2xx response previously fell through silently -- only a network-level
    // rejection was ever caught. Record it explicitly so the row carries a diagnostic instead of
    // sitting at 'pending' forever with nothing to look at.
    if (!selfTriggerRes.ok) {
      console.error(`Self-trigger POST /boards returned ${selfTriggerRes.status} for source:`, sourceId)
      await pool.query(
        `UPDATE sources SET games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $2::text)
          WHERE id = $1`,
        [sourceId, `self-trigger POST /boards responded ${selfTriggerRes.status}`]
      )
    }
  } catch (err) {
    console.error('Self-trigger POST /boards failed for source:', sourceId, err)
    try {
      await pool.query(
        `UPDATE sources SET games_status = 'failed', games_built_at = now(),
                games_report = jsonb_build_object('error', $2::text)
          WHERE id = $1`,
        [sourceId, String((err as Error)?.message ?? err)]
      )
    } catch (dbErr) {
      console.error('Failed to record self-trigger failure for source:', sourceId, dbErr)
    }
  }
}

// ============================================================================================
// POST /boards implementation -- increment 5 ("Orchestration" / "Crossword" / "Connections" in
// docs/../i-want-all-the-quizzical-quill.md). buildBoards is exported so a throwaway dry-run
// script can import it directly to prove this module's import graph resolves and bundles without
// needing a deployed function -- see spike-data/ for that script.
// ============================================================================================

type StageReport = { ok: boolean; report: Record<string, unknown> }

/**
 * Runs whichever stage(s) `stage` selects, then writes the combined outcome to
 * sources.games_status/games_built_at/games_report -- guarded by `and games_lease_id = $leaseId`
 * so a superseded lease's write affects zero rows instead of clobbering a newer run.
 *
 * `leaseId` may be null in `dryRun` mode (see below), in which case NO status write happens at
 * all -- dry mode proves the read/compute path works without ever touching sources' games_* columns.
 */
export async function buildBoards(
  sourceId: string,
  leaseId: string | null,
  stage: 'crossword' | 'connections' | 'both',
  opts: { dryRun?: boolean } = {}
): Promise<{ gamesStatus: string; report: Record<string, unknown> }> {
  const dryRun = opts.dryRun ?? false
  console.log(`Starting board building for source: ${sourceId} (stage=${stage}${dryRun ? ', DRY RUN' : ''})`)

  const results: { crossword?: StageReport; connections?: StageReport } = {}

  if (stage === 'crossword' || stage === 'both') {
    try {
      results.crossword = await buildCrosswordStage(sourceId, leaseId, { dryRun })
    } catch (err) {
      results.crossword = { ok: false, report: { status: 'failed', error: String((err as Error)?.message ?? err) } }
    }
  }
  if (stage === 'connections' || stage === 'both') {
    try {
      results.connections = await buildConnectionsStage(sourceId, leaseId, { dryRun })
    } catch (err) {
      results.connections = { ok: false, report: { status: 'failed', error: String((err as Error)?.message ?? err) } }
    }
  }

  // MED (:501-503): 'ready' must mean the crossword board committed -- Connections only ever
  // proposes DRAFT groups (buildConnectionsStage below); turning them into a playable board is a
  // separate human selection step the review queue performs, so a successful Connections stage must
  // never be sufficient for 'ready' on its own. A `stage: 'connections'` run in particular used to
  // report 'ready' whenever its one attempted stage succeeded, even though the crossword (the only
  // stage that can make the tile playable) was never touched this run -- that is the exact bug the
  // review flagged: a healthy-looking run while the Connections tile still 409s for students.
  // Everything else (crossword-only runs, and `both` runs where crossword fails) keeps its prior
  // ready/partial/failed mapping unchanged.
  const crosswordAttempted = stage === 'crossword' || stage === 'both'
  const connectionsAttempted = stage === 'connections' || stage === 'both'
  const crosswordCommitted = results.crossword?.ok === true
  const connectionsOk = results.connections?.ok === true
  const gamesStatus: 'ready' | 'partial' | 'failed' =
    !crosswordAttempted
      ? (connectionsOk ? 'partial' : 'failed')
      : crosswordCommitted && (!connectionsAttempted || connectionsOk)
        ? 'ready'
        : crosswordCommitted || connectionsOk
          ? 'partial'
          : 'failed'

  const report = {
    stage,
    crossword: results.crossword?.report ?? null,
    connections: results.connections?.report ?? null,
  }

  if (!dryRun && leaseId) {
    const write = await pool.query(
      `update sources set games_status = $3, games_built_at = now(), games_report = $4
        where id = $1 and games_lease_id = $2`,
      [sourceId, leaseId, gamesStatus, JSON.stringify(report)]
    )
    // LOW (:519): same rowCount-null hazard as the claim check above.
    if ((write.rowCount ?? 0) === 0) {
      console.warn(`Board building for ${sourceId} finished (${gamesStatus}) but lease ${leaseId} was superseded -- status write skipped.`)
    }
  }

  console.log(`Board building for ${sourceId} complete: ${gamesStatus}`)
  return { gamesStatus, report }
}

/** Kept cells -> owning-entry-ordinals, expanded along each entry's fragment, so a "zero crossings"
 *  count (an entry sharing no cell with any other kept entry) can be reported without re-deriving
 *  placement geometry -- purely a report metric, never used to decide what gets written. */
function countZeroCrossingEntries(entries: { fragment: string; x: number; y: number; direction: string; ordinal: number }[]): number {
  const owners = new Map<string, Set<number>>()
  for (const e of entries) {
    for (let i = 0; i < e.fragment.length; i++) {
      const cx = e.direction === 'H' ? e.x + i : e.x
      const cy = e.direction === 'H' ? e.y : e.y + i
      const key = `${cx},${cy}`
      if (!owners.has(key)) owners.set(key, new Set())
      owners.get(key)!.add(e.ordinal)
    }
  }
  let zeroCrossings = 0
  for (const e of entries) {
    let crosses = false
    for (let i = 0; i < e.fragment.length; i++) {
      const cx = e.direction === 'H' ? e.x + i : e.x
      const cy = e.direction === 'H' ? e.y : e.y + i
      if ((owners.get(`${cx},${cy}`)?.size ?? 0) > 1) { crosses = true; break }
    }
    if (!crosses) zeroCrossings++
  }
  return zeroCrossings
}

/**
 * HIGH 2 fix: the top-level claim in POST /boards guards `sources.games_status` only at the START
 * of a run. A worker doing 28 sequential mint calls under Gemini rate limits can still be mid-run
 * past the 15-minute staleness window that lets a retry take a new lease -- at that point a second
 * worker can claim the row and commit a live board while the first worker is still writing. Without
 * re-checking the lease immediately before a board commit, the slow worker's later commit would
 * retire the fresh worker's board/groups and install its own stale ones, all while games_report
 * (written after buildCrosswordStage/buildConnectionsStage return) describes the fresh worker's run.
 * Called as the first statement inside each commit transaction, right after BEGIN. `leaseId == null`
 * (the `dryRun` caller in spike-data/dry-run-boards.mjs) always passes -- dry mode never reaches a
 * commit path, so there is nothing to protect there.
 */
async function leaseStillHeld(dbClient: import('pg').PoolClient, sourceId: string, leaseId: string | null): Promise<boolean> {
  if (leaseId == null) return true
  const { rowCount } = await dbClient.query(`select 1 from sources where id = $1 and games_lease_id = $2`, [sourceId, leaseId])
  return (rowCount ?? 0) > 0
}

async function buildCrosswordStage(sourceId: string, leaseId: string | null, opts: { dryRun?: boolean } = {}): Promise<StageReport> {
  const dryRun = opts.dryRun ?? false

  // Mirrors scripts/author-crossword-boards.mjs:108-113's live query exactly.
  const { rows } = await pool.query(
    `select id, term, clue, page, subject
       from content_items
      where kind = 'term_definition' and retired_at is null and source_id = $1
      order by id`,
    [sourceId]
  )
  if (rows.length === 0) {
    return { ok: false, report: { status: 'failed', reason: 'no live term_definition rows for this source' } }
  }
  const subject = rows[0].subject
  for (const r of rows) {
    if (r.subject !== subject) {
      return { ok: false, report: { status: 'failed', reason: `content_items rows for source ${sourceId} span more than one subject` } }
    }
  }
  const rowsById = new Map<string, any>(rows.map((r: any) => [r.id, r]))

  // Typed `any` here: buildPlacementPlan's JSDoc return shape (crossword-author.mjs) types
  // resolvedEntries/collisions/excluded as `object[]`, which is accurate for the pure module's own
  // callers but too loose for property access on the decorated entries this function reads below --
  // same cast-for-property-access posture content-processor.ts already takes on generated
  // questions/terms/concepts throughout this file.
  let plan: any
  try {
    plan = buildPlacementPlan({ rows, log: dryRun ? console.log : () => {} })
  } catch (err) {
    return { ok: false, report: { status: 'failed', reason: `buildPlacementPlan: ${(err as Error).message}` } }
  }

  // Headless -- there is no human to hand an unresolved collision to, so this ALWAYS auto-resolves
  // (unlike the CLI, where --auto-resolve is opt-in and default off). See DECISIONS.md 17 Aug 2026.
  autoResolveCollisions(plan, { log: () => {} })
  assignOrdinals(plan.resolvedEntries)

  const totalResolved = plan.resolvedEntries.length

  if (dryRun) {
    // Dry mode stops here, deliberately -- it exists to prove the read/pure-compute path (DB query,
    // buildPlacementPlan, autoResolveCollisions, assignOrdinals) and the module graph resolve and
    // bundle, WITHOUT spending a model call or touching the database. mintClues and the commit below
    // are the only steps this skips.
    return {
      ok: totalResolved >= 6,
      report: { status: 'dry-run', subject, resolvedEntries: totalResolved, collisions: plan.collisions.length, excluded: plan.excluded.length },
    }
  }

  const client = createClient('gemini', { model: process.env.GEMINI_MODEL })
  await mintClues({
    entries: plan.resolvedEntries,
    rowsById,
    rowFragsById: plan.rowFragsById,
    generateJSON: (args: any) => client.generateJSON(args),
    reviewedEntryByItemId: new Map(),
    log: () => {},
  })

  // Relaxed headless commit gate: the CLI refuses the WHOLE run over one bad clue because a human is
  // about to fix it; headless there is nobody, so a not-ok entry is dropped to `excluded` instead
  // (reason 'clue-mint-failed') and the remainder commits if at least 6 entries survive.
  const kept: typeof plan.resolvedEntries = []
  for (const e of plan.resolvedEntries) {
    if (e.clueStatus === 'ok') {
      kept.push(e)
    } else {
      plan.excluded.push({
        contentItemId: e.contentItemId, term: e.term, fragment: e.fragment, x: e.x, y: e.y, direction: e.direction,
        reason: 'clue-mint-failed',
        detail: `clueStatus was "${e.clueStatus}" (${e.clueReason}) -- headless run, no human to fix it, so dropped rather than blocking the whole board.`,
      })
    }
  }

  const excludedByReason: Record<string, number> = {}
  for (const ex of plan.excluded) excludedByReason[ex.reason] = (excludedByReason[ex.reason] ?? 0) + 1

  if (kept.length < 6) {
    return {
      ok: false,
      report: {
        status: 'failed', reason: `only ${kept.length} entr(y/ies) survived clue-minting, need >= 6`,
        totalResolved, kept: kept.length, excludedByReason,
      },
    }
  }

  const zeroCrossingCount = countZeroCrossingEntries(kept)
  const { board, entries: boardEntries } = boardRowsFor({
    sourceId, subject, width: plan.width, height: plan.height, resolvedEntries: kept,
  })
  const boardId: string = board.id

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    // HIGH 2: re-check the lease immediately -- see leaseStillHeld's doc comment above.
    if (!(await leaseStillHeld(dbClient, sourceId, leaseId))) {
      await dbClient.query('ROLLBACK')
      return { ok: false, report: { status: 'failed', reason: 'lease superseded before commit -- a newer worker claimed this source' } }
    }
    // Never update an existing board in place (boardId is item-set-derived, not layout-derived --
    // see the plan's "Board rewrites must not rebind positions in place"). If this exact item set
    // already has a row, leave its positions alone rather than risk rebinding cells that events may
    // already reference.
    const existing = await dbClient.query(`select id, retired_at from crossword_boards where id = $1`, [boardId])
    if (existing.rows.length > 0 && existing.rows[0].retired_at === null) {
      await dbClient.query('COMMIT')
      return {
        ok: true,
        report: {
          status: 'unchanged', boardId, totalResolved, kept: kept.length, excludedByReason, zeroCrossingCount,
          width: plan.width, height: plan.height,
        },
      }
    }
    if (existing.rows.length > 0 && existing.rows[0].retired_at !== null) {
      // MED (:673-682): the same item set recomputed to a board that is retired, not live. Treating
      // that as 'unchanged' (the old behaviour) reported ok:true / games_status='ready' while
      // nothing was written and a WRONG board stayed live for students. Un-retire this row instead,
      // and retire whatever else is currently live for the source (mirrors the "item set changed"
      // branch below, minus the insert since the row already exists).
      await dbClient.query(
        `update crossword_boards set retired_at = now(), retired_reason = 'superseded'
          where source_id = $1 and retired_at is null and id <> $2`,
        [sourceId, boardId]
      )
      await dbClient.query(
        `update crossword_boards set retired_at = null, retired_reason = null where id = $1`,
        [boardId]
      )
      await dbClient.query('COMMIT')
      return {
        ok: true,
        report: {
          status: 'restored', boardId, totalResolved, kept: kept.length, excludedByReason, zeroCrossingCount,
          width: plan.width, height: plan.height,
        },
      }
    }
    // LOW (:633-644): a transient mint failure can produce fewer entries than a previous successful
    // run (e.g. one 429 -> 9 entries instead of 10), which lands on a DIFFERENT boardId (item set
    // changed) rather than the 'unchanged'/'restored' branches above. Before retiring whatever is
    // currently live, check whether it already has materially more entries than this run kept -- if
    // so, keep it rather than downgrade the board students already see.
    const liveExisting = await dbClient.query(
      `select cb.id, count(ce.*)::int as entry_count
         from crossword_boards cb
         left join crossword_entries ce on ce.board_id = cb.id
        where cb.source_id = $1 and cb.retired_at is null
        group by cb.id`,
      [sourceId]
    )
    if (liveExisting.rows.length > 0 && liveExisting.rows[0].entry_count > kept.length) {
      await dbClient.query('ROLLBACK')
      return {
        ok: true,
        report: {
          status: 'kept-existing-better',
          existingBoardId: liveExisting.rows[0].id, existingEntryCount: liveExisting.rows[0].entry_count,
          attemptedBoardId: boardId, attemptedEntryCount: kept.length, totalResolved, excludedByReason,
        },
      }
    }
    // Item set changed -> boardId changed -> retire whichever board was previously live for this
    // source (never the same row we're about to insert, since we just proved it doesn't exist yet).
    await dbClient.query(
      `update crossword_boards set retired_at = now(), retired_reason = 'superseded'
        where source_id = $1 and retired_at is null`,
      [sourceId]
    )
    await dbClient.query(
      `insert into crossword_boards (id, subject, source_id, width, height) values ($1, $2, $3, $4, $5)`,
      [board.id, board.subject, board.sourceId, board.width, board.height]
    )
    for (const e of boardEntries) {
      await dbClient.query(
        `insert into crossword_entries (board_id, content_item_id, fragment, x, y, direction, ordinal, clue)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [boardId, e.contentItemId, e.fragment, e.x, e.y, e.direction, e.ordinal, e.clue]
      )
    }
    await dbClient.query('COMMIT')
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }

  return {
    ok: true,
    report: {
      status: 'committed', boardId, totalResolved, kept: kept.length, excludedByReason, zeroCrossingCount,
      width: plan.width, height: plan.height,
    },
  }
}

function classifyRejectionProblem(p: string): string {
  if (/is not a valid index/.test(p)) return 'invalid-index'
  if (/expected exactly 4/.test(p)) return 'not-four-distinct-members'
  if (/whole-word substring/.test(p)) return 'not-mutually-exclusive'
  if (/appears in ".*"'s clue/.test(p)) return 'parent-child-in-clue'
  if (/normalise to the same term key/.test(p)) return 'near-duplicate'
  if (/expected at most 6/.test(p)) return 'label-too-long'
  if (/is itself one of the group's member terms/.test(p)) return 'label-repeats-member'
  if (/has no label/.test(p)) return 'no-label'
  if (/relation_type/.test(p)) return 'bad-relation-type'
  if (/"member_indices" is not an array/.test(p)) return 'malformed-member-indices'
  return 'other'
}

async function buildConnectionsStage(sourceId: string, leaseId: string | null, opts: { dryRun?: boolean } = {}): Promise<StageReport> {
  const dryRun = opts.dryRun ?? false

  const { rows: sourceRows } = await pool.query(`select subject, course_id from sources where id = $1`, [sourceId])
  if (sourceRows.length === 0) {
    return { ok: false, report: { status: 'failed', reason: `source ${sourceId} not found` } }
  }
  const subject: string = sourceRows[0].subject
  const courseId: string | null = sourceRows[0].course_id

  // Course-scoped, not source-scoped -- mirrors scripts/propose-connections-groups.mjs:78-101
  // exactly, including the null-course_id fallback to `subject` for CLI-authored rows (db/027).
  const { rows: candidateRows } = courseId != null
    ? await pool.query(
        `select ci.id, ci.term, ci.clue
           from content_items ci
           join sources s on s.id = ci.source_id
          where ci.kind = 'term_definition'
            and ci.retired_at is null
            and ci.term is not null and trim(ci.term) <> ''
            and ci.clue is not null and trim(ci.clue) <> ''
            and ci.recipe is distinct from 'connections-tile-v1'
            and (s.course_id = $1 or (s.course_id is null and ci.subject = $2))
          order by ci.id`,
        [courseId, subject]
      )
    : await pool.query(
        `select id, term, clue
           from content_items
          where kind = 'term_definition'
            and retired_at is null
            and term is not null and trim(term) <> ''
            and clue is not null and trim(clue) <> ''
            and recipe is distinct from 'connections-tile-v1'
            and subject = $1
          order by id`,
        [subject]
      )

  // Exclude terms that resolve to more than one live row -- mirrors propose-connections-groups.mjs's
  // ambiguous-key exclusion exactly (a tile that can't resolve to exactly one row is unusable).
  const keyCounts = new Map<string, number>()
  for (const r of candidateRows) {
    const key = r.term.trim().toLowerCase()
    keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1)
  }
  const ambiguousKeys = new Set([...keyCounts].filter(([, c]) => c > 1).map(([k]) => k))
  const usableRows = candidateRows.filter((r: any) => !ambiguousKeys.has(r.term.trim().toLowerCase()))

  if (usableRows.length < 4) {
    return {
      ok: false,
      report: { status: 'failed', reason: `only ${usableRows.length} usable candidate term(s), need >= 4`, candidateCount: candidateRows.length, ambiguousExcludedCount: candidateRows.length - usableRows.length },
    }
  }

  const terms = usableRows.map((r: any, index: number) => ({ index, term: r.term, clue: r.clue }))
  const termsByIndex = new Map(terms.map((t) => [t.index, t]))
  const idByIndex = new Map(usableRows.map((r: any, index: number) => [index, r.id]))

  if (dryRun) {
    // Dry mode stops here -- proves the DB reads and the pure candidate-screening logic (ambiguity
    // exclusion) work and that the module graph resolves/bundles, without a model call or a write.
    return {
      ok: usableRows.length >= 4,
      report: { status: 'dry-run', subject, candidateCount: candidateRows.length, ambiguousExcludedCount: candidateRows.length - usableRows.length, usableCount: usableRows.length },
    }
  }

  const client = createClient('gemini', { model: process.env.GEMINI_MODEL })
  const prompt = buildProposalPrompt({ subject, terms })
  const { data } = await client.generateJSON({ ref: null, prompt, schema: PROPOSAL_SCHEMA })
  const proposedGroups: any[] = data.groups ?? []

  const surviving: { groupId: string; label: string; sortedContentItemIds: string[] }[] = []
  const rejectedByReason: Record<string, number> = {}
  for (const g of proposedGroups) {
    const problems = validateProposedGroup(g, termsByIndex)
    if (problems.length) {
      for (const p of problems) rejectedByReason[classifyRejectionProblem(p)] = (rejectedByReason[classifyRejectionProblem(p)] ?? 0) + 1
      continue
    }
    const memberContentItemIds = g.member_indices.map((i: number) => idByIndex.get(i))
    const sortedContentItemIds = [...memberContentItemIds].sort()
    surviving.push({ groupId: computeDraftGroupId(subject, sortedContentItemIds), label: g.label, sortedContentItemIds })
  }

  if (surviving.length === 0) {
    return {
      ok: false,
      report: { status: 'no-groups', proposed: proposedGroups.length, passed: 0, rejectedByReason },
    }
  }

  const dbClient = await pool.connect()
  try {
    await dbClient.query('BEGIN')
    // HIGH 2: re-check the lease immediately -- see leaseStillHeld's doc comment above
    // buildCrosswordStage. Same race: a slow worker can still be writing after a retry has taken a
    // new lease.
    if (!(await leaseStillHeld(dbClient, sourceId, leaseId))) {
      await dbClient.query('ROLLBACK')
      return { ok: false, report: { status: 'failed', reason: 'lease superseded before commit -- a newer worker claimed this source' } }
    }
    for (const s of surviving) {
      // MED (:832): members are safe on conflict (the id hashes the sorted member ids), but the
      // label is not -- Connections is course-scoped, so every re-upload re-proposes the same term
      // set and can overwrite the label. If this group is already attached to a board students
      // played, the revealed category text would change under already-logged events. Guard the
      // update so it only ever touches a group that is still a live, unattached draft; a group
      // that's retired or already on a board keeps whatever label it shipped with.
      await dbClient.query(
        `insert into connection_groups (id, subject, label) values ($1, $2, $3)
         on conflict (id) do update set label = excluded.label
           where connection_groups.retired_at is null
             and not exists (
               select 1 from connection_board_groups bg where bg.group_id = connection_groups.id
             )`,
        [s.groupId, subject, s.label]
      )
      for (let ordinal = 0; ordinal < s.sortedContentItemIds.length; ordinal++) {
        await dbClient.query(
          `insert into connection_group_members (group_id, content_item_id, ordinal)
           values ($1, $2, $3)
           on conflict (group_id, ordinal) do update set content_item_id = excluded.content_item_id`,
          [s.groupId, s.sortedContentItemIds[ordinal], ordinal]
        )
      }
    }
    await dbClient.query('COMMIT')
  } catch (err) {
    await dbClient.query('ROLLBACK')
    throw err
  } finally {
    dbClient.release()
  }

  return {
    ok: true,
    report: {
      // MED (:501-503): `drafted` names explicitly what this stage produces -- DRAFT groups, not a
      // playable board -- so games_report and any UI reading it (getGamesMessage in
      // lib/instructor/upload-status.ts) can say so without implying Connections is ready to play.
      status: 'committed', proposed: proposedGroups.length, passed: surviving.length, drafted: surviving.length,
      rejectedByReason, groupIds: surviving.map((s) => s.groupId),
    },
  }
}

export default app
