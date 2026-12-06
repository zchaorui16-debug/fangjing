import test from "node:test";
import assert from "node:assert/strict";
import { mockMessage } from "./fixtures.ts";
import type { EvidenceMessage, MemoryRecord } from "./types.ts";
import {
  analyzeMessage,
  buildSubjectRegistry,
  classifyBehavior,
  conservativeUnderstanding,
  filterAndAttach,
  validateCandidates,
} from "./understanding.ts";
function source(
  id: string,
  content: string,
  patch: Partial<EvidenceMessage> = {},
): EvidenceMessage {
  return { ...mockMessage(id, content), version: 1, deletedAt: null, ...patch };
}
function memory(
  message: EvidenceMessage,
  patch: Partial<MemoryRecord> = {},
): MemoryRecord {
  return {
    id: "memory",
    kind: "view",
    title: message.content,
    text: message.content,
    subjectId: message.subjectId,
    participants: [message.subjectId],
    claimKey: `${message.subjectId}:view:test`,
    value: message.content,
    assertion: message.role === "ai" ? "ai_view" : "self_report",
    confidence: 0.9,
    factors: {
      impact: 0.5,
      relationship: 0.5,
      uniqueness: 0.5,
      stability: 0.5,
      evidence: 0.9,
    },
    importance: 0.5,
    lifecycle: "active",
    candidate: false,
    conflictIds: [],
    evidenceIds: [message.id],
    eventAt: message.eventAt,
    knownAt: message.recordedAt,
    cluster: "growth",
    core: "shared",
    protected: false,
    ...patch,
  };
}
test("language acts distinguish protected nonliteral speech from direct statements", () => {
  const cases = [
    ["我是一名木匠。", "statement"],
    ["我觉得安静比热闹更好。", "opinion"],
    ["我更正一下，上次时间说错了。", "correction"],
    ["我没有去过那座城。", "negation"],
    ["你还记得去港口的事吗？", "question"],
    ["引用：我是一名船长。", "quotation"],
    ["假如我是一名船长就好了。", "hypothesis"],
    ["角色扮演，我是一名船长。", "roleplay"],
    ["我梦见自己是一名船长。", "dream"],
    ["我可真够聪明的，开玩笑呢。", "joke"],
    ["我今天感到疲惫。", "emotion"],
    ["我听说有人离职了。", "hearsay"],
  ];
  for (const [text, expected] of cases)
    assert.equal(classifyBehavior(source("act", text)), expected, text);
  assert.equal(
    classifyBehavior(
      source("ai", "我猜她可能更喜欢独处。", {
        role: "ai",
        subjectId: "ai:echo",
      }),
    ),
    "ai_inference",
  );
});
test("roleplay, dreams, quotes, jokes, hypotheses and questions produce no durable proposals", () => {
  for (const text of [
    "我梦见我是一名医师。",
    "角色扮演：我是一名医师。",
    "引用：我是一名医师。",
    "如果我是一名医师。",
    "我是一名医师，才怪。",
    "我是一名医师吗？",
  ]) {
    const message = source("unsafe", text);
    assert.equal(conservativeUnderstanding.propose([message]).length, 0, text);
    assert.equal(
      filterAndAttach([message], [memory(message)]).memories.length,
      0,
      text,
    );
  }
});
test("explicit third party requires a unique metadata identity and remains unconfirmed", () => {
  const other = source("other", "我是一名技师。", {
    sender: "小岚",
    subjectId: "participant:lan",
    role: "participant",
  });
  const report = source("report", "小岚在旧城工作。 ");
  assert.equal(analyzeMessage(report).subjectId, undefined);
  const registry = buildSubjectRegistry([other, report]);
  const analysis = analyzeMessage(report, registry);
  assert.equal(analysis.subjectId, "participant:lan");
  assert.equal(analysis.assertion, "unconfirmed");
  assert.equal(analysis.canMature, false);
  assert.equal(
    filterAndAttach([other, report], [memory(report)]).memories.length,
    0,
  );
  const correct = filterAndAttach(
    [other, report],
    [memory(report, { subjectId: "participant:lan" })],
  ).memories[0];
  assert.equal(correct.subjectId, "participant:lan");
  assert.equal(correct.candidate, true);
});
test("same-name and denied ownership cannot silently resolve to speaker", () => {
  const a = source("a", "我在海城。", {
    sender: "小岚",
    subjectId: "participant:a",
    role: "participant",
  });
  const b = source("b", "我在山城。", {
    sender: "小岚",
    subjectId: "participant:b",
    role: "participant",
  });
  const report = source("r", "小岚是我的朋友。");
  assert.equal(
    analyzeMessage(report, buildSubjectRegistry([a, b, report])).eligible,
    false,
  );
  for (const text of [
    "不是我，是小岚搬家了。",
    "我朋友搬家了。",
    "我的同事长期喜欢喝茶。",
  ])
    assert.equal(analyzeMessage(source("r", text)).eligible, false, text);
});
test("span verifier binds UTF16 positions, version, identity and both source times", () => {
  const message = source("utf16", "我喜欢🌌，这个符号代表安静。");
  const proposal = conservativeUnderstanding.propose([message])[0];
  assert.equal(proposal.end, message.content.length);
  assert.equal(validateCandidates([message], [proposal]).accepted.length, 1);
  for (const patch of [
    { start: -1 },
    { end: message.content.length + 1 },
    { end: Array.from(message.content).length },
    { version: 2 },
    { subjectId: "user:other" },
    { eventAt: "2000-01-01T00:00:00Z" },
    { recordedAt: "2000-01-01T00:00:00Z" },
    { text: "我喜欢热闹。" },
  ]) {
    assert.equal(
      validateCandidates([message], [{ ...proposal, ...patch }]).accepted
        .length,
      0,
    );
  }
  assert.equal(
    validateCandidates(
      [{ ...message, version: 2, content: "我更喜欢安静。" }],
      [proposal],
    ).accepted.length,
    0,
  );
});
test("overlap is rejected and adapter cannot promote its own new candidates", () => {
  const message = source("overlap", "我喜欢安静。");
  const proposal = conservativeUnderstanding.propose([message])[0];
  const result = validateCandidates(
    [message],
    [{ ...proposal, candidate: false }, proposal],
  );
  assert.equal(result.accepted.length, 1);
  assert.equal(result.accepted[0].candidate, true);
  assert.equal(result.rejected[0].reason, "overlapping evidence span");
});
test("temporary emotion and AI inference never become stable persona through old records", () => {
  const emotion = source("emotion", "我今天感到焦虑。", {
    role: "ai",
    subjectId: "ai:echo",
  });
  const inference = source("inference", "我猜用户可能更喜欢独处。", {
    role: "ai",
    subjectId: "ai:echo",
  });
  const temporary = filterAndAttach(
    [emotion],
    [memory(emotion, { kind: "growth" })],
  ).memories[0];
  assert.equal(temporary.kind, "emotion");
  assert.equal(temporary.candidate, true);
  const guess = filterAndAttach([inference], [memory(inference)]).memories[0];
  assert.equal(guess.assertion, "inference");
  assert.equal(guess.candidate, true);
});
test("literal support preserves negation, source provenance, old maturity and independent evidence", () => {
  const correction = source("correction", "更正，我是一名摄影师。");
  assert.equal(analyzeMessage(correction).canMature, true);
  const corrected = filterAndAttach(
    [correction],
    [memory(correction, { kind: "fact", value: "摄影师" })],
  ).memories[0];
  assert.equal(corrected.candidate, false);
  const message = source("direct", "我长期喜欢安静。");
  const accepted = filterAndAttach([message], [memory(message)]).memories[0];
  assert.equal(accepted.candidate, false);
  assert.equal(accepted.evidenceSpans[0].version, 1);
  assert.equal(accepted.evidenceSpans[0].recordedAt, message.recordedAt);
  const denied = source("denied", "我不喜欢咖啡。");
  assert.equal(
    filterAndAttach([denied], [memory(denied, { value: "咖啡" })]).memories
      .length,
    0,
  );
  for (const patch of [
    { deletedAt: "2025-12-01" },
    { role: "summary" as const },
    { parentIds: ["parent"] },
    { source: "test:context-question" },
  ]) {
    const invalid = { ...message, ...patch };
    assert.equal(
      filterAndAttach([invalid], [memory(invalid)]).memories.length,
      0,
    );
  }
});
