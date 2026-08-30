import JSZip from 'jszip'
import { extractFrontmatterField } from './yaml-parser.ts'

export type VaultChunk = {
  type: 'vault_note'
  title: string
  heading: string
  locator: string
  label: string
  content: string
  outgoingLinks: string[]
}

export function isValidLocator(locator: unknown): locator is string {
  return typeof locator === 'string' && locator.trim().length > 0
}

export function formatPdfLocator(sourceId: string, page: number): string {
  return `${sourceId} p.${page}`
}

export function formatVaultLocator(sourceId: string, noteTitle: string, heading?: string): string {
  const noteHeading = heading ? `${noteTitle} > ${heading}` : noteTitle
  return sourceId ? `${sourceId} ${noteHeading}` : noteHeading
}

export function parseLocator(locator: string): { sourceId: string; target: string; heading?: string; isPage: boolean; page?: number } | null {
  if (!isValidLocator(locator)) return null
  const trimmed = locator.trim()
  
  // PDF format: "<source_id> p.<page>" or legacy "p.<page>"
  const pdfMatch = trimmed.match(/^(?:([^\s]+)\s+)?p\.(\d+)$/)
  if (pdfMatch) {
    const sourceId = pdfMatch[1] ?? ''
    const page = parseInt(pdfMatch[2], 10)
    return { sourceId, target: `p.${page}`, isPage: true, page }
  }

  // Vault format: "<source_id> <title>[ > <heading>]" or "<source_id> <path>#<heading>"
  const hashMatch = trimmed.match(/^([^\s]+)\s+([^#]+)#(.+)$/)
  if (hashMatch) {
    return { sourceId: hashMatch[1], target: hashMatch[2].trim(), heading: hashMatch[3].trim(), isPage: false }
  }

  const arrowMatch = trimmed.match(/^([^\s]+)\s+(.+?)(?:\s*>\s*(.+))?$/)
  if (arrowMatch) {
    return {
      sourceId: arrowMatch[1],
      target: arrowMatch[2].trim(),
      heading: arrowMatch[3]?.trim(),
      isPage: false,
    }
  }

  return { sourceId: '', target: trimmed, isPage: false }
}

export function extractWikilinks(text: string): string[] {
  const linkRegex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g
  const outgoingLinks: string[] = []
  let match: RegExpExecArray | null
  while ((match = linkRegex.exec(text)) !== null) {
    outgoingLinks.push(match[1].trim())
  }
  return outgoingLinks
}

export function parseMarkdownChunks(textContent: string, noteTitle: string, sourceId?: string): VaultChunk[] {
  const chunks: VaultChunk[] = []
  const lines = textContent.split('\n')
  let currentHeading = ''
  let currentContent: string[] = []

  const pushChunk = () => {
    const chunkText = currentContent.join('\n').trim()
    if (!chunkText) return

    const outgoingLinks = extractWikilinks(chunkText)
    const baseLocator = currentHeading ? `${noteTitle} > ${currentHeading}` : noteTitle
    const locator = sourceId ? `${sourceId} ${baseLocator}` : baseLocator
    const label = currentHeading ? `the note "${noteTitle}" under heading "${currentHeading}"` : `the note "${noteTitle}"`

    chunks.push({
      type: 'vault_note',
      title: noteTitle,
      heading: currentHeading,
      locator,
      label,
      content: chunkText,
      outgoingLinks,
    })
  }

  for (const line of lines) {
    const headingMatch = line.match(/^#+\s+(.+)/)
    if (headingMatch) {
      pushChunk()
      currentHeading = headingMatch[1].trim()
      currentContent = [line]
    } else {
      currentContent.push(line)
    }
  }
  pushChunk()

  return chunks
}

export type VaultGraph = {
  chunks: Map<string, VaultChunk>
  adjacency: Map<string, string[]> // Locator -> Array of Target Locators
  inDegrees: Map<string, number>
}

export type VaultLoaderConfig = {
  excludeFolders: string[]
  frontmatter?: { field: string; allow: string[]; missingPolicy: 'exclude' | 'include' }
  maxEntries?: number
  maxDecompressedBytes?: number
}

/** Above this chunk count, a graph with zero wikilink edges is treated as degenerate rather than
 *  a genuinely sparse vault. Comfortably above the handful of notes a hand-written test fixture
 *  uses (the frontmatter-filter fixture below tops out at 2 chunks with 0 edges, legitimately --
 *  its notes just don't happen to link each other), and comfortably below any real corpus (316
 *  chunks / 137 edges in the vault this bug was found against). */
const MIN_CHUNKS_FOR_EDGE_CHECK = 8

const DEFAULT_LOADER_CONFIG: VaultLoaderConfig = {
  excludeFolders: ['.obsidian', '.smart-env', 'pdfs', 'copilot', 'literature', 'references', 'templates', 'inbox', 'x'],
  maxEntries: 10000,
  maxDecompressedBytes: 20 * 1024 * 1024 // 20 MB
}

export async function loadVaultSnapshot(zipBuffer: Buffer | ArrayBuffer, sourceId?: string, config: Partial<VaultLoaderConfig> = {}): Promise<VaultGraph> {
  const conf = { ...DEFAULT_LOADER_CONFIG, ...config }
  const zip = await JSZip.loadAsync(zipBuffer)
  const chunks = new Map<string, VaultChunk>()
  const adjacency = new Map<string, string[]>()
  const inDegrees = new Map<string, number>()

  const noteToFirstChunk = new Map<string, string>()
  const basenameToTitle = new Map<string, string>()

  let totalDecompressedBytes = 0
  let entryCount = 0

  for (const [rawPath, file] of Object.entries(zip.files)) {
    entryCount++
    if (conf.maxEntries && entryCount > conf.maxEntries) {
      throw new Error(`Vault exceeded maximum entry count of ${conf.maxEntries}.`)
    }

    // A zip written by PowerShell 5.1's Compress-Archive stores entry names with backslash
    // separators (verified: 239 of 241 entries in a real Windows-authored vault export), not the
    // forward slashes the zip spec calls for. Every downstream use of `path` below -- the
    // exclude-folder check, `title`, and `basename` for wikilink resolution -- assumed '/' and
    // silently no-op'd on such a zip: EXCLUDE_FOLDERS never matched, and basenameToTitle keyed on
    // the whole backslash string so no wikilink ever resolved. Normalising once here, rather than
    // at each of those sites, is what makes a backslash zip and a forward-slash zip produce an
    // identical graph.
    const path = rawPath.replace(/\\/g, '/')
    if (file.dir || !path.endsWith('.md')) continue
    if (conf.excludeFolders && path.split('/').some(p => conf.excludeFolders.includes(p))) continue

    const textContent = await file.async('text')
    totalDecompressedBytes += Buffer.byteLength(textContent, 'utf8')
    if (conf.maxDecompressedBytes && totalDecompressedBytes > conf.maxDecompressedBytes) {
      throw new Error(`Vault decompression exceeded ${conf.maxDecompressedBytes} bytes.`)
    }
    
    if (conf.frontmatter) {
      const values = extractFrontmatterField(textContent, conf.frontmatter.field)
      if (!values) {
        if (conf.frontmatter.missingPolicy === 'exclude') continue
      } else {
        const allowed = values.some(v => conf.frontmatter!.allow.includes(v))
        if (!allowed) continue
      }
    }

    const title = path.replace(/\.md$/, '')
    const basename = title.split('/').pop() || title
    basenameToTitle.set(basename, title)

    const fileChunks = parseMarkdownChunks(textContent, title, sourceId)
    if (fileChunks.length > 0) {
      noteToFirstChunk.set(title, fileChunks[0].locator)
    }

    for (const chunk of fileChunks) {
      chunks.set(chunk.locator, chunk)
      adjacency.set(chunk.locator, [])
      if (!inDegrees.has(chunk.locator)) {
        inDegrees.set(chunk.locator, 0)
      }
    }
  }

  // Second pass: resolve wikilinks to locators and build adjacency/inDegrees
  for (const [locator, chunk] of chunks.entries()) {
    for (const link of chunk.outgoingLinks) {
      let targetNote = link.trim();
      let targetHeading = '';
      if (targetNote.includes('#')) {
        const parts = targetNote.split('#');
        targetNote = parts[0].trim();
        targetHeading = parts.slice(1).join('#').trim();
      }

      // Resolve basename to full title if needed
      const resolvedTitle = basenameToTitle.get(targetNote) || targetNote;
      let targetLocator: string | undefined;

      if (targetHeading) {
        // Link to a specific heading
        targetLocator = formatVaultLocator(sourceId || '', resolvedTitle, targetHeading);
      } else {
        // Link to the note itself -> resolve to first chunk
        targetLocator = noteToFirstChunk.get(resolvedTitle);
      }

      if (targetLocator && chunks.has(targetLocator)) {
        adjacency.get(locator)?.push(targetLocator)
        inDegrees.set(targetLocator, (inDegrees.get(targetLocator) || 0) + 1)
      }
    }
  }

  // For a wikilink vault, a filtered graph with chunks but zero edges is never legitimate --
  // clustering degrades to folder grouping and the corpus effectively loses its structure, and it
  // has exactly one known cause so far: entry paths that didn't split on '/' (see above). Gated on
  // chunk count, not on an absolute zero, so a genuinely tiny/sparse vault -- a handful of notes
  // that happen not to link each other, like this module's own frontmatter-filter test fixture --
  // is not rejected as degenerate; only a corpus large enough that "not one link resolved" is
  // itself the anomaly trips this.
  const totalEdges = [...adjacency.values()].reduce((sum, targets) => sum + targets.length, 0)
  if (chunks.size > MIN_CHUNKS_FOR_EDGE_CHECK && totalEdges === 0) {
    throw new Error(
      `Vault graph has ${chunks.size} chunk(s) but 0 wikilink edges. For a corpus this size that ` +
      `is never a legitimate outcome -- it usually means wikilinks silently failed to resolve ` +
      `(e.g. entry paths using '\\' instead of '/'). Refusing to generate content from a ` +
      `degenerate graph.`
    )
  }

  return { chunks, adjacency, inDegrees }
}

export function lintVaultGraph(graph: VaultGraph): string[] {
  const warnings: string[] = []
  for (const [locator, chunk] of graph.chunks.entries()) {
    for (const link of chunk.outgoingLinks) {
      let found = false;
      const strippedLink = link.split('#')[0].trim();
      for (const knownChunk of graph.chunks.values()) {
        const basename = knownChunk.title.split('/').pop() || knownChunk.title;
        if (knownChunk.title === strippedLink || basename === strippedLink) {
          found = true;
          break;
        }
      }
      if (!found) {
        warnings.push(`Broken link in ${chunk.title}: [[${link}]] points to a non-existent note.`)
      }
    }
  }
  return warnings
}

