#!/usr/bin/env node
// Backfills `content_items.page` / `content_items.source_excerpt` for rows the PDF upload
// pipeline (neon-functions/content-processor.ts) already created but never wrote provenance for.
// This is why crossword clue minting is blocked today: scripts/lib/terms-validate.mjs:249
// (checkProvenance) requires `page` to be a positive integer, and scripts/calibrate-difficulty.mjs:116
// requires a non-empty trimmed `source_excerpt`.
//
// This script MINTS NOTHING NEW. It never regenerates a question, never creates or retires a
// content_items row -- it only fills these two already-existing columns, and only where they are
// currently NULL, by asking a model to relocate each item inside its own source PDF.
//
// Modeled on scripts/author-crossword-boards.mjs / scripts/calibrate-difficulty.mjs: the same
// flag()/die() arg parsing, the same --dry-run-is-default / --commit-is-the-only-write-path split,
// the same "write the JSON review artifact unconditionally, before the write gate" convention, and
// the same scripts/lib/llm-client.mjs createClient() -- no hand-rolled model call.
//
// A "not found" is a first-class, expected outcome here, not a failure: the model is told
// explicitly to return null rather than guess, because a wrong excerpt is worse than a null one --
// author-crossword-boards.mjs confidently mints a clue from whatever provenance it is given, so a
// hallucinated excerpt would poison a clue silently. Every returned `page` is also revalidated
// locally against the source's real page count before it is even proposed as "accepted" -- the
// cheapest hallucination detector available, per the brief.
//
// Usage:
//   node scripts/backfill-provenance.mjs --source-id <id> [--provider openai|gemini] [--pdf path] [--limit 20] [--commit]
//   node scripts/backfill-provenance.mjs --all [--provider openai] [--limit 50] [--commit]
//
// --allow-ungated-pages (2026-08-18): a scanned/image-only source has 0 extractable characters, so
// it is skipped entirely today (see the MIN_EXTRACTABLE_TEXT_CHARS check below) -- its items get no
// `page`, and crossword clue-minting refuses any item without one. The model still reads the PDF
// multimodally regardless of local extraction, so a page-only, ceiling-gated proposal is still
// possible even when neither text-based gate (excerpt-in-source, page derivation) is. This flag
// opts a single named source into exactly that weaker path; see the flag's own comment below for
// the full contract. Never applies silently -- the flag must be passed, requires --source-id, and
// is refused with --all.

import { readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { neon } from '@neondatabase/serverless'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'
import { loadEnv, createClient } from './lib/llm-client.mjs'

loadEnv()

const USAGE = 'Usage: node scripts/backfill-provenance.mjs (--source-id <id> [--allow-ungated-pages] | --all [--course-id <id>]) ' +
  '[--provider openai|gemini] [--pdf path] [--limit n] [--from-artifact path] [--dry-run|--commit]'
const die = (msg) => { console.error(`${msg}\n${USAGE}`); process.exit(1) }
const flag = (name, fallback = null) => {
  const i = process.argv.indexOf(name)
  if (i === -1) return fallback
  const v = process.argv[i + 1]
  if (!v || v.startsWith('--')) die(`${name} needs a value.`)
  return v
}

const sourceIdArg = flag('--source-id')
const ALL = process.argv.includes('--all')
if (!sourceIdArg && !ALL) die('One of --source-id <id> or --all is required.')
if (sourceIdArg && ALL) die('--source-id and --all are mutually exclusive.')
const COMMIT = process.argv.includes('--commit')
const DRY_RUN_FLAG = process.argv.includes('--dry-run')
if (COMMIT && DRY_RUN_FLAG) die('--dry-run and --commit are mutually exclusive.')
const DRY_RUN = !COMMIT // dry-run is the default; --commit is the only way to write

const provider = flag('--provider', 'openai')
const pdfOverride = flag('--pdf')
if (pdfOverride && ALL) die('--pdf is a single local file override and only makes sense with --source-id, not --all.')
const limitFlag = flag('--limit')
const LIMIT = limitFlag != null ? Number(limitFlag) : null
if (LIMIT != null && (!Number.isInteger(LIMIT) || LIMIT < 1)) die('--limit must be a positive integer.')

// sources.course_id (db/027) scopes an upload to the course it was uploaded for. Harmless to leave
// unfiltered while the pilot has exactly one course, wrong the moment it has two -- --all without
// this would silently mix content across courses. Only meaningful with --all: --source-id already
// names one specific source, so a course filter on top of it is redundant, not composable.
const courseIdFlag = flag('--course-id')
if (courseIdFlag && !ALL) die('--course-id only makes sense with --all, not --source-id.')
const COURSE_ID = courseIdFlag != null ? Number(courseIdFlag) : null
if (COURSE_ID != null && (!Number.isInteger(COURSE_ID) || COURSE_ID < 1)) die('--course-id must be a positive integer.')

// --allow-ungated-pages opts ONE named source into page-only, ceiling-gated proposals when local
// text extraction fails (a scanned/image-only PDF -- see MIN_EXTRACTABLE_TEXT_CHARS below). This is
// a deliberate reduction in verification: no gate 1 (excerpt-in-source), no page derivation, every
// excerpt rejected unconditionally. Degrading it across every source at once via --all is exactly
// the accident to prevent, so it is refused there and requires --source-id, so exactly which source
// is being weakened is unambiguous on the command line -- never a blanket, never implicit.
const ALLOW_UNGATED_PAGES = process.argv.includes('--allow-ungated-pages')
if (ALLOW_UNGATED_PAGES && ALL) die('--allow-ungated-pages is refused with --all -- name the one source being weakened with --source-id.')
if (ALLOW_UNGATED_PAGES && !sourceIdArg) die('--allow-ungated-pages requires --source-id.')

// --from-artifact replays a previously-written review artifact verbatim instead of calling the
// model again: --commit under this mode commits exactly what a human reviewed, rather than a fresh
// sample (gpt-5-mini runs at temperature 1 -- a second call is a different draw, not a re-read).
// Only makes sense against the one source it was generated for.
const fromArtifactPath = flag('--from-artifact')
if (fromArtifactPath && ALL) die('--from-artifact replays one artifact against the one source it was generated for -- pass --source-id, not --all.')
if (fromArtifactPath && !sourceIdArg) die('--from-artifact requires --source-id, so the artifact can be checked against the source it was generated for.')
const REPLAY = fromArtifactPath != null

const DB = process.env.DATABASE_URL
if (!DB) die('Missing DATABASE_URL.')
const sql = neon(DB)

// Same client construction as neon-functions/content-processor.ts:19-27 -- region/endpoint/creds
// from env, forcePathStyle for the S3-compatible endpoint. lib/storage/s3.ts is TypeScript and
// this is a .mjs script, so it is not imported; this duplicates its four env vars instead of
// importing it, per the brief.
const s3 = new S3Client({
  region: process.env.AWS_REGION || 'us-east-2',
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
  },
})

