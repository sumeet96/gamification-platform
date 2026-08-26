import JSZip from 'jszip'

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

export async function loadVaultSnapshot(zipBuffer: Buffer | ArrayBuffer, sourceId?: string): Promise<VaultGraph> {
  const zip = await JSZip.loadAsync(zipBuffer)
  const chunks = new Map<string, VaultChunk>()
  const adjacency = new Map<string, string[]>()
  const inDegrees = new Map<string, number>()

  for (const [path, file] of Object.entries(zip.files)) {
    if (file.dir || !path.endsWith('.md')) continue

    const textContent = await file.async('text')
    
    // Extract title from filename
    const titleMatch = path.match(/([^/]+)\.md$/)
    const title = titleMatch ? titleMatch[1] : path

    const fileChunks = parseMarkdownChunks(textContent, title, sourceId)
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
      // Wikilinks often just reference the note title, e.g. [[Game Mechanics]]. 
      // We need to resolve this to the chunk locator. For simplicity, we link to the root chunk (heading === '').
      const targetLocator = formatVaultLocator(sourceId || '', link, '')
      if (chunks.has(targetLocator)) {
        adjacency.get(locator)?.push(targetLocator)
        inDegrees.set(targetLocator, (inDegrees.get(targetLocator) || 0) + 1)
      } else {
        // If the linked note wasn't found as a root chunk, maybe it links to a heading directly?
        // Let's try to find a partial match or just skip. For now, strict match.
        // E.g., [[Note Title#Heading]]
        if (link.includes('#')) {
          const [note, heading] = link.split('#')
          const targetHeadingLocator = formatVaultLocator(sourceId || '', note, heading)
          if (chunks.has(targetHeadingLocator)) {
             adjacency.get(locator)?.push(targetHeadingLocator)
             inDegrees.set(targetHeadingLocator, (inDegrees.get(targetHeadingLocator) || 0) + 1)
          }
        }
      }
    }
  }

  return { chunks, adjacency, inDegrees }
}

export function lintVaultGraph(graph: VaultGraph): string[] {
  const warnings: string[] = []
  for (const [locator, chunk] of graph.chunks.entries()) {
    for (const link of chunk.outgoingLinks) {
      // Re-resolve link to check if it exists in the graph
      // Note: We don't have the sourceId easily here, but we just check if it mapped to any target in adjacency
      const targets = graph.adjacency.get(locator) || []
      // The loader parses [[Link]], we check if ANY target in adjacency was successfully resolved from this link
      // Actually, it's easier: just check if the outgoing link resolves to a known chunk.
      // Since adjacency only stores successful resolutions in loadVaultSnapshot, if outgoingLinks.length > adjacency.length, some are broken.
      // But we want to know WHICH ones.
      // Let's re-implement the simple check:
      let found = false;
      const strippedLink = link.split('#')[0].trim();
      for (const knownChunk of graph.chunks.values()) {
        if (knownChunk.title === strippedLink || knownChunk.title === link) {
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

