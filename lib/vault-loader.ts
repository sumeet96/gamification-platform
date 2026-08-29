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

  for (const [path, file] of Object.entries(zip.files)) {
    entryCount++
    if (conf.maxEntries && entryCount > conf.maxEntries) {
      throw new Error(`Vault exceeded maximum entry count of ${conf.maxEntries}.`)
    }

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

