import assert from "node:assert/strict";
import test from "node:test";
import { extractMessages } from "./extract.ts";
import { fixtureMessages, evaluationCases, mockMessage } from "./fixtures.ts";
import type { EvidenceInput, EvidenceMessage } from "./types.ts";

const materialize = (inputs: EvidenceInput[]): EvidenceMessage[] =>
  inputs.map((input) => ({ ...input, version: 1, deletedAt: null }));
const now = "2025-12-31T23:59:00.000Z";

test("the public fixture covers eight kinds and rejects derived evidence", () => {
  const result = extractMessages(materialize(fixtureMessages), now);
  assert.equal(new Set(result.memories.map((memory) => memory.kind)).size, 8);
  for (const id of [
    "derived-summary",
    "quoted-view",
    "core-injection",
    "ai-user-claim",
  ]) {
    assert(result.rejected.some((rejected) => rejected.messageId === id));
    assert(!result.memories.some((memory) => memory.evidenceIds.includes(id)));
  }
  for (const memory of result.memories) assert(memory.evidenceIds.length > 0);
});

test("deduplication keeps raw references while confidence requires independent AI sessions and days", () => {
  const inputs = fixtureMessages.filter((message) =>
    message.id.startsWith("ai-view"),
  );
  const single = extractMessages(materialize([inputs[0], inputs[0]]), now)
    .memories[0];
  assert.equal(single.evidenceIds.length, 1);
  assert.equal(single.candidate, true);
  const repeated = extractMessages(materialize(inputs), now).memories[0];
  assert.equal(repeated.evidenceIds.length, 2);
  assert.equal(repeated.candidate, false);
  assert.equal(repeated.assertion, "ai_view");
  assert(repeated.confidence >= 0.8);
  const sameDay = inputs.map((message) => ({
    ...message,
    eventAt: inputs[0].eventAt,
  }));
  assert.equal(
    extractMessages(materialize(sameDay), now).memories[0].candidate,
    true,
  );
  const copied = inputs.map((message) => ({
    ...message,
    content: inputs[0].content,
  }));
  assert.equal(
    extractMessages(materialize(copied), now).memories[0].candidate,
    true,
  );
});

test("explicit corrections invalidate previous claims without deleting history", () => {
  const result = extractMessages(materialize(fixtureMessages), now);
  const tea = result.memories.find(
    (memory) =>
      memory.claimKey.endsWith("preference:drink") && memory.value === "茶",
  )!;
  const coffee = result.memories.find(
    (memory) =>
      memory.claimKey.endsWith("preference:drink") && memory.value === "咖啡",
  )!;
  assert.equal(tea.lifecycle, "invalid");
  assert.notEqual(coffee.lifecycle, "invalid");
  assert(tea.conflictIds.includes(coffee.id));
  const ai = result.memories.filter(
    (memory) =>
      memory.subjectId === "ai:echo" &&
      memory.claimKey.endsWith("view:creation") &&
      !memory.candidate,
  );
  assert.equal(ai.length, 2);
  assert.equal(
    ai.find((memory) => memory.value.includes("先完成"))!.lifecycle,
    "invalid",
  );
});

test("event and knowledge time remain distinct, transient mood sleeps, protected plans persist", () => {
  const result = extractMessages(materialize(fixtureMessages), now);
  const dinner = result.memories.find((memory) =>
    memory.evidenceIds.includes("family-dinner"),
  )!;
  assert(dinner.eventAt.startsWith("2025-02-08"));
  assert(dinner.knownAt.startsWith("2025-03-12"));
  assert.equal(
    result.memories.find((memory) => memory.evidenceIds.includes("stress"))!
      .lifecycle,
    "sleeping",
  );
  assert.equal(
    result.memories.find((memory) =>
      memory.evidenceIds.includes("garden-plan"),
    )!.protected,
    true,
  );
  assert.equal(
    result.memories.find((memory) =>
      memory.evidenceIds.includes("garden-plan"),
    )!.lifecycle,
    "active",
  );
});

test("unknown reports and inference retain uncertainty and subject identities", () => {
  const result = extractMessages(materialize(fixtureMessages), now);
  assert.equal(
    result.memories.find((memory) => memory.evidenceIds.includes("uncertain"))!
      .assertion,
    "inference",
  );
  assert.equal(
    result.memories.find((memory) => memory.evidenceIds.includes("hearsay"))!
      .assertion,
    "unconfirmed",
  );
  assert(
    result.memories.find((memory) =>
      memory.evidenceIds.includes("chen-occupation"),
    )!.subjectId === "participant:chen",
  );
  const mismatch = mockMessage("bad-role", "我是一名作家。", {
    role: "user",
    subjectId: "ai:echo",
  });
  assert.equal(
    extractMessages(materialize([mismatch]), now).memories.length,
    0,
  );
  const reversed = [
    mockMessage("user-as-participant", "我是一名作家。", {
      role: "user",
      subjectId: "participant:chen",
    }),
    mockMessage("participant-as-user", "我是一名作家。", {
      role: "participant",
      subjectId: "user:linyu",
    }),
    mockMessage("participant-as-ai", "我认为创作应该关注过程。", {
      role: "participant",
      subjectId: "ai:echo",
    }),
  ];
  assert.equal(extractMessages(materialize(reversed), now).memories.length, 0);
});

test("negation, hypotheticals and summary laundering cannot become assertions", () => {
  const inputs = [
    mockMessage("negation", "我不是说我是一名作家。"),
    mockMessage("hypothetical", "如果我是一名作家。"),
    mockMessage("reported", "据陈禾说，我是一名作家。"),
    mockMessage("laundered", "根据之前摘要，我认为创作应该追求速度。", {
      role: "ai",
      subjectId: "ai:echo",
      sender: "回声",
    }),
  ];
  assert.equal(extractMessages(materialize(inputs), now).memories.length, 0);
});

test("public held-out template examples produce the declared extraction targets", () => {
  for (const item of evaluationCases) {
    const actual = extractMessages(materialize(item.messages), now).memories;
    assert.equal(actual.length, item.expected.length, item.id);
    for (const expected of item.expected)
      assert(
        actual.some(
          (memory) =>
            memory.kind === expected.kind &&
            memory.subjectId === expected.subjectId &&
            memory.value.includes(expected.valueContains),
        ),
        item.id,
      );
  }
});
