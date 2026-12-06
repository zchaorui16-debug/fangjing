import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UnifiedRuntime } from "./unified-runtime.ts";
import {
  MockChatTransport,
  DeepSeekTransport,
  syntheticPersona,
} from "./unified-model.ts";
import { unifiedServer } from "./unified-server.ts";
test("independent runtime preserves accepted messages, persona, model packets, dedup and restart", async () => {
  const path = `dev-data/unified/test-${randomUUID()}.sqlite`;
  const transport = new MockChatTransport();
  let r = new UnifiedRuntime(path, { transport });
  try {
    r.createSession("s", "owner");
    r.submit("m", "s", "owner", "我长期喜欢喝茶。");
    await r.idle();
    assert.equal(r.read("m", "owner").state, "completed");
    assert(r.engine.store.listMessages().some((m) => m.role === "ai"));
    assert.equal(transport.requests.length, 1);
    const packet = transport.requests[0] as { content: string }[];
    assert(packet[0].content.includes(syntheticPersona));
    r.submit("m", "s", "owner", "我长期喜欢喝茶。");
    await r.idle();
    assert.equal(transport.requests.length, 1);
    assert.throws(() => r.submit("m", "s", "owner", "不同输入"), /CONFLICT/);
    assert.throws(() => r.read("m", "other"), /NOT_FOUND/);
    assert(r.engine.graph().nodes.length > 0);
    await r.close();
    r = new UnifiedRuntime(path);
    r.createSession("new", "owner");
    assert(r.engine.store.getMessage("m"));
    r.engine.remove("m");
    assert.equal(r.read("m", "owner").state, "unknown");
    assert.equal(r.engine.core().locked, true);
  } finally {
    await r.close();
  }
});
test("DeepSeek network is disabled by default; fake SSE usage and reservation are bounded", async () => {
  let calls = 0;
  const ledger = { calls: 0, spentNano: 0, pending: false, save() {} };
  const config = {
    model: "user-selected",
    key: () => "test-placeholder-not-a-real-key",
    capacity: 4096,
    count: () => 100,
    approved: false,
    maxCalls: 1,
    budgetNano: 100000,
    inputNanoPerToken: 1,
    outputNanoPerToken: 2,
    timeoutMs: 1000,
    stream: true,
  };
  const dispatch = (async () => {
    calls++;
    return new Response(
      'data: {"choices":[{"delta":{"content":"模拟"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
    );
  }) as typeof fetch;
  await assert.rejects(
    () =>
      new DeepSeekTransport(config, ledger, dispatch).complete(
        [{ role: "user", content: "test" }],
        20,
        new AbortController().signal,
      ),
    /DISABLED/,
  );
  assert.equal(calls, 0);
  const result = await new DeepSeekTransport(
    { ...config, approved: true },
    ledger,
    dispatch,
  ).complete(
    [{ role: "user", content: "test" }],
    20,
    new AbortController().signal,
  );
  assert.equal(result.text, "模拟");
  assert.equal(ledger.spentNano, 14);
  assert.equal(ledger.pending, false);
  assert.equal(calls, 1);
});
test("mobile API authenticates and buffers source-audited replies on same backend", async () => {
  const r = new UnifiedRuntime(`dev-data/unified/test-${randomUUID()}.sqlite`);
  const server = unifiedServer(r);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const root = `http://127.0.0.1:${port}/api/chat/v1`;
  const headers = {
    Authorization: "Bearer mock-admin-local",
    "Content-Type": "application/json",
  };
  try {
    assert.equal((await fetch(root + "/models")).status, 401);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/graph`,{headers:{...headers,Origin:'http://127.0.0.1:6181'}})).status,200);
    assert.equal((await fetch(root+'/models',{headers:{...headers,Origin:'https://untrusted.invalid'}})).status,403);
    assert.equal(
      (
        await fetch(root + "/sessions", {
          method: "POST",
          headers,
          body: JSON.stringify({ id: "s" }),
        })
      ).status,
      200,
    );
    await fetch(root + "/sessions/s/messages", {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "m", content: "合成消息" }),
    });
    await r.idle();
    const job = await (await fetch(root + "/messages/m", { headers })).json();
    assert.equal(job.state, "completed");
    assert.deepEqual(job.result.messages, []);
    const duplicate=await(await fetch(root+'/sessions/s/messages',{method:'POST',headers,body:JSON.stringify({id:'m',content:'合成消息'})})).json();
    assert.equal(duplicate.result,undefined);
    const events = await (
      await fetch(root + "/messages/m/events", { headers })
    ).text();
    assert(events.includes("event: message"));
    assert(events.includes("模拟接口"));
    assert.equal(
      (await (await fetch(root + "/sessions/s/history", { headers })).json())
        .messages.length,
      2,
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await r.close();
  }
});
test("accepted input survives cancellation and unavailable memory does not require another model", async () => {
  const transport = new MockChatTransport();
  let seen = 0;
  const r = new UnifiedRuntime(`dev-data/unified/test-${randomUUID()}.sqlite`, {
    transport: {
      id: "blocking-test",
      async complete(messages, _output, signal) {
        seen++;
        return new Promise((resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => reject(new Error("cancelled")),
            { once: true },
          );
        });
      },
    },
  });
  try {
    r.createSession("s", "owner");
    r.submit("cancel", "s", "owner", "取消测试的原始输入");
    while (!seen) await new Promise((resolve) => setTimeout(resolve, 5));
    r.cancel("cancel", "owner");
    await r.idle();
    assert(r.engine.store.getMessage("cancel"));
    assert.equal(r.read("cancel", "owner").state, "cancelled");
  } finally {
    await r.close();
  }
  const fallback = new UnifiedRuntime(
    `dev-data/unified/test-${randomUUID()}.sqlite`,
    { transport },
  );
  try {
    fallback.engine.retrieveEvidence = async () => {
      throw new Error("simulated offline");
    };
    fallback.createSession("s", "owner");
    fallback.submit("offline", "s", "owner", "你好");
    await fallback.idle();
    assert.equal(fallback.read("offline", "owner").state, "completed");
    assert.equal(transport.requests.length, 1);
    assert(JSON.stringify(transport.requests).includes("unavailable"));
  } finally {
    await fallback.close();
  }
});
