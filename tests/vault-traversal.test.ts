import { test } from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { loadVaultSnapshot } from '../lib/vault-loader.ts'
import { partitionGraphIntoClusters } from '../lib/vault-cluster.ts'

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