// Same bucket + key convention as neon-functions/content-processor.ts:82,87.
async function fetchPdfFromS3(subject, sourceId) {
  const key = `${subject}/${sourceId}.pdf`
  const res = await s3.send(new GetObjectCommand({ Bucket: 'lectures', Key: key }))
  const chunks = []
  for await (const chunk of res.Body) chunks.push(chunk)
  return Buffer.concat(chunks)
}

const client = createClient(provider)

// A batch size, not a per-item call -- "batch them" per the brief. No sibling script sizes an
// item-count batch (author-crossword-boards.mjs batches by page-window instead), so this is a
// fresh choice: large enough to amortise the call, small enough that one batch's JSON response
// stays easy to eyeball if a run needs debugging.
const BATCH_SIZE = 15

const labelFor = (item) => (item.kind === 'mcq' ? item.stem : item.term) ?? '(no label)'

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'page', 'source_excerpt'],
        properties: {
          id: { type: 'string' },
          page: { type: ['integer', 'null'] },
          source_excerpt: { type: ['string', 'null'] },
        },
      },
    },
  },
}

const batchPromptFor = (batch) => `You are locating EXISTING study items inside their own source lecture-slide PDF -- one page and one verbatim source sentence per item. This is NOT a generation task: every item below already exists: you are only finding WHERE in this PDF it comes from.

For each item, find:
- "page": the single page in this PDF where the material for this item appears.
- "source_excerpt": a VERBATIM sentence or clause copied exactly from that page's text -- word for word, not paraphrased, not summarized -- that grounds this item.

If you cannot confidently locate an item in this PDF, return "page": null and "source_excerpt": null for it. Returning null is the CORRECT and expected answer when you are not sure -- do NOT guess a page or invent an excerpt just to fill the fields. A wrong excerpt is worse than an honest "not found".

Items (echo the "id" field back EXACTLY as given, character for character):
${batch.map((it) => `- id: "${it.id}"\n  ${it.kind === 'mcq' ? 'question stem' : 'term'}: "${labelFor(it)}"`).join('\n')}

Return exactly one result per item above, each carrying its own "id" copied verbatim from the list.`

// `page` and `source_excerpt` are gated independently now (2026-08-17 revision): the only crossword
// blocker is checkProvenance (scripts/lib/terms-validate.mjs:249-254), which needs `page` alone --
// author-crossword-boards.mjs:97-101 never even selects source_excerpt. calibrate-difficulty.mjs:116
// is the only consumer of source_excerpt. A failed excerpt gate must not suppress a valid page, and
// vice versa, so each item carries its own pageStatus/excerptStatus/reason instead of one shared
// status. `pageSource` records whether the accepted page came from the model's claim or was derived
// from the excerpt's match position (see derivePageForExcerpt below); `pageAgreement` is true/false
// when both a model claim and a derived page exist to compare, null when there is nothing to compare.
function proposalFor(item, {
  proposedPage, pageStatus, pageReason, pageDetail = null, pageSource = null,
  modelPage = null, derivedPage = null, pageAgreement = null,
  proposedExcerpt, excerptStatus, excerptReason, excerptDetail = null,
}) {
  return {
    id: item.id, kind: item.kind, label: labelFor(item),
    hadPage: item.page !== null, hadSourceExcerpt: item.source_excerpt !== null,
    proposedPage, pageStatus, pageReason, pageDetail,
    pageSource, modelPage, derivedPage, pageAgreement,
    proposedExcerpt, excerptStatus, excerptReason, excerptDetail,
  }
}

