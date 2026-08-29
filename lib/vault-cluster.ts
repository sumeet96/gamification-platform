import type { VaultGraph, VaultChunk } from './vault-loader.ts';

export type VaultCluster = {
  hubLocator: string;
  chunks: VaultChunk[];
}

export type ClusterConfig = {
  minInDegree: number;
  targetClusterSize: number;
  maxClusterSize: number; // Cap (Defect 2.5)
};

export const DEFAULT_CONFIG: ClusterConfig = {
  minInDegree: 2,
  targetClusterSize: 12,
  maxClusterSize: 15,
};

export function partitionGraphIntoClusters(graph: VaultGraph, config: Partial<ClusterConfig> = {}): VaultCluster[] {
  const conf = { ...DEFAULT_CONFIG, ...config };
  const clusters: VaultCluster[] = [];
  const assignedAsHub = new Set<string>();
  const completelyCovered = new Set<string>();

  // Build reverse adjacency (target -> sources)
  const reverseAdjacency = new Map<string, string[]>();
  for (const [sourceLoc, targets] of graph.adjacency.entries()) {
    for (const targetLoc of targets) {
      if (!reverseAdjacency.has(targetLoc)) reverseAdjacency.set(targetLoc, []);
      reverseAdjacency.get(targetLoc)!.push(sourceLoc);
    }
  }

  // Sort nodes by in-degree descending to find hubs
  const sortedNodes = Array.from(graph.inDegrees.entries()).sort((a, b) => b[1] - a[1]);

  for (const [locator, inDegree] of sortedNodes) {
    if (inDegree < conf.minInDegree) break; // Threshold
    if (assignedAsHub.has(locator)) continue;

    const chunk = graph.chunks.get(locator);
    if (!chunk) continue;

    assignedAsHub.add(locator);

    const clusterChunks: VaultChunk[] = [];
    const addedLocators = new Set<string>();
    const queue = [locator];

    while (queue.length > 0 && clusterChunks.length < conf.maxClusterSize) {
      const currLoc = queue.shift()!;
      if (addedLocators.has(currLoc)) continue;

      const currChunk = graph.chunks.get(currLoc);
      if (currChunk) {
        clusterChunks.push(currChunk);
        addedLocators.add(currLoc);
        completelyCovered.add(currLoc);
      }

      if (clusterChunks.length >= conf.maxClusterSize) break;

      // Queue neighbors: incoming first, then outgoing
      const incoming = reverseAdjacency.get(currLoc) || [];
      for (const inc of incoming) {
        if (!addedLocators.has(inc)) queue.push(inc);
      }
      const outgoing = graph.adjacency.get(currLoc) || [];
      for (const out of outgoing) {
        if (!addedLocators.has(out)) queue.push(out);
      }
    }

    clusters.push({
      hubLocator: locator,
      chunks: clusterChunks
    });
  }

  // Fallback for any unassigned chunks (e.g. disconnected tail)
  // Group them by folder proximity
  const tailChunks = Array.from(graph.chunks.values()).filter(c => !completelyCovered.has(c.locator));
  const tailGroups = new Map<string, VaultChunk[]>();
  
  for (const chunk of tailChunks) {
    const titlePath = chunk.title;
    const folder = titlePath.includes('/') ? titlePath.substring(0, titlePath.lastIndexOf('/')) : 'root';
    if (!tailGroups.has(folder)) tailGroups.set(folder, []);
    tailGroups.get(folder)!.push(chunk);
  }

  for (const [folder, chunks] of tailGroups.entries()) {
    let currentCluster: VaultChunk[] = [];
    for (const chunk of chunks) {
      currentCluster.push(chunk);
      completelyCovered.add(chunk.locator);
      if (currentCluster.length >= conf.targetClusterSize) {
        clusters.push({ hubLocator: `composite:${folder}:${currentCluster[0].locator}`, chunks: currentCluster });
        currentCluster = [];
      }
    }
    if (currentCluster.length > 0) {
      clusters.push({ hubLocator: `composite:${folder}:${currentCluster[0].locator}`, chunks: currentCluster });
    }
  }

  return clusters;
}
