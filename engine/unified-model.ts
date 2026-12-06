import type { ContextMessage } from "./context.ts";
export interface Completion {
  text: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}
export interface ChatTransport {
  id: string;
  complete(
    messages: { role: string; content: string }[],
    output: number,
    signal: AbortSignal,
  ): Promise<Completion>;
}
export const syntheticPersona = '';
export class MockChatTransport implements ChatTransport {
  id = "mock-independent";
  requests: unknown[] = [];
  async complete(
    messages: { role: string; content: string }[],
    _output: number,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    this.requests.push(messages);
    return { text: "模拟接口回复：已收到你的消息。这不是DeepSeek真实体验。" };
  }
}
/** A reservation remains unresolved after any ambiguous failure. No automatic retry. */
export class DeepSeekTransport implements ChatTransport {
  id: string;
  private config: {
    model: string;
    key: () => string;
    capacity: number;
    count: (messages: unknown) => number;
    approved: boolean;
    maxCalls: number;
    budgetNano: number;
    inputNanoPerToken: number;
    outputNanoPerToken: number;
    timeoutMs: number;
    stream?: boolean;
  };
  private ledger: {
    calls: number;
    spentNano: number;
    pending: boolean;
    save: () => void;
  };
  private dispatch: typeof fetch;
  constructor(
    config: DeepSeekTransport["config"],
    ledger: DeepSeekTransport["ledger"],
    dispatch: typeof fetch = fetch,
  ) {
    this.config = config;
    this.ledger = ledger;
    this.dispatch = dispatch;
    this.id = `deepseek:${config.model}`;
  }
  async complete(
    messages: { role: string; content: string }[],
    output: number,
    signal: AbortSignal,
  ): Promise<Completion> {
    const c = this.config,
      l = this.ledger;
    if (!c.approved) throw new Error("PAID_REQUEST_DISABLED");
    if (
      ![
        c.inputNanoPerToken,
        c.outputNanoPerToken,
        c.budgetNano,
        c.capacity,
        c.maxCalls,
        output,
      ].every((value) => Number.isSafeInteger(value) && value > 0)
    )
      throw new Error("INVALID_BUDGET_CONFIGURATION");
    if (l.pending || l.calls >= c.maxCalls)
      throw new Error("BUDGET_OR_UNKNOWN_OUTCOME");
    const input = c.count(messages);
    if (
      !Number.isSafeInteger(input) ||
      input < 1 ||
      input + output + 128 > c.capacity
    )
      throw new Error("MODEL_CONTEXT_LIMIT");
    const reserve = input * c.inputNanoPerToken + output * c.outputNanoPerToken;
    if (
      !Number.isSafeInteger(reserve) ||
      reserve <= 0 ||
      l.spentNano + reserve > c.budgetNano
    )
      throw new Error("FEE_RESERVATION_REJECTED");
    l.calls++;
    l.pending = true;
    l.spentNano += reserve;
    l.save();
    const r = await this.dispatch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(c.timeoutMs)]),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${c.key()}`,
      },
      body: JSON.stringify({
        model: c.model,
        messages,
        max_tokens: output,
        thinking: { type: "disabled" },
        stream: c.stream === true,
        ...(c.stream ? { stream_options: { include_usage: true } } : {}),
      }),
    });
    if (!r.ok) throw new Error(`MODEL_HTTP_${r.status}`);
    let text = "",
      usage: Completion["usage"];
    if (c.stream) {
      let buffer = "";
      const decoder = new TextDecoder();
      if (!r.body) throw new Error("MODEL_BODY_MISSING");
      for await (const chunk of r.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith("data:") || line.slice(5).trim() === "[DONE]")
            continue;
          const j = JSON.parse(line.slice(5));
          text += j.choices?.[0]?.delta?.content || "";
          if (j.usage) usage = j.usage;
        }
      }
    } else {
      const j = await r.json();
      text = j.choices?.[0]?.message?.content;
      usage = j.usage;
    }
    if (
      typeof text !== "string" ||
      !usage ||
      !Number.isSafeInteger(usage.prompt_tokens) ||
      !Number.isSafeInteger(usage.completion_tokens) ||
      usage.prompt_tokens < 0 ||
      usage.completion_tokens < 0
    )
      throw new Error("UNKNOWN_MODEL_USAGE");
    const actual =
      usage.prompt_tokens * c.inputNanoPerToken +
      usage.completion_tokens * c.outputNanoPerToken;
    if (
      usage.prompt_tokens > input ||
      usage.completion_tokens > output ||
      actual > reserve
    )
      throw new Error("USAGE_EXCEEDED_RESERVATION");
    l.spentNano -= reserve - actual;
    l.pending = false;
    l.save();
    return { text, usage };
  }
}
export const conservativeCounter = {
  id: "conservative-2-codepoint-not-model-tokenizer",
  exact: false,
  count: (text: string) => Array.from(text).length * 2 + 12,
};
