import { VaultGraph, VaultChunk } from './vault-loader';

export type VaultCluster = {
  hubLocator: string;
  chunks: VaultChunk[];
}

export function partitionGraphIntoClusters(graph: VaultGraph): VaultCluster[] {
  const clusters: VaultCluster[] = [];
  const assigned = new Set<string>();

  // Sort nodes by in-degree descending to find hubs
  const sortedNodes = Array.from(graph.inDegrees.entries()).sort((a, b) => b[1] - a[1]);

  for (const [locator, _inDegree] of sortedNodes) {
    if (assigned.has(locator)) continue;

    const chunk = graph.chunks.get(locator);
    if (!chunk) continue;

    const clusterChunks: VaultChunk[] = [chunk];
    assigned.add(locator);

    // Add direct neighbors (outgoing links from the hub)
    const neighbors = graph.adjacency.get(locator) || [];
    for (const neighborLocator of neighbors) {
      if (!assigned.has(neighborLocator)) {
        const neighborChunk = graph.chunks.get(neighborLocator);
        if (neighborChunk) {
          clusterChunks.push(neighborChunk);
          assigned.add(neighborLocator);
        }
      }
    }

    clusters.push({
      hubLocator: locator,
      chunks: clusterChunks
    });
  }

  // Fallback for any unassigned chunks (e.g. no links)
  for (const [locator, chunk] of graph.chunks.entries()) {
    if (!assigned.has(locator)) {
      clusters.push({
        hubLocator: locator,
        chunks: [chunk]
      });
      assigned.add(locator);
    }
  }

  return clusters;
}
