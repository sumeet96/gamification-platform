import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { loadVaultSnapshot } from '../lib/vault-loader.ts'
import { partitionGraphIntoClusters } from '../lib/vault-cluster.ts'

/** Rewrites every entry name in a zip buffer's local/central directory records so its paths use
 *  '\' instead of '/', reproducing what PowerShell 5.1's Compress-Archive actually writes
 *  (verified against a real vault export: 239 of 241 entries came through backslash-separated).
 *  JSZip's own writer always emits '/', so the only way to get a backslash fixture is to build a
 *  normal zip and rewrite the entry-name bytes in place -- both header flavours (local file
 *  header 0x04034b50 and central directory header 0x02014b50) store the name length and bytes
 *  in the same relative position, so one pass over the buffer catches both. */
function toBackslashEntries(buf: Buffer, paths: string[]): Buffer {
  const out = Buffer.from(buf)
  for (const p of paths) {
    const forward = Buffer.from(p, 'utf8')
    const backslash = Buffer.from(p.replace(/\//g, '\\'), 'utf8')
    let from = 0
    while (true) {
      const idx = out.indexOf(forward, from)
      if (idx === -1) break
      backslash.copy(out, idx)
      from = idx + forward.length
    }
  }
  return out
}

test('Vault Traversal and Clustering Redesign', async () => {
  const zip = new JSZip()
  
  zip.file('folder1/HeadingFirst.md', '# Main Topic\nContent under main topic.\n## Sub Topic\nSub content.\n')
  zip.file('folder1/Index.md', 'This is the index for folder 1.\nLinks to [[HeadingFirst]] and [[folder2/Index]].')
  zip.file('folder2/Index.md', 'This is the index for folder 2.\nLinks to [[HeadingFirst#Sub Topic]].')
  zip.file('folder3/Disconnected.md', 'I link to nothing and nothing links to me.')

  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' })
  const graph = await loadVaultSnapshot(zipBuffer, 'src_test')

  assert.ok(graph.chunks.has('src_test folder1/Index'), 'folder1/Index should exist')
  assert.ok(graph.chunks.has('src_test folder2/Index'), 'folder2/Index should exist')
  assert.ok(graph.chunks.has('src_test folder1/HeadingFirst > Main Topic'), 'HeadingFirst > Main Topic should exist')
  assert.ok(graph.chunks.has('src_test folder1/HeadingFirst > Sub Topic'), 'HeadingFirst > Sub Topic should exist')

  const folder1IndexOutgoing = graph.adjacency.get('src_test folder1/Index')!
  assert.equal(folder1IndexOutgoing.length, 2)
  assert.ok(folder1IndexOutgoing.includes('src_test folder1/HeadingFirst > Main Topic'), '[[HeadingFirst]] should resolve to its first chunk even if it starts with a heading')
  assert.ok(folder1IndexOutgoing.includes('src_test folder2/Index'), '[[folder2/Index]] should resolve to folder2/Index')

  const folder2IndexOutgoing = graph.adjacency.get('src_test folder2/Index')!
  assert.equal(folder2IndexOutgoing.length, 1)
  assert.ok(folder2IndexOutgoing.includes('src_test folder1/HeadingFirst > Sub Topic'), 'Heading link should resolve correctly')

  const clusters = partitionGraphIntoClusters(graph, { minInDegree: 1, targetClusterSize: 2, maxClusterSize: 5 })
  
  const mainTopicCluster = clusters.find(c => c.hubLocator === 'src_test folder1/HeadingFirst > Main Topic')
  assert.ok(mainTopicCluster)
  assert.ok(mainTopicCluster.chunks.find(c => c.locator === 'src_test folder1/HeadingFirst > Main Topic'))
  assert.ok(mainTopicCluster.chunks.find(c => c.locator === 'src_test folder1/Index')) 

  const subTopicCluster = clusters.find(c => c.hubLocator === 'src_test folder1/HeadingFirst > Sub Topic')
  assert.ok(subTopicCluster)
  assert.ok(subTopicCluster.chunks.find(c => c.locator === 'src_test folder1/HeadingFirst > Sub Topic'))
  assert.ok(subTopicCluster.chunks.find(c => c.locator === 'src_test folder2/Index')) 

  const folder2IndexCluster = clusters.find(c => c.hubLocator === 'src_test folder2/Index')
  assert.ok(folder2IndexCluster)
  assert.ok(folder2IndexCluster.chunks.find(c => c.locator === 'src_test folder2/Index'))
  assert.ok(folder2IndexCluster.chunks.find(c => c.locator === 'src_test folder1/Index')) 

  // the disconnected cluster is now grouped by folder
  // folder3/Disconnected has title "folder3/Disconnected"
  // folder3 group:
  const folder3Cluster = clusters.find(c => c.hubLocator.startsWith('composite:folder3'))
  assert.ok(folder3Cluster)
  assert.ok(folder3Cluster.chunks.find(c => c.locator === 'src_test folder3/Disconnected'))
})

test('Vault Loader Frontmatter Config Excludes Non-Matching Corpus', async () => {
  const zip = new JSZip()
  
  zip.file('folder1/BookNote.md', '---\ncorpus: book\n---\nThis is part of the book corpus.\nLinks to [[PaperNote]].')
  zip.file('folder1/PaperNote.md', '---\ncorpus: paper\n---\nThis is part of the paper corpus.')
  zip.file('folder1/NoFrontmatter.md', 'This note has no frontmatter.')
  zip.file('folder1/InlineBook.md', '---\ncorpus: [book, paper]\n---\nThis has inline array.')
  zip.file('.obsidian/workspace.md', 'This should be excluded by folder.')

  const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' })
  const graph = await loadVaultSnapshot(zipBuffer, 'test_filter', {
    frontmatter: { field: 'corpus', allow: ['book'], missingPolicy: 'exclude' },
    excludeFolders: ['.obsidian']
  })

  // BookNote should exist
  assert.ok(graph.chunks.has('test_filter folder1/BookNote'), 'BookNote should exist')
  
  // InlineBook should exist
  assert.ok(graph.chunks.has('test_filter folder1/InlineBook'), 'InlineBook should exist')

  // PaperNote should be excluded
  assert.equal(graph.chunks.has('test_filter folder1/PaperNote'), false, 'PaperNote should be excluded')

  // NoFrontmatter should be excluded
  assert.equal(graph.chunks.has('test_filter folder1/NoFrontmatter'), false, 'NoFrontmatter should be excluded')

  // .obsidian should be excluded
  assert.equal(graph.chunks.has('test_filter .obsidian/workspace'), false, '.obsidian folder should be excluded')

  // Broken link from BookNote to PaperNote should just not exist in graph (but should not crash)
  const outgoing = graph.adjacency.get('test_filter folder1/BookNote')!
  assert.equal(outgoing.length, 0, 'Link to excluded note should not be in adjacency')
})

// Bug: a zip written by PowerShell 5.1's Compress-Archive stores entry names with '\' instead of
// '/' (verified against a real vault export: 239 of 241 entries). Every path-based operation in
// loadVaultSnapshot -- EXCLUDE_FOLDERS matching, title, and basename resolution for wikilinks --
// assumed '/' and silently no-op'd, producing 0 edges off a real corpus that should have had 137.

/** Builds a 10-note ring (each note links to the next) plus one note in an excluded folder that
 *  must never appear, sized comfortably above MIN_CHUNKS_FOR_EDGE_CHECK so a regression back to
 *  0 edges here would also trip the loader's own degenerate-graph guard. */
async function buildRingVaultZip(): Promise<{ buffer: Buffer; paths: string[] }> {
  const zip = new JSZip()
  const paths: string[] = []
  for (let i = 0; i < 10; i++) {
    const path = `concepts/Note${i}.md`
    zip.file(path, `Note ${i}. Links to [[Note${(i + 1) % 10}]].`)
    paths.push(path)
  }
  const excludedPath = 'excluded/Hidden.md'
  zip.file(excludedPath, 'Should never appear. Links to [[Note0]].')
  paths.push(excludedPath)
  const buffer = await zip.generateAsync({ type: 'nodebuffer' })
  return { buffer, paths }
}

test('loadVaultSnapshot: a backslash-separated zip (PowerShell Compress-Archive) yields the same graph as a forward-slash zip', async () => {
  const { buffer, paths } = await buildRingVaultZip()
  const backslashBuffer = toBackslashEntries(buffer, paths)

  const config = { excludeFolders: ['excluded'] }
  const forward = await loadVaultSnapshot(buffer, 'ring', config)
  const backslash = await loadVaultSnapshot(backslashBuffer, 'ring', config)

  const edgeCount = (g: Awaited<ReturnType<typeof loadVaultSnapshot>>) =>
    [...g.adjacency.values()].reduce((sum, targets) => sum + targets.length, 0)

  // The excluded folder must actually be excluded on BOTH -- this is exactly what silently broke
  // for a backslash zip before path normalisation: 'excluded'.split('/') never matched a path
  // that only ever contained '\'.
  assert.equal(forward.chunks.has('ring excluded/Hidden'), false)
  assert.equal(backslash.chunks.has('ring excluded/Hidden'), false)

  assert.equal(forward.chunks.size, 10)
  assert.equal(backslash.chunks.size, 10, 'backslash entries must still be recognised as .md notes')
  assert.equal(edgeCount(forward), 10, 'every ring link should resolve')
  assert.equal(edgeCount(backslash), 10, 'wikilinks must resolve identically regardless of separator')
  assert.deepEqual([...forward.chunks.keys()].sort(), [...backslash.chunks.keys()].sort())
  assert.deepEqual(
    [...forward.adjacency.entries()].sort(),
    [...backslash.adjacency.entries()].sort(),
    'adjacency must be identical, not just equal in count'
  )

  const forwardClusters = partitionGraphIntoClusters(forward)
  const backslashClusters = partitionGraphIntoClusters(backslash)
  assert.equal(forwardClusters.length, backslashClusters.length)
})

test('loadVaultSnapshot: fails loudly on a filtered graph with chunks but zero edges', async () => {
  // A corpus this size (well above MIN_CHUNKS_FOR_EDGE_CHECK) with not one resolved wikilink is
  // never a legitimate outcome -- it is the exact symptom the backslash bug produced (316 chunks,
  // 0 edges). Built with NO wikilinks at all so the guard fires for a reason unrelated to the
  // separator fix above.
  const zip = new JSZip()
  for (let i = 0; i < 10; i++) {
    zip.file(`concepts/Note${i}.md`, `Note ${i}. No links here.`)
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer' })
  await assert.rejects(
    () => loadVaultSnapshot(buffer, 'degenerate'),
    /0 wikilink edges/
  )
})

test('loadVaultSnapshot: a genuinely tiny/sparse vault with zero edges does NOT trip the guard', async () => {
  // Same shape of outcome (chunks > 0, edges = 0) but below the threshold -- must not be
  // rejected. An over-strict guard here would destroy yield on legitimately small vaults just as
  // surely as the swallowed-parse-failure bug destroyed it by staying silent.
  const zip = new JSZip()
  zip.file('a.md', 'No links.')
  zip.file('b.md', 'Also no links.')
  const buffer = await zip.generateAsync({ type: 'nodebuffer' })
  const graph = await loadVaultSnapshot(buffer, 'tiny')
  assert.equal(graph.chunks.size, 2)
})
