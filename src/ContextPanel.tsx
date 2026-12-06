import { useState } from "react";
import { X } from "lucide-react";
import { api } from "./engine-client";
import type { ContextResult } from "../engine/context-contract";
const phase4 =
  (import.meta as ImportMeta & { env: { VITE_PHASE4?: string } }).env
    .VITE_PHASE4 === "1";
const unified =
  (import.meta as ImportMeta & { env: { VITE_UNIFIED_CHAT?: string } }).env
    .VITE_UNIFIED_CHAT === "1";
export function ContextPanel({
  onClose,
  onResult,
}: {
  onClose: () => void;
  onResult: (result: ContextResult) => void;
}) {
  const [content, setContent] = useState(
    unified
      ? "你好，你叫什么？"
      : phase4
        ? "你好，我想从空白档案开始聊天。"
        : "还记得海边散步吗？",
  );
  const [history, setHistory] = useState<{ user: string; answer: string }[]>(
    [],
  );
  const [diagnostics, setDiagnostics] = useState<unknown>(null);
  const [result, setResult] = useState<ContextResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    setError("");
    try {
      if (unified) {
        await api("/chat/v1/sessions", {
          method: "POST",
          body: JSON.stringify({ id: "desktop-independent" }),
        });
        const id = `desktop-${crypto.randomUUID()}`;
        await api("/chat/v1/sessions/desktop-independent/messages", {
          method: "POST",
          body: JSON.stringify({ id, content }),
        });
        for (let i = 0; i < 180; i++) {
          const job = await api<{
            state: string;
            result?: ContextResult;
            reason?: string;
          }>(`/chat/v1/messages/${id}`);
          if (
            ["completed", "failed", "cancelled", "unknown"].includes(job.state)
          ) {
            if (!job.result) throw new Error(job.reason || job.state);
            setResult(job.result);
            onResult(job.result);
            setHistory((previous) => [
              ...previous,
              {
                user: content,
                answer:
                  job.result?.response ||
                  job.result?.warnings.join(" ") ||
                  job.state,
              },
            ]);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        throw new Error("等待超时，可按消息ID查询状态，不自动重发。");
      }
      await api("/v1/context/sessions", {
        method: "POST",
        body: JSON.stringify({
          id: "local-mock-conversation",
          subjectIds: ["user:linyu", "ai:echo"],
          ...(phase4
            ? {
                profile: {
                  id: "phase4-local-4096",
                  capacity: 4096,
                  outputReserve: 600,
                  safetyMargin: 256,
                  recentBudget: 1000,
                  summaryBudget: 400,
                  memoryBudget: 600,
                  toolBudget: 100,
                },
              }
            : {}),
        }),
      });
      const next = await api<ContextResult>(
        "/v1/context/sessions/local-mock-conversation/messages",
        {
          method: "POST",
          body: JSON.stringify({
            messageId: `ui-context-${crypto.randomUUID()}`,
            content,
          }),
        },
      );
      setResult(next);
      setHistory((previous) => [
        ...previous,
        { user: content, answer: next.response || next.warnings.join(" ") },
      ]);
      onResult(next);
      if (phase4) setDiagnostics(await api("/v1/phase4/status"));
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal engine-panel"
        role="dialog"
        aria-label="上下文模拟客户端"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          className="modal-close"
          aria-label="关闭上下文客户端"
          onClick={onClose}
        >
          <X size={20} />
        </button>
        <h2>
          {unified
            ? "独立聊天后端 · Mock验收"
            : phase4
              ? "隔离人格聊天 · 本地实验"
              : "上下文模拟客户端"}
        </h2>
        <p>
          {phase4
            ? "仅合成测试内容，独立档案；回复来自本地模型，语义质量尚未验收。"
            : "本地模拟回复，自动检索与压缩。可在诊断中查看来源和预算。"}
        </p>
        <div style={{ maxHeight: 240, overflowY: "auto" }}>
          {history.map((turn, i) => (
            <div key={i}>
              <p>你：{turn.user}</p>
              <p>回声：{turn.answer}</p>
            </div>
          ))}
        </div>
        <textarea
          aria-label="模拟聊天输入"
          rows={3}
          value={content}
          onChange={(event) => setContent(event.target.value)}
        />
        <button
          className="primary-button"
          onClick={() => void send()}
          disabled={busy || !content.trim()}
        >
          {busy ? "回复中…" : "发送测试消息"}
        </button>
        {error && <p role="alert">{error}</p>}
        {result && (
          <>
            <p role="status">
              {result.response || result.warnings.join(" ") || "证据不足"}
            </p>
            <p>
              {result.retrieval.queried
                ? `本轮按${result.retrieval.intent}检索，引用 ${result.retrieval.citationIds.length} 条证据。`
                : "本轮闲聊未检索长期记忆。"}{" "}
              上下文 {result.usage.inputTokens} / {result.usage.capacity}{" "}
              {phase4 ? "" : "mock"}
              {phase4 ? "（预算估算，生成前另做原生Token校验）" : "tokens"}
              ，压缩 {result.compression.cycles} 次。
            </p>
            <details>
              <summary>高级诊断</summary>
              <pre style={{ whiteSpace: "pre-wrap", fontSize: 10 }}>
                {JSON.stringify({ result, phase4: diagnostics }, null, 2)}
              </pre>
            </details>
          </>
        )}
      </div>
    </div>
  );
}
