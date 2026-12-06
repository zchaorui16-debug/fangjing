import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryEngine } from "./service.ts";
import { mockMessage } from "./fixtures.ts";
import { PretrainedRetriever } from "./pretrained.ts";
import {
  recallEvidence,
  queryConstraints,
  ftsEvidence,
} from "./retrieval-policy.ts";
test("FTS is an ephemeral authorized original-evidence channel", () => {
  const message = {
    ...mockMessage("a", "北站温度计的玻璃裂了。"),
    version: 1,
    deletedAt: null,
  };
  assert.equal(ftsEvidence("北站温度计", [message])[0].id, "a");
  assert.deepEqual(ftsEvidence("不存在的词", [message]), []);
});
test("reply threading preserves independent originals, and about-subject never widens source rights", async () => {
  const engine = new MemoryEngine(":memory:");
  try {
    engine.ingest(
      mockMessage("registered-person", "我在北站工作。", {
        sender: "陈禾",
        subjectId: "participant:chenhe",
        role: "participant",
      }),
    );
    engine.ingest(
      mockMessage("original-about-person", "陈禾是北站图书馆的志愿者。", {
        replyToId: "registered-person",
      }),
    );
    assert.equal(
      engine.store.getMessage("original-about-person")?.replyToId,
      "registered-person",
    );
    const allowed = await engine.retrieveEvidence({
      query: "陈禾北站图书馆志愿者",
      aboutSubjectId: "participant:chenhe",
      allowedSubjects: ["user:linyu", "participant:chenhe"],
    });
    assert(
      allowed.results.some((hit) => hit.message.id === "original-about-person"),
    );
    const restricted = await engine.retrieveEvidence({
      query: "陈禾北站图书馆志愿者",
      aboutSubjectId: "participant:chenhe",
      allowedSubjects: ["participant:chenhe"],
    });
    assert(
      !restricted.results.some(
        (hit) => hit.message.id === "original-about-person",
      ),
    );
    engine.remove("registered-person");
    assert(engine.store.getMessage("original-about-person"));
  } finally {
    engine.close();
  }
});
test("raw API dates compare UTC instants and invalid dates fail explicitly", async () => {
  const engine = new MemoryEngine(":memory:");
  try {
    engine.ingest(
      mockMessage("dated", "北站温度计完成校准。", {
        eventAt: "2024-01-01T01:00:00.000Z",
        recordedAt: "2024-01-01T02:00:00.000Z",
      }),
    );
    assert.equal(
      (
        await engine.retrieveEvidence({
          query: "北站温度计",
          from: "2024-01-01T08:00:00+08:00",
          to: "2024-01-01T10:00:00+08:00",
        })
      ).results[0].message.id,
      "dated",
    );
    await assert.rejects(
      engine.retrieveEvidence({ query: "北站", from: "not-a-date" }),
      /Invalid evidence query date/,
    );
  } finally {
    engine.close();
  }
});
test("quoted original evidence is discoverable as a quotation, never auto-admitted", async () => {
  const source = {
    ...mockMessage("quoted-original", "老师原话：北站展馆的钟快了三分钟。", {
      role: "quote",
      subjectId: "participant:teacher",
      sender: "老师",
    }),
    version: 1,
    deletedAt: null,
  };
  const result = await recallEvidence(
    "北站展馆的钟",
    [source],
    { limit: 5, mode: "lexical", allowedSubjects: ["participant:teacher"] },
    new PretrainedRetriever(),
  );
  assert.equal(result.results[0].message.id, source.id);
  assert.equal(result.results[0].admission.grade, "C");
});
test("ambiguous names, uncertain sources, and current-version queries cannot auto-admit", async () => {
  const messages = [
    {
      ...mockMessage("a", "林遥在2024年参观了北站展馆。", { sender: "林遥" }),
      version: 1,
      deletedAt: null,
    },
    {
      ...mockMessage("b", "林遥在2025年参观了北站展馆。", {
        sender: "林遥",
        subjectId: "user:other",
      }),
      version: 1,
      deletedAt: null,
    },
    {
      ...mockMessage("c", "假设北站温度计的玻璃裂了。"),
      version: 1,
      deletedAt: null,
    },
  ];
  assert.equal(queryConstraints("林遥去了哪里", messages).ambiguous, true);
  const retriever = new PretrainedRetriever();
  const run = (query: string) =>
    recallEvidence(query, messages, { limit: 5, mode: "lexical" }, retriever);
  assert(
    (await run("林遥在2024年参观了北站展馆")).results.every(
      (hit) => !hit.admission.automatic,
    ),
  );
  assert(
    (await run("北站温度计的玻璃裂了")).results.every(
      (hit) => hit.admission.grade !== "A",
    ),
  );
  assert(
    (await run("目前北站展馆")).results.every(
      (hit) => hit.admission.grade !== "A",
    ),
  );
});
test("invalid reranker output retains RRF and does not promote evidence", async () => {
  const messages = [
    {
      ...mockMessage("a", "北站温度计的玻璃裂了。"),
      version: 1,
      deletedAt: null,
    },
  ];
  const result = await recallEvidence(
    "北站温度计",
    messages,
    { limit: 5, mode: "lexical" },
    new PretrainedRetriever(),
    {
      id: "broken",
      async rank() {
        return [{ index: 8, score: Infinity }];
      },
    },
  );
  assert.equal(result.results[0].message.id, "a");
  assert.equal(result.results[0].verification.promotesFact, false);
  assert.match(JSON.stringify(result.diagnostics), /failed-retained-rrf/);
});
test("source mutations and permission restrictions are checked before raw fusion", async () => {
  const engine = new MemoryEngine(":memory:");
  try {
    engine.ingest(mockMessage("a", "北站温度计的玻璃裂了。"));
    assert.equal(
      (
        await engine.retrieveEvidence({
          query: "北站温度计",
          allowedSubjects: ["user:other"],
        })
      ).results.length,
      0,
    );
    engine.remove("a");
    assert.equal(
      (await engine.retrieveEvidence({ query: "北站温度计" })).results.length,
      0,
    );
  } finally {
    engine.close();
  }
});
