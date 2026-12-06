import { useCallback, useEffect, useState } from "react";
import type { GraphNode, GraphEdge } from "./data";
export interface EngineGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  timelineDates: string[];
  revision: number;
  at?: string;
  basis?: string;
  isTest: true;
}
export const emptyGraph: EngineGraph = {
  nodes: [],
  edges: [],
  timelineDates: Array.from({ length: 12 }, (_, index) =>
    new Date(Date.UTC(2025, index + 1, 0)).toISOString().slice(0, 10),
  ),
  revision: -1,
  isTest: true,
};
export async function api<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer mock-admin-local",
      ...options.headers,
    },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
  return body;
}
export function useEngineArchive() {
  const [archive, setArchive] = useState<EngineGraph>(emptyGraph);
  const [connectionError, setConnectionError] = useState("");
  const refresh = useCallback(async () => {
    try {
      const next = await api<EngineGraph>("/graph");
      if (!next.isTest) throw new Error("服务返回了非测试档案");
      setArchive((previous) =>
        next.revision === previous.revision ? previous : next,
      );
      setConnectionError("");
      return next;
    } catch (error) {
      setConnectionError((error as Error).message);
      throw error;
    }
  }, []);
  useEffect(() => {
    let active = true,
      busy = false;
    const poll = async () => {
      if (!active || busy) return;
      busy = true;
      try {
        await refresh();
      } catch {
        /* Connection state is visible to the user. */
      } finally {
        busy = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [refresh]);
  return { archive, refresh, connectionError };
}
