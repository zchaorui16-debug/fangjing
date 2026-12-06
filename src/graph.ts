import { nodes, edges } from "./data.ts";

/** All graph entry points share this temporal and deletion boundary. */
export function getSnapshot(
  cutoff: string,
  basis: "date" | "knownDate",
  hidden: ReadonlySet<string> = new Set(),
  archive: { nodes: typeof nodes; edges: typeof edges } = { nodes, edges },
) {
  const visible = archive.nodes.filter(
    (node) =>
      node[basis] <= cutoff &&
      (!node.deletedAt || node.deletedAt > cutoff) &&
      (node.status !== "deleted" || !!node.deletedAt) &&
      !hidden.has(node.id),
  );
  const visibleIds = new Set(visible.map((node) => node.id));
  const visibleEdges = archive.edges.filter(
    (edge) =>
      visibleIds.has(edge.source) &&
      visibleIds.has(edge.target) &&
      edge.evidenceIds.every((id) => visibleIds.has(id)) &&
      edge[basis] <= cutoff,
  );
  return { visible, visibleIds, visibleEdges };
}
