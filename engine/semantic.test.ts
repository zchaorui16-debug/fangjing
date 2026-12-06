import test from "node:test";
import assert from "node:assert/strict";
import { mockMessage } from "./fixtures.ts";
import type { EvidenceMessage, MemoryRecord } from "./types.ts";
import {
  extractWithAdapter,
  localSemanticAdapter,
  semanticScores,
} from "./semantic.ts";
const now = "2025-12-31T23:59:00.000Z";
function message(
  id: string,
  content: string,
  patch: Partial<EvidenceMessage> = {},
): EvidenceMessage {
  return { ...mockMessage(id, content), version: 1, deletedAt: null, ...patch };
}
test("semantic proposals extend oral Chinese while remaining bounded candidates", () => {
  const messages = [
    message("oral", "最近咖啡我戒了，清淡一点更舒服。"),
    message("indirect", "我不太能接受太吵的环境。"),
    message("revision", "以前总看结果，现在更看重过程。"),
    message("emotion", "今天我有点丧，什么都不太想做。"),
    message("relative", "咱们下周末再去走走，说定了。"),
  ];
  const result = extractWithAdapter(messages, now);
  assert.equal(result.memories.length, 5);
  assert(
    result.memories.every(
      (memory) => memory.candidate && memory.confidence <= 0.65,
    ),
  );
  assert(result.memories.some((memory) => memory.kind === "plan"));
  assert(result.memories.some((memory) => memory.kind === "emotion"));
  assert(
    result.memories
      .find((memory) => memory.evidenceIds.includes("oral"))!
      .value.includes("戒了"),
  );
});
test("hypotheticals, jokes, sarcasm and summaries cannot become established claims", () => {
  const result = extractWithAdapter(
    [
      message("hyp", "如果我是一名作家，我会每天写作。"),
      message("joke", "我是一名作家，开玩笑的。"),
      message("sarcasm", "可真够聪明的，又忘记我喝什么。"),
      message("summary", "我是一名作家。", { role: "summary" }),
      message("copy", "我是一名作家。", { parentIds: ["old"] }),
    ],
    now,
  );
  assert.equal(result.memories.length, 0);
  assert.equal(result.rejected.length, 5);
});
test("ellipsis uses same-session previous turn without promoting the question as evidence", () => {
  const question = message("question", "饮料想喝哪种？", {
    role: "ai",
    subjectId: "ai:echo",
    sender: "回声",
    sessionId: "same",
    recordedAt: "2025-02-01T10:00:00.000Z",
  });
  const answer = message("answer", "就乌龙。", {
    sessionId: "same",
    eventAt: "2025-02-01T10:01:00.000Z",
    recordedAt: "2025-02-01T10:01:00.000Z",
  });
  const result = extractWithAdapter([question, answer], now);
  assert.equal(result.memories.length, 1);
  assert.deepEqual(result.memories[0].evidenceIds, ["answer"]);
  assert.deepEqual(
    (
      result.memories[0] as MemoryRecord & {
        contextEvidenceIds: string[];
      }
    ).contextEvidenceIds,
    ["question"],
  );
  assert.equal(extractWithAdapter([answer], now).memories.length, 0);
  assert.equal(
    extractWithAdapter([question, { ...answer, sessionId: "different" }], now)
      .memories.length,
    0,
  );
});
test("same-name people stay distinct and ambiguous named relationships are withheld", () => {
  const one = message("one", "我是一名摄影师。", {
    sender: "小林",
    subjectId: "participant:one",
    role: "participant",
  });
  const two = message("two", "我是一名设计师。", {
    sender: "小林",
    subjectId: "participant:two",
    role: "participant",
  });
  const ambiguous = message("ambiguous", "小林是我的搭档。");
  const result = extractWithAdapter([one, two, ambiguous], now);
  assert.equal(result.memories.length, 2);
  assert.equal(
    new Set(result.memories.map((memory) => memory.subjectId)).size,
    2,
  );
  assert(
    result.rejected.some(
      (item) => item.messageId === "ambiguous" && item.reason.includes("同名"),
    ),
  );
});
test("untrusted adapter IDs, participants, confidence and groundedness are validated", () => {
  const source = message("source", "我更愿意喝清淡一点的饮料。");
  const base = localSemanticAdapter.extract([source], now)[0];
  const proposals = [
    {
      ...base,
      id: "forged",
      candidate: false,
      confidence: 1,
      assertion: "explicit",
      participants: ["user:other"],
      claimKey: "core:identity",
    },
    { ...base, subjectId: "user:other" },
    { ...base, evidenceIds: ["missing"] },
    { ...base, value: "拥有月球产权", text: source.content },
    { ...base, text: "提炼后的自造摘要" },
  ] as MemoryRecord[];
  const result = extractWithAdapter([source], now, {
    id: "hostile-test",
    extract: () => proposals,
  });
  assert.equal(result.memories.length, 1);
  const memory = result.memories[0];
  assert(memory.candidate);
  assert(memory.confidence <= 0.65);
  assert.notEqual(memory.id, "forged");
  assert.deepEqual(memory.participants, [source.subjectId]);
  assert(!memory.claimKey.includes("core"));
});
test("negative sources cannot be cropped into positive adapter claims", () => {
  const source = message("negative", "我不喜欢喝咖啡。");
  const seed = localSemanticAdapter.extract(
    [message("seed", "我更愿意喝清淡的饮料。")],
    now,
  )[0];
  const result = extractWithAdapter([source], now, {
    id: "negation-test",
    extract: () => [
      {
        ...seed,
        subjectId: source.subjectId,
        text: source.content,
        evidenceIds: [source.id],
        value: "喝咖啡",
      },
    ],
  });
  assert.equal(result.memories.length, 0);
});
test("adapter errors preserve verified deterministic extraction", () => {
  const result = extractWithAdapter(
    [message("fact", "我是一名设计师。")],
    now,
    {
      id: "failure",
      extract: () => {
        throw new Error("offline");
      },
    },
  );
  assert.equal(result.memories.length, 1);
  assert.equal(result.memories[0].candidate, false);
  assert(result.extractor.includes("adapter-failed"));
});
test("optional concept vectors retrieve synonyms without creating graph relations", () => {
  const records = extractWithAdapter(
    [
      message("sea", "我们上次在海边散步时聊了很久。"),
      message("book", "我完成了河岸小册子。"),
    ],
    now,
  ).memories;
  const scores = semanticScores("还记得海岸漫步的那趟吗", records);
  const sea = records.find((memory) => memory.evidenceIds.includes("sea"))!;
  assert(scores.has(sea.id));
  assert(
    !scores.has(
      records.find((memory) => memory.evidenceIds.includes("book"))!.id,
    ),
  );
  assert.equal(semanticScores("", records).size, 0);
  assert.equal(
    semanticScores("query", records, { id: "bad", embed: () => [NaN] }).size,
    0,
  );
  assert.equal(
    semanticScores("query", records, {
      id: "offline",
      embed: () => {
        throw new Error("offline");
      },
    }).size,
    0,
  );
});
