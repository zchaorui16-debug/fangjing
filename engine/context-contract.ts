export interface ModelProfile {
  id: string;
  capacity: number;
  outputReserve: number;
  safetyMargin: number;
  recentBudget: number;
  summaryBudget: number;
  memoryBudget: number;
  toolBudget: number;
}
export interface ContextMessage {
  role: "system" | "user" | "assistant" | "tool";
  layer: "fixed" | "growth" | "recent" | "summary" | "memory" | "tool";
  content: string;
  sourceIds: string[];
}
export interface ContextResult {
  apiVersion: "context/v1";
  sessionId: string;
  status: "ok" | "overflow" | "model_error";
  messages: ContextMessage[];
  response: string;
  warnings: string[];
  recoverable: true;
  usage: {
    inputTokens: number;
    outputReserve: number;
    safetyMargin: number;
    capacity: number;
    counter: string;
    exact: boolean;
  };
  retrieval: {
    audit?: unknown;
    intent: string;
    queried: boolean;
    citationIds: string[];
    revision: number;
  };
  compression: { cycles: number; compressedMessages: number };
}
