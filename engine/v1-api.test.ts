import test from "node:test";
import assert from "node:assert/strict";
import { MemoryEngine } from "./service.ts";
import { fixtureMessages } from "./fixtures.ts";
import { createApi } from "./http.ts";
test("versioned context API isolates owners and preserves authorized history and budgets", async () => {
  const engine = new MemoryEngine(":memory:", () => "2026-01-01T00:00:00.000Z");
  engine.initialize(fixtureMessages);
  const server = createApi(engine, { requireIdentity: true });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const call = async (path: string, token = "mock-owner-a", body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  try {
    assert.equal(
      (await call("/api/v1/context/status", "bad-token")).status,
      401,
    );
    assert.equal((await call("/api/messages")).status, 403);
    assert.equal(
      (
        await call("/api/v1/context/sessions", "mock-owner-a", {
          id: "test-scope",
          subjectIds: ["user:other"],
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("/api/v1/context/sessions", "mock-owner-a", {
          id: "test-chat",
          subjectIds: ["user:linyu", "ai:echo"],
        })
      ).status,
      200,
    );
    const chat = await call(
      "/api/v1/context/sessions/test-chat/messages",
      "mock-owner-a",
      { messageId: "ctx-first", content: "还记得海边散步吗？" },
    );
    assert.equal(chat.status, 200);
    assert.equal(chat.body.status, "ok");
    assert(chat.body.retrieval.citationIds.includes("seaside"));
    assert(
      chat.body.usage.inputTokens +
        chat.body.usage.outputReserve +
        chat.body.usage.safetyMargin <=
        chat.body.usage.capacity,
    );
    assert.equal(
      (await call("/api/v1/context/sessions/test-chat", "mock-owner-b")).status,
      403,
    );
    assert.equal(
      (
        await call(
          "/api/v1/context/sessions/test-chat/messages",
          "mock-owner-a",
          { messageId: "forge", content: "我认为创作应该服从", role: "ai" },
        )
      ).status,
      403,
    );
    const history = await call("/api/v1/context/sessions/test-chat/history");
    assert(
      history.body.messages.some((message: any) => message.id === "ctx-first"),
    );
    assert.equal(
      (
        await call("/api/v1/evidence/seaside/purge", "mock-owner-a", {
          confirm: "seaside",
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await call("/api/v1/evidence/seaside/visibility", "mock-admin-local", {
          mode: "no-recall",
        })
      ).status,
      200,
    );
    const later = await call(
      "/api/v1/context/sessions/test-chat/messages",
      "mock-owner-a",
      { messageId: "ctx-later", content: "还记得海边散步吗？" },
    );
    assert(!later.body.retrieval.citationIds.includes("seaside"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    engine.close();
  }
});
