import {
  nodes,
  edges,
  clusters,
  type GraphNode,
  type GraphEdge,
  type Cluster,
} from "./data.ts";

type Position = [number, number, number];

export interface LayoutNode {
  position: Position;
  importance: number;
  secondaryClusters: string[];
}

export const galaxyCenters: Record<string, Position> = {
  growth: [-13, 5, -4],
  creation: [-12, -6, 5],
  journey: [12, 5, 4],
  connection: [12, -6, -5],
};

const corePositions: Record<string, Position> = {
  "self-core": [-9, 0, 1],
  "shared-core": [9, 0, -1],
};

const relationWeights: Record<GraphEdge["type"], number> = {
  confirmed: 1,
  shared: 1,
  growth: 0.9,
  temporal: 0.4,
  conflict: 0.35,
  semantic: 0,
  inferred: 0,
};

const typeImportance: Record<GraphNode["type"], number> = {
  person: 0.32,
  event: 0.28,
  idea: 0.3,
  bridge: 0.4,
  evidence: 0.08,
  special: 0.2,
};

/** Stable ID noise adds depth without depending on insertion order or node count. */
function offset(id: string, axis: number): number {
  let hash = 2166136261;
  for (const character of `${id}:${axis}`) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  }
  return ((hash >>> 0) / 4294967295 - 0.5) * 0.4;
}

/**
 * Anchors preserve the authored topic arrangement. A bounded, one-pass pull
 * toward evidenced neighbours makes local structure visible without a global
 * force simulation. Compute from the full archive once, then filter visibility.
 */
export function getGalaxyLayout(
  graphNodes: readonly GraphNode[],
  graphEdges: readonly GraphEdge[],
  graphClusters: readonly Cluster[],
): Map<string, LayoutNode> {
  const nodeById = new Map(graphNodes.map((node) => [node.id, node]));
  const clusterById = new Map(
    graphClusters.map((cluster) => [cluster.id, cluster]),
  );
  const anchors = new Map<string, Position>();
  const neighbours = new Map<string, { id: string; weight: number }[]>();

  for (const node of graphNodes) {
    const originalCenter = clusterById.get(node.cluster)?.position ?? [0, 0, 0];
    const center = galaxyCenters[node.cluster] ?? originalCenter;
    const anchor: Position = [
      center[0] +
        (node.position[0] - originalCenter[0]) * 1.05 +
        offset(node.id, 0),
      center[1] +
        (node.position[1] - originalCenter[1]) * 1.05 +
        offset(node.id, 1),
      center[2] +
        (node.position[2] - originalCenter[2]) * 1.3 +
        offset(node.id, 2),
    ];
    const corePosition = corePositions[node.id];
    anchors.set(node.id, corePosition ? [...corePosition] : anchor);
    neighbours.set(node.id, []);
  }

  for (const edge of graphEdges) {
    const weight = relationWeights[edge.type];
    const supported =
      edge.evidenceIds.length > 0 &&
      edge.evidenceIds.every((id) => nodeById.has(id));
    if (
      !weight ||
      !supported ||
      !nodeById.has(edge.source) ||
      !nodeById.has(edge.target)
    )
      continue;
    neighbours.get(edge.source)!.push({ id: edge.target, weight });
    neighbours.get(edge.target)!.push({ id: edge.source, weight });
  }

  const result = new Map<string, LayoutNode>();
  for (const node of graphNodes) {
    const anchor = anchors.get(node.id)!;
    const related = neighbours
      .get(node.id)!
      .sort((a, b) => a.id.localeCompare(b.id));
    const secondaryClusters = new Set<string>();
    const pull: Position = [0, 0, 0];
    let totalWeight = 0;

    for (const neighbour of related) {
      const other = nodeById.get(neighbour.id)!;
      if (other.cluster !== node.cluster) secondaryClusters.add(other.cluster);
      // Cross-topic edges remain explicit bridges and do not merge galaxies.
      if (other.cluster !== node.cluster || corePositions[other.id]) continue;
      const otherAnchor = anchors.get(other.id)!;
      for (let axis = 0; axis < 3; axis++) {
        pull[axis] += (otherAnchor[axis] - anchor[axis]) * neighbour.weight;
      }
      totalWeight += neighbour.weight;
    }

    const pullLength = Math.hypot(...pull);
    const pullScale = Math.min(
      0.16 / Math.max(totalWeight, 1),
      0.85 / Math.max(pullLength, 0.001),
    );
    const position: Position = corePositions[node.id]
      ? [...corePositions[node.id]]
      : [
          anchor[0] + pull[0] * pullScale,
          anchor[1] + pull[1] * pullScale,
          anchor[2] + pull[2] * pullScale,
        ];
    const degree = related.reduce(
      (sum, neighbour) => sum + neighbour.weight,
      0,
    );
    let importance = Math.min(
      0.9,
      typeImportance[node.type] +
        degree * 0.075 +
        (node.history?.length ?? 0) * 0.04,
    );
    if (node.status === "sleeping") importance *= 0.6;
    if (corePositions[node.id]) importance = 1;

    result.set(node.id, {
      position,
      importance,
      secondaryClusters: [...secondaryClusters].sort(),
    });
  }
  return result;
}

/** Temporal changes reuse these positions to preserve spatial continuity. */
export const galaxyLayout = getGalaxyLayout(nodes, edges, clusters);

/** Secondary markers follow the same visible evidence boundary as the edges. */
export function getActiveSecondaryClusters(
  node: GraphNode,
  visibleNodes: readonly GraphNode[],
  visibleEdges: readonly GraphEdge[],
): string[] {
  const visibleById = new Map(visibleNodes.map((item) => [item.id, item]));
  const themes = new Set<string>();
  for (const edge of visibleEdges) {
    if (
      !relationWeights[edge.type] ||
      !edge.evidenceIds.length ||
      !edge.evidenceIds.every((id) => visibleById.has(id))
    )
      continue;
    const otherId =
      edge.source === node.id
        ? edge.target
        : edge.target === node.id
          ? edge.source
          : null;
    const other = otherId ? visibleById.get(otherId) : undefined;
    if (other && other.cluster !== node.cluster) themes.add(other.cluster);
  }
  return [...themes].sort();
}
