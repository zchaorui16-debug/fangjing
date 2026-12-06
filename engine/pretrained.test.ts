import test from "node:test";
import assert from "node:assert/strict";
import { PretrainedRetriever } from "./pretrained.ts";
import { mockMessage } from "./fixtures.ts";
import type { EvidenceMessage } from "./types.ts";
const message = (id: string, content: string, patch = {}): EvidenceMessage => ({
  ...mockMessage(id, content, patch),
  version: 1,
  deletedAt: null,
  ...patch,
});
const backend = {
  id: "local-test-vectors",
  async embed(texts: string[], query: boolean) {
    return texts.map((text) =>
      query || /海边|海岸/.test(text) ? [1, 0] : [0, 1],
    );
  },
};
test("pretrained retrieval searches original unextracted evidence without promoting facts", async () => {
  const retriever = new PretrainedRetriever({ backend });
  const messages = [
    message("sea", "沿着海边走了很久，风吹得帽子快飞了。"),
    message("book", "今天安静看书。"),
  ];
  assert.equal(
    (
      await retriever.search("海岸漫步", messages, {
        limit: 5,
        mode: "lexical",
      })
    ).length,
    0,
  );
  const result = await retriever.search("海岸漫步", messages, { limit: 5 });
  assert.equal(result[0].message.id, "sea");
  assert.equal(result[0].verification.promotesFact, false);
  assert(result[0].channels.includes("local-pretrained-vector"));
});
test("raw fallback obeys deletion, source, role, subject and both time constraints", async () => {
  const retriever = new PretrainedRetriever({ backend });
  const messages = [
    message("ok", "海边散步"),
    message("deleted", "海边散步", { deletedAt: "2025-02-01" }),
    message("foreign", "海边散步", { subjectId: "user:other" }),
    message("summary", "海边散步", { role: "summary" }),
    message("quoted", "海边散步", { parentIds: ["ok"] }),
    message("late", "海边散步", { recordedAt: "2025-03-01T00:00:00.000Z" }),
  ];
  const hits = await retriever.search("海边散步", messages, {
    limit: 5,
    allowedSubjects: ["user:linyu"],
    knownBefore: "2025-01-31",
  });
  assert.deepEqual(
    hits.map((hit) => hit.message.id),
    ["ok"],
  );
});
test("cache invalidation never returns removed evidence and version content re-embeds", async () => {
  const retriever = new PretrainedRetriever({ backend });
  const source = message("sea", "海边散步");
  assert.equal(
    (await retriever.search("海岸漫步", [source], { limit: 5 })).length,
    1,
  );
  retriever.clearCache([source.id]);
  assert.equal(
    (await retriever.search("海岸漫步", [], { limit: 5 })).length,
    0,
  );
  assert.equal(
    (
      await retriever.search(
        "海岸漫步",
        [{ ...source, version: 2, content: "在家看书" }],
        { limit: 5 },
      )
    ).length,
    0,
  );
});
test("lexical original-evidence fallback operates without a loaded model", async () => {
  const retriever = new PretrainedRetriever();
  const hits = await retriever.search(
    "没有提炼的细节",
    [message("raw", "保留没有提炼的细节。")],
    { limit: 5, mode: "lexical" },
  );
  assert.equal(hits[0].message.id, "raw");
  assert.equal(retriever.status.trained, false);
});