// --- grounding checks: gate 1 (primary) verifies the excerpt is REAL text copied from this PDF,
// not invented -- this is what actually detects hallucination, rather than guessing from shape.
// gate 2 (secondary) rejects excerpts that ARE real but useless as grounding (an exhibit caption,
// a two-word table cell) -- a model that is honestly quoting the PDF still sometimes quotes the
// wrong thing. Both are pure functions so the capability control (see the note above LIMIT) can
// exercise them directly against known-good sentences before any yield number is trusted.

// Collapses PDF-extraction whitespace noise and common unicode variants (smart quotes, en/em
// dashes, ligatures) so an excerpt that is identical *in substance* to the source still matches
// even though pdf.js mangles spacing and copy/paste tools swap in curly quotes. NFKD handles
// ligatures (ﬁ "fi" -> "fi") but not quotes/dashes, which are canonical-equivalent to
// themselves under NFKD, hence the explicit replacements.
function normalizeForMatch(text) {
  return text
    .normalize('NFKD')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[–—―]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

// A PDF whose extracted text is this short (or shorter) is treated as extraction having failed --
// a scanned/image-only page, not a source with legitimately little text. Below this floor there is
// no ground truth to gate against, so the source is skipped rather than gating against near-nothing
// (which would silently reject almost everything) or accepting ungated (which the brief forbids).
const MIN_EXTRACTABLE_TEXT_CHARS = 50

const MIN_EXCERPT_WORDS = 6
const MIN_EXCERPT_CHARS = 40
// Exhibit/figure/table/appendix/source captions are real text that genuinely occurs in the PDF --
// gate 1 lets them through -- but they name a location, not a fact, so a clue minted from one would
// be meaningless. "Source" catches citation lines like "Source: company records."
const CAPTION_RE = /^(exhibit|figure|table|appendix|source)\s*\d*\s*[:.]/i

/** sourceTextNormalized must already be normalizeForMatch()'d (once per source, not per excerpt --
 *  it is the same string for every item in a batch). Returns { ok: true } or
 *  { ok: false, reason, detail }; reason is one of 'not_in_source' | 'too_short' | 'caption'. */
function checkGrounding(excerpt, sourceTextNormalized) {
  const normExcerpt = normalizeForMatch(excerpt)
  if (!sourceTextNormalized.includes(normExcerpt)) {
    return {
      ok: false, reason: 'not_in_source',
      detail: 'excerpt does not occur verbatim (after normalizing whitespace/unicode) in the extracted PDF text',
    }
  }
  const wordCount = excerpt.split(/\s+/).filter(Boolean).length
  if (wordCount < MIN_EXCERPT_WORDS || excerpt.length < MIN_EXCERPT_CHARS) {
    return {
      ok: false, reason: 'too_short',
      detail: `${wordCount} word(s), ${excerpt.length} char(s) -- below the ${MIN_EXCERPT_WORDS}-word/${MIN_EXCERPT_CHARS}-char minimum`,
    }
  }
  if (CAPTION_RE.test(excerpt)) {
    return { ok: false, reason: 'caption', detail: 'matches an exhibit/figure/table/appendix/source caption pattern' }
  }
  return { ok: true }
}

// --- per-page derivation: pdf-parse's default export concatenates every page's text into one
// blob (pdf-parse/lib/pdf-parse.js:90, `ret.text += pagerender result`), which is what gate 1 above
// matches against -- but that blob alone cannot say WHICH page an excerpt came from. pdf-parse takes
// a `pagerender` option (same file, line 39) called once per page before concatenation; supplying our
// own (identical to its DEFAULT_OPTIONS.pagerender, pdf-parse/lib/pdf-parse.js:3-36) lets us also
// stash each page's raw text as it is produced, so accepted excerpts can be located to a single page
// instead of trusting the model's claimed page number. Deriving from the excerpt's own text is only
// possible once gate 1 has already confirmed that excerpt occurs verbatim in the source, so this can
// only ever be attempted after -- never in place of -- that check.
//
// A page is a candidate match only if the excerpt occurs in THAT page's own normalized text. If the
// excerpt happens to occur verbatim on more than one page (a repeated sentence, e.g. a slide restated
// in an appendix), or on none (most often a sentence pdf-parse split across a page break, which the
// whole-document blob can still match because run-together whitespace collapses under
// normalizeForMatch but a single page's text cannot), derivation is ambiguous and is not used --
// the model's own claim is left as-is rather than guessing among candidates.
function derivePageForExcerpt(excerpt, pageTextsNormalized) {
  const normExcerpt = normalizeForMatch(excerpt)
  const matches = []
  for (let i = 0; i < pageTextsNormalized.length; i++) {
    if (pageTextsNormalized[i].includes(normExcerpt)) matches.push(i + 1) // 1-indexed page number
  }
  return matches.length === 1 ? matches[0] : null
}

// --- replay: load the reviewed artifact instead of re-sampling the model. gpt-5-mini runs at
// temperature 1, so a second call is a different draw, not a re-read: without this, --commit would
// write values no human ever saw while the dry-run artifact sat on disk looking like approval.
// The PDF is still fetched and re-extracted, because every gate is re-run against it on replay --
// the artifact supplies the model's CLAIMS, never the verdict.
let replayById = null
if (REPLAY) {
  let artifact
  try {
    artifact = JSON.parse(readFileSync(fromArtifactPath, 'utf8'))
  } catch (err) {
    die(`Could not read --from-artifact "${fromArtifactPath}": ${err.message}`)
  }
  if (artifact.sourceId !== sourceIdArg) {
    die(`Artifact is for source "${artifact.sourceId}" but --source-id is "${sourceIdArg}". Refusing to replay one source's proposals onto another.`)
  }
  if (!Array.isArray(artifact.proposals) || artifact.proposals.length === 0) {
    die(`Artifact "${fromArtifactPath}" has no proposals to replay.`)
  }
  // The artifact records the gating mode it was generated under (see the `gating` field written
  // below). A page-ceiling-only artifact was generated because this source has no extractable text
  // at all -- re-extraction below will fail the same way again, so replaying it must re-affirm the
  // same opt-in the original run required, never silently inherit the weaker gate.
  if (artifact.gating === 'page-ceiling-only' && !ALLOW_UNGATED_PAGES) {
    die(`Artifact "${fromArtifactPath}" was generated under page-ceiling-only gating (${artifact.gatingReason ?? 'no extractable text'}) -- replaying it requires --allow-ungated-pages to re-affirm the weaker gate.`)
  }
  replayById = new Map(artifact.proposals.map((p) => [p.id, p]))
  console.log(`Replaying ${replayById.size} reviewed proposal(s) from ${fromArtifactPath} -- no model call will be made.\n`)
}

console.log(`Backfilling provenance via ${REPLAY ? 'artifact replay (no model)' : `${client.provider}/${client.model}`}${DRY_RUN ? ' (dry run)' : ' (COMMIT)'}...\n`)

// --- 1. resolve the source(s) to process ---
let sources
if (ALL) {
  sources = await sql`
    select distinct s.id, s.subject, s.title, s.page_count
    from sources s
    join content_items ci on ci.source_id = s.id
    where ci.kind in ('mcq', 'term_definition') and ci.retired_at is null
      and (ci.page is null or ci.source_excerpt is null)
    order by s.id
  `
  if (sources.length === 0) {
    console.log('No source has any live content_items row missing page/source_excerpt. Nothing to do.')
    process.exit(0)
  }
  console.log(`--all: ${sources.length} source(s) have at least one row missing provenance.\n`)
} else {
  sources = await sql`select id, subject, title, page_count from sources where id = ${sourceIdArg}`
  if (sources.length === 0) die(`No source with id "${sourceIdArg}".`)
}

// --- 2. process each source: fetch its PDF once, batch its candidate rows through the model,
//        validate every proposal, write the review artifact, then (under --commit) update the DB ---
let totalConsidered = 0, totalProposed = 0, totalUpdated = 0
let totalPageAccepted = 0, totalExcerptAccepted = 0
let totalBoth = 0, totalPageOnly = 0, totalExcerptOnly = 0, totalNeither = 0
const totalPageRejectedByReason = new Map()
const totalExcerptRejectedByReason = new Map()
let remainingLimit = LIMIT // null = unlimited

for (const source of sources) {
  if (remainingLimit !== null && remainingLimit <= 0) {
    console.log('\n--limit reached -- stopping before the remaining source(s).')
    break
  }

  console.log(`=== source "${source.id}" (${source.title}, subject "${source.subject}") ===`)

  let candidates = await sql`
    select id, kind, term, stem, page, source_excerpt
    from content_items
    where source_id = ${source.id} and kind in ('mcq', 'term_definition') and retired_at is null
      and (page is null or source_excerpt is null)
    order by id
  `
  if (candidates.length === 0) {
    console.log('  No live row is missing page/source_excerpt for this source.\n')
    continue
  }
  if (remainingLimit !== null) {
    candidates = candidates.slice(0, remainingLimit)
    remainingLimit -= candidates.length
  }
  console.log(`  ${candidates.length} row(s) missing page and/or source_excerpt.`)
  totalConsidered += candidates.length

  // --- fetch the PDF: --pdf override, or S3 under the ${subject}/${sourceId}.pdf convention ---
  let localPdfPath = pdfOverride
  let tmpToCleanup = null
  if (!localPdfPath) {
    console.log(`  Fetching s3://lectures/${source.subject}/${source.id}.pdf ...`)
    let buf
    try {
      buf = await fetchPdfFromS3(source.subject, source.id)
    } catch (err) {
      console.error(`  Could not fetch PDF from S3 for source "${source.id}": ${err.message} -- skipping this source.\n`)
      continue
    }
    tmpToCleanup = join(tmpdir(), `backfill-provenance-${source.id}-${randomBytes(4).toString('hex')}.pdf`)
    writeFileSync(tmpToCleanup, buf)
    localPdfPath = tmpToCleanup
  }

  // sources.page_count is the validation ceiling the brief names explicitly. It is NULL for some
  // legacy rows (never set outside scripts/generate-terms.mjs / generate-questions.mjs's own
  // insert path) -- rather than skip the range check entirely in that case, fall back to the real
  // page count of the PDF we just fetched, via the same pdf-parse call generate-terms.mjs already
  // uses for the identical purpose. This column is NEVER written back (additive-only, page/
  // source_excerpt only) -- it is only ever read here as a local validation ceiling.
  //
  // The same pdf-parse call also extracts the PDF's full text, which is gate 1's ground truth (an
  // excerpt must occur in it to be accepted). A PDF that won't yield usable text -- scanned/
  // image-only pages -- cannot be gated at all: crashing the whole run over one bad source, or
  // silently accepting its proposals ungated, are both wrong per the brief, so it is skipped here
  // instead, with a message saying why.
  let pageMax = source.page_count
  let sourceTextNormalized = null
  let pageTextsNormalized = null
  // true only when --allow-ungated-pages let a source with no extractable text through page-only --
  // set inside the try block below, once we know whether extraction actually failed that way.
  let ungatedPages = false
  let ungatedReason = null
  try {
    const pdfParse = (await import('pdf-parse/lib/pdf-parse.js')).default
    // Our own pagerender mirrors pdf-parse's DEFAULT_OPTIONS.pagerender (pdf-parse/lib/pdf-parse.js
    // :3-36) exactly -- same textContent-items-by-Y-coordinate join -- but also stashes each page's
    // raw text into pageTexts as it is rendered, which is the only way to get per-page text out of
    // this API; pdf-parse itself only returns the already-concatenated whole-document blob.
    const pageTexts = []
    const pagerender = (pageData) => pageData.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false })
      .then((textContent) => {
        let lastY, pageText = ''
        for (const item of textContent.items) {
          if (lastY == item.transform[5] || !lastY) pageText += item.str
          else pageText += '\n' + item.str
          lastY = item.transform[5]
        }
        pageTexts.push(pageText)
        return pageText
      })
    const { text, numpages } = await pdfParse(readFileSync(localPdfPath), { pagerender })
    if (pageMax == null) {
      pageMax = numpages
      console.log(`  sources.page_count is NULL for "${source.id}" -- using the PDF's own page count (${numpages}) as the validation ceiling instead.`)
    }
    const wholeTextNormalized = normalizeForMatch(text)
    if (wholeTextNormalized.length < MIN_EXTRACTABLE_TEXT_CHARS) {
      if (!ALLOW_UNGATED_PAGES) {
        throw new Error(`only ${wholeTextNormalized.length} normalized char(s) of text extracted from ${numpages} page(s) -- looks like a scanned/image-only PDF`)
      }
      // --allow-ungated-pages: proceed with this source anyway, but PAGE-ONLY. There is no
      // extracted text to run gate 1 (excerpt-in-source) or page derivation against, so both are
      // skipped entirely rather than run against near-nothing -- sourceTextNormalized and
      // pageTextsNormalized stay null for this source. Every accepted page below is therefore the
      // model's claim alone, range-checked against pageMax (Rule 3); every excerpt is rejected
      // unconditionally (Rule 4, enforced in the per-item excerpt gate below), since an excerpt
      // this script cannot verify is worse than one it never proposed.
      ungatedPages = true
      ungatedReason = `only ${wholeTextNormalized.length} normalized char(s) of text extracted from ${numpages} page(s) -- looks like a scanned/image-only PDF`
      console.warn(`  !!! --allow-ungated-pages: source "${source.id}" has no usable extracted text (${ungatedReason}). SKIPPING gate 1 (excerpt-in-source verification) and page derivation entirely for this source. Every accepted page below is MODEL-CLAIMED ONLY, range-checked against 1..${pageMax} and NOT corroborated against any extracted text. Every source_excerpt will be rejected unconditionally and none will be written. !!!`)
    } else {
      sourceTextNormalized = wholeTextNormalized
      // pdf-parse swallows a rejecting pagerender and returns "" for that page WITHOUT our push
      // running, so pageTexts can be shorter than numpages. Every page after the gap would then be
      // numbered one too low, and a derived page overrides the model's claim -- silently writing a
      // wrong page as if it were the evidence-based one. Nothing downstream could detect that, so
      // refuse to derive at all unless the two line up.
      if (pageTexts.length !== numpages) {
        throw new Error(`page-render mismatch: captured ${pageTexts.length} page text(s) for a ${numpages}-page PDF -- derived page numbers would be shifted, so this source cannot be gated safely`)
      }
      pageTextsNormalized = pageTexts.map(normalizeForMatch)
    }
  } catch (err) {
    console.error(`  Could not extract usable text from the PDF for source "${source.id}" (${err.message}) -- skipping this source; its proposals cannot be gated.\n`)
    if (tmpToCleanup) { try { unlinkSync(tmpToCleanup) } catch { /* best effort */ } }
    continue
  }

  // Replay re-gates against the locally extracted text only -- the PDF never leaves this machine.
  let ref
  if (!REPLAY) {
    try {
      ref = await client.uploadPdf(localPdfPath)
    } catch (err) {
      console.error(`  Could not upload PDF to ${provider}: ${err.message} -- skipping this source.\n`)
      if (tmpToCleanup) { try { unlinkSync(tmpToCleanup) } catch { /* best effort */ } }
      continue
    }
  }

  const proposals = []
  let tokensIn = 0, tokensOut = 0
  try {
    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      const batch = candidates.slice(i, i + BATCH_SIZE)
      console.log(`  Batch ${Math.floor(i / BATCH_SIZE) + 1} (${batch.length} item(s))...`)

      let data
      if (REPLAY) {
        // Feed the artifact's recorded model CLAIMS back through the identical gate chain below --
        // page range check, grounding, shape, page derivation -- so a replay re-earns every accept
        // against the live PDF rather than trusting the file. An item absent from the artifact, or
        // one whose excerpt was rejected (proposedExcerpt is null), falls through the same paths it
        // did originally and stays NULL.
        data = {
          items: batch
            .filter((it) => replayById.has(it.id))
            .map((it) => {
              const p = replayById.get(it.id)
              return { id: it.id, page: p.modelPage ?? null, source_excerpt: p.proposedExcerpt ?? null }
            }),
        }
      } else {
      try {
        const result = await client.generateJSON({ ref, prompt: batchPromptFor(batch), schema: SCHEMA })
        data = result.data
        tokensIn += result.usage.in ?? 0; tokensOut += result.usage.out ?? 0
      } catch (err) {
        for (const item of batch) {
          proposals.push(proposalFor(item, {
            proposedPage: null, pageStatus: 'rejected', pageReason: 'model-call-failed', pageDetail: err.message,
            proposedExcerpt: null, excerptStatus: 'rejected', excerptReason: 'model-call-failed', excerptDetail: err.message,
          }))
        }
        continue
      }
      }

      const byId = new Map((Array.isArray(data?.items) ? data.items : []).map((r) => [r.id, r]))
      for (const item of batch) {
        const resp = byId.get(item.id)
        if (!resp) {
          proposals.push(proposalFor(item, {
            proposedPage: null, pageStatus: 'rejected', pageReason: 'not-returned-by-model',
            proposedExcerpt: null, excerptStatus: 'rejected', excerptReason: 'not-returned-by-model',
            pageDetail: 'model response had no entry for this item id',
            excerptDetail: 'model response had no entry for this item id',
          }))
          continue
        }

        // --- page: gated independently of the excerpt. Range-checked against pageMax, exactly as
        // before; only whether an excerpt gate failure can suppress it has changed. ---
        let pageStatus, pageReason, pageDetail = null
        let modelPage = resp.page ?? null
        if (modelPage == null) {
          pageStatus = 'rejected'; pageReason = 'model-reported-not-found'
          pageDetail = 'model explicitly returned null -- could not locate this item in the PDF'
        } else if (!Number.isInteger(modelPage) || modelPage <= 0) {
          pageStatus = 'rejected'; pageReason = 'invalid-page'
          pageDetail = `page=${JSON.stringify(modelPage)} is not a positive integer`
        } else if (modelPage > pageMax) {
          pageStatus = 'rejected'; pageReason = 'page-out-of-range'
          pageDetail = `page ${modelPage} exceeds this source's page count of ${pageMax}`
        } else {
          pageStatus = 'accepted'; pageReason = null
        }
        let proposedPage = pageStatus === 'accepted' ? modelPage : null
        let pageSource = pageStatus === 'accepted' ? 'model' : null

        // --- excerpt: gated independently of the page, gates kept exactly as strict as before. ---
        let excerptStatus, excerptReason, excerptDetail = null, trimmedExcerpt = null
        if (ungatedPages) {
          // --allow-ungated-pages, source has no extracted text: there is nothing to verify this
          // excerpt against, so it is rejected unconditionally regardless of what the model
          // returned -- never checked, never trimmed, never written. A hallucinated excerpt would
          // poison a clue silently (header comment); with no gate 1 available, "unverifiable" and
          // "reject" are the same thing here.
          excerptStatus = 'rejected'; excerptReason = 'ungateable-scanned-source'
          excerptDetail = 'source has no extractable text (scanned/image-only PDF) -- excerpt cannot be verified under --allow-ungated-pages, so it is rejected unconditionally'
        } else if (resp.source_excerpt == null) {
          excerptStatus = 'rejected'; excerptReason = 'model-reported-not-found'
          excerptDetail = 'model explicitly returned null -- could not locate this item in the PDF'
        } else if (typeof resp.source_excerpt !== 'string' || resp.source_excerpt.trim() === '') {
          excerptStatus = 'rejected'; excerptReason = 'empty-excerpt'
          excerptDetail = 'source_excerpt is empty or not a string'
        } else {
          trimmedExcerpt = resp.source_excerpt.trim()
          const grounding = checkGrounding(trimmedExcerpt, sourceTextNormalized)
          if (!grounding.ok) {
            excerptStatus = 'rejected'; excerptReason = grounding.reason; excerptDetail = grounding.detail
            trimmedExcerpt = null
          } else {
            excerptStatus = 'accepted'; excerptReason = null
          }
        }

        // --- page derivation: only possible once the excerpt is grounded (gate 1 passed), so it can
        // only run here, after excerpt gating above. A unique single-page match overrides the model's
        // page claim (Rule 2 of the brief); it can also RESCUE a page the model failed to claim or
        // claimed invalidly, since the two are no longer coupled. Ambiguous (0 or >1 page matches)
        // derivation changes nothing -- the model's own claim (if any) stands as-is. ---
        let derivedPage = null, pageAgreement = null
        if (excerptStatus === 'accepted') {
          derivedPage = derivePageForExcerpt(trimmedExcerpt, pageTextsNormalized)
          if (derivedPage != null) {
            const modelPageWasAccepted = pageStatus === 'accepted'
            pageAgreement = modelPageWasAccepted ? derivedPage === modelPage : null
            pageDetail = modelPageWasAccepted
              ? (pageAgreement ? 'derived page matches model claim' : `derived page ${derivedPage} overrides disagreeing model claim ${modelPage}`)
              : `derived page ${derivedPage} rescues item whose model page claim was rejected (${pageReason})`
            proposedPage = derivedPage
            pageStatus = 'accepted'
            pageReason = null
            pageSource = 'derived'
          }
        }

        proposals.push(proposalFor(item, {
          proposedPage, pageStatus, pageReason, pageDetail, pageSource, modelPage, derivedPage, pageAgreement,
          proposedExcerpt: trimmedExcerpt, excerptStatus, excerptReason, excerptDetail,
        }))
      }
    }
  } finally {
    try { await client.deleteFile(ref) } catch { /* best effort */ }
    if (tmpToCleanup) { try { unlinkSync(tmpToCleanup) } catch { /* best effort */ } }
  }

  // page and source_excerpt are scored independently now -- an item can be page-only, excerpt-only,
  // both, or neither. "accepted" for the write step below means EITHER column has something to write.
  const pageAccepted = proposals.filter((p) => p.pageStatus === 'accepted')
  const pageRejected = proposals.filter((p) => p.pageStatus === 'rejected')
  const excerptAccepted = proposals.filter((p) => p.excerptStatus === 'accepted')
  const excerptRejected = proposals.filter((p) => p.excerptStatus === 'rejected')
  const toWrite = proposals.filter((p) => p.pageStatus === 'accepted' || p.excerptStatus === 'accepted')
  const both = proposals.filter((p) => p.pageStatus === 'accepted' && p.excerptStatus === 'accepted').length
  const pageOnly = proposals.filter((p) => p.pageStatus === 'accepted' && p.excerptStatus !== 'accepted').length
  const excerptOnly = proposals.filter((p) => p.pageStatus !== 'accepted' && p.excerptStatus === 'accepted').length
  const neither = proposals.filter((p) => p.pageStatus !== 'accepted' && p.excerptStatus !== 'accepted').length

  const pageRejectedByReason = new Map()
  for (const r of pageRejected) {
    pageRejectedByReason.set(r.pageReason, (pageRejectedByReason.get(r.pageReason) ?? 0) + 1)
    totalPageRejectedByReason.set(r.pageReason, (totalPageRejectedByReason.get(r.pageReason) ?? 0) + 1)
  }
  const excerptRejectedByReason = new Map()
  for (const r of excerptRejected) {
    excerptRejectedByReason.set(r.excerptReason, (excerptRejectedByReason.get(r.excerptReason) ?? 0) + 1)
    totalExcerptRejectedByReason.set(r.excerptReason, (totalExcerptRejectedByReason.get(r.excerptReason) ?? 0) + 1)
  }
  totalProposed += proposals.length
  totalPageAccepted += pageAccepted.length
  totalExcerptAccepted += excerptAccepted.length
  totalBoth += both; totalPageOnly += pageOnly; totalExcerptOnly += excerptOnly; totalNeither += neither

  // --- write the review artifact UNCONDITIONALLY, before any write gate, matching
  //     scripts/author-crossword-boards.mjs:448's convention. This is what gets read by hand to
  //     judge grounding quality before a --commit is allowed. ---
  //     A run that is NOT a fresh model sample writes to its own path: a commit run or a replay must
  //     never overwrite the artifact a human approved, or the approval evidence dies with the run
  //     that consumed it.
  const outSuffix = REPLAY ? '-replay' : ''
  const outPath = `spike-data/backfill-provenance-${source.id}${outSuffix}${COMMIT ? '-committed' : ''}.json`
  const outData = {
    sourceId: source.id, subject: source.subject, title: source.title,
    generatedAt: new Date().toISOString(),
    replayedFrom: REPLAY ? fromArtifactPath : null,
    provider: REPLAY ? 'artifact-replay (no model call)' : client.provider,
    model: REPLAY ? null : client.model, pageCountUsed: pageMax,
    // Records whether this source's proposals were gated against extracted text (the normal path)
    // or page-only/ceiling-only (--allow-ungated-pages, scanned/image-only source) -- so a later
    // reader, and a --from-artifact replay, can tell these rows apart from fully-gated ones instead
    // of assuming every artifact carries the same verification strength.
    gating: ungatedPages ? 'page-ceiling-only' : 'full-gated',
    gatingReason: ungatedPages ? ungatedReason : null,
    considered: candidates.length, proposed: proposals.length,
    pageAccepted: pageAccepted.length, pageRejectedByReason: Object.fromEntries(pageRejectedByReason),
    excerptAccepted: excerptAccepted.length, excerptRejectedByReason: Object.fromEntries(excerptRejectedByReason),
    both, pageOnly, excerptOnly, neither,
    proposals,
  }
  writeFileSync(outPath, JSON.stringify(outData, null, 2))
  console.log(`  Wrote ${outPath}.`)
  console.log(`  ${candidates.length} considered, ${proposals.length} proposed.`)
  console.log(`  page: ${pageAccepted.length} accepted, ${pageRejected.length} rejected.`)
  for (const [reason, count] of pageRejectedByReason) console.log(`    page rejected (${reason}): ${count}`)
  console.log(`  excerpt: ${excerptAccepted.length} accepted, ${excerptRejected.length} rejected.`)
  for (const [reason, count] of excerptRejectedByReason) console.log(`    excerpt rejected (${reason}): ${count}`)
  console.log(`  both: ${both}, page-only: ${pageOnly}, excerpt-only: ${excerptOnly}, neither: ${neither}. Tokens: ${tokensIn} in, ${tokensOut} out.`)

  // --- 3. --dry-run stops here for this source; --commit fills only the NULL column(s) per row ---
  if (DRY_RUN) {
    console.log('  DRY RUN -- nothing written for this source.\n')
    continue
  }
  if (toWrite.length === 0) {
    console.log('  Nothing accepted for this source -- nothing to commit.\n')
    continue
  }
  // Rule 2/3 of the brief, enforced again here (not just by the candidate SELECT above): the CASE
  // guards mean a row that already had a non-null page (only its source_excerpt was missing, or
  // vice versa) has that existing value preserved, never overwritten by this run's proposal for
  // the OTHER column -- and now a row whose page was accepted but whose excerpt was rejected (or
  // vice versa) passes a null for the rejected column, which the CASE guard also leaves untouched
  // (NULL -> NULL is a no-op), so only the accepted column of each row is ever actually written.
  await sql.transaction(toWrite.map((p) => sql`
    update content_items
    set
      page = case when page is null then ${p.pageStatus === 'accepted' ? p.proposedPage : null} else page end,
      source_excerpt = case when source_excerpt is null then ${p.excerptStatus === 'accepted' ? p.proposedExcerpt : null} else source_excerpt end
    where id = ${p.id}
  `))
  totalUpdated += toWrite.length
  console.log(`  Committed: ${toWrite.length} row(s) updated.\n`)
}

// --- 4. run-wide summary ---
console.log(`=== TOTAL across ${sources.length} source(s) ===`)
console.log(`  considered: ${totalConsidered}, proposed: ${totalProposed}`)
console.log(`  page: ${totalPageAccepted} accepted, ${totalProposed - totalPageAccepted} rejected.`)
for (const [reason, count] of totalPageRejectedByReason) console.log(`    page rejected (${reason}): ${count}`)
console.log(`  excerpt: ${totalExcerptAccepted} accepted, ${totalProposed - totalExcerptAccepted} rejected.`)
for (const [reason, count] of totalExcerptRejectedByReason) console.log(`    excerpt rejected (${reason}): ${count}`)
console.log(`  both: ${totalBoth}, page-only: ${totalPageOnly}, excerpt-only: ${totalExcerptOnly}, neither: ${totalNeither}`)
console.log(`  would-update: ${totalBoth + totalPageOnly + totalExcerptOnly}, updated: ${DRY_RUN ? 0 : totalUpdated}`)
if (DRY_RUN) {
  console.log('\nDRY RUN -- nothing written to the database. Review the spike-data/backfill-provenance-*.json artifact(s), then re-run with --commit.')
}
