import { test } from "node:test";
import assert from "node:assert/strict";
import { mockMessage } from "./fixtures.ts";
import type { EvidenceMessage } from "./types.ts";
import {
  fastClauseAdapter,
  validateFactSpans,
  extractFactSpans,
  factSpansToMemories,
  attachFactSpans,
  segmentEvidence,
  type FactSpan,
} from "./understanding-v37.ts";
const source = (
  id: string,
  content: string,
  patch: Partial<EvidenceMessage> = {},
): EvidenceMessage => ({
  ...mockMessage(id, content),
  version: 1,
  deletedAt: null,
  ...patch,
});
const claims = (messages: EvidenceMessage[]) =>
  fastClauseAdapter.propose(messages) as FactSpan[];

test("independent clauses carry different types and exact UTF16 spans", () => {
  const message = source("multi", "我买了卡，花了120元；我打算下月去旅行。");
  const result = validateFactSpans([message], claims([message]));
  assert.equal(result.accepted.length, 3);
  assert.deepEqual(
    result.accepted.map((claim) => claim.kind),
    ["experience", "fact", "plan"],
  );
  for (const claim of result.accepted)
    assert.equal(claim.text, message.content.slice(claim.start, claim.end));
  assert.equal(result.accepted[1].attribution, "same-message");
  assert.equal(result.accepted[1].contextSpans[0].messageId, message.id);
  assert(result.accepted.every((claim) => claim.candidate));
});
test("multiple comma offsets remain ordered after the segment cursor moves", () => {
  const message = source("offset", "我买了卡，花了120元，又买了笔。");
  const parts = segmentEvidence(message);
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map((part) => part.text),["我买了卡","花了120元","又买了笔"]);
  assert(parts[1].end <= parts[2].start);
});
test("astral characters do not convert UTF16 source offsets into codepoint offsets", () => {
  const message = source("unicode", "🌌我买了卡；花了120元。");
  const output = validateFactSpans([message], claims([message])).accepted;
  assert.equal(output.length, 2);
  assert.equal(output[1].start, message.content.indexOf("花"));
  assert.notEqual(
    output[1].start,
    Array.from(message.content.slice(0, output[1].start)).length,
  );
  assert.equal(
    validateFactSpans(
      [message],
      [
        {
          ...output[0],
          start: 1,
          text: message.content.slice(1, output[0].end),
        },
      ],
    ).accepted.length,
    0,
  );
});
test("negation remains within the complete supported proposition", () => {
  const message = source("negation", "我不喜欢加班，宁可早些回家。");
  const output = claims([message]);
  assert.equal(output.length, 1);
  assert.equal(output[0].text, message.content.slice(0,-1));
  assert.equal(output[0].kind, "view");
  assert.equal(
    validateFactSpans(
      [message],
      [{ ...output[0], start: 2, text: message.content.slice(2) }],
    ).accepted.length,
    0,
  );
});
test("explicit past and current viewpoints retain separate phases and contextual provenance", () => {
  const message = source(
    "phases",
    "以前我喜欢独自旅行，现在我更喜欢和朋友结伴。",
  );
  const output = validateFactSpans([message], claims([message])).accepted;
  assert.equal(output.length, 2);
  assert.deepEqual(
    output.map((claim) => claim.viewPhase),
    ["past", "current"],
  );
  assert(output.every((claim) => claim.kind === "view"));
  assert.equal(output[1].contextSpans[0].start, output[0].start);
  assert.equal(output[1].eventAt, message.eventAt);
});
test("implicit ownership stays deferred unless same-message or reply evidence supports it", () => {
  const unknown = source("unknown", "周四延迟结束。");
  const deferred = validateFactSpans([unknown], claims([unknown]));
  assert.equal(deferred.accepted.length, 0);
  assert.equal(deferred.deferred[0].subjectId, null);
  const question = source("question", "你买的卡花多少钱？", {
    role: "ai",
    subjectId: "ai:echo",
    recordedAt: "2025-12-01T10:00:00.000Z",
    eventAt: "2025-12-01T10:00:00.000Z",
  });
  const answer = source("answer", "花了120元。", {
    replyToId: question.id,
    sessionId: question.sessionId,
    recordedAt: "2025-12-01T10:01:00.000Z",
    eventAt: "2025-12-01T10:01:00.000Z",
  });
  const accepted = validateFactSpans(
    [question, answer],
    claims([question, answer]),
  ).accepted;
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0].attribution, "reply");
  assert.equal(accepted[0].subjectId, answer.subjectId);
  assert.equal(accepted[0].contextSpans[0].messageId, question.id);
  const memories = factSpansToMemories([question, answer], accepted);
  assert.deepEqual(memories[0].evidenceIds, [answer.id]);
  assert.deepEqual(memories[0].contextEvidenceIds, [question.id]);
});
test("third-party and same-name records cannot silently turn into speaker facts", () => {
  const person = source("registered", "我住在北站。", {
    sender: "陈禾",
    subjectId: "participant:chenhe",
    role: "participant",
  });
  const report = source("report", "陈禾买了卡。");
  const output = validateFactSpans(
    [person, report],
    claims([person, report]),
  ).accepted.find((claim) => claim.messageId === report.id)!;
  assert.equal(output.subjectId, person.subjectId);
  assert.equal(output.assertion, "unconfirmed");
  const duplicate = source("second", "我住在南站。", {
    sender: "陈禾",
    subjectId: "participant:other-chenhe",
    role: "participant",
  });
  const ambiguous = validateFactSpans(
    [person, duplicate, report],
    claims([person, duplicate, report]),
  );
  assert(!ambiguous.accepted.some((claim) => claim.messageId === report.id));
});
test("hypothesis, roleplay, dream and derived copies are not independent memory sources", () => {
  const messages = [
    source("hyp", "如果我买了卡，就去旅行。"),
    source("dream", "梦里我买了卡。"),
    source("role", "角色扮演：我买了卡。"),
    source("base", "我买了卡。"),
    source("derived", "我买了卡。", { parentIds: ["base"] }),
  ];
  const output = validateFactSpans(messages, claims(messages));
  assert.deepEqual(
    [...new Set(output.accepted.map((claim) => claim.messageId))],
    ["base"],
  );
});
test("semantic adapters can resolve a type without writing facts or changing metadata", async () => {
  const message = source("unresolved", "我从早到晚守在展馆入口。");
  const fast = await extractFactSpans([message]);
  assert.equal(fast.accepted.length, 0);
  assert.equal(fast.deferred[0].kind, "unresolved");
  const result = await extractFactSpans([message], {
    id: "mock-semantic-kind",
    propose() {
      return [{ ...fast.deferred[0], kind: "event" }];
    },
  });
  assert.equal(result.accepted[0].kind, "event");
  assert.equal(result.accepted[0].candidate, true);
  const forged = validateFactSpans(
    [message],
    [
      { ...result.accepted[0], subjectId: "user:invented" },
      { ...result.accepted[0], version: 9 },
      { ...result.accepted[0], recordedAt: "2000-01-01" },
    ],
  );
  assert.equal(forged.accepted.length, 0);
  assert.equal(forged.rejected.length, 3);
});
test("memory attachment binds current spans and preserves the candidate maturity boundary", () => {
  const message = source("memory", "我买了卡，花了120元。");
  const spans = validateFactSpans([message], claims([message])).accepted;
  const memories = factSpansToMemories([message], spans);
  assert.equal(memories.length, 2);
  assert.equal(attachFactSpans([message], memories, spans).memories.length, 2);
  assert.equal(
    attachFactSpans(
      [{ ...message, version: 2, content: "我没有买卡。" }],
      memories,
      spans,
    ).memories.length,
    0,
  );
  assert.equal(
    validateFactSpans([message], [spans[0], spans[0]]).rejected.length,
    1,
  );
  assert.equal(
    validateFactSpans(
      [{ ...message, version: 2, deletedAt: "2026-11-18" }],
      spans,
    ).accepted.length,
    0,
  );
});
