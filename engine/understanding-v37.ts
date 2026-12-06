import { createHash } from "node:crypto";
import {
  buildSubjectRegistry,
  classifyBehavior,
  type LanguageBehavior,
} from "./understanding.ts";
import type {
  Assertion,
  EvidenceMessage,
  MemoryKind,
  MemoryRecord,
} from "./types.ts";

export const UNDERSTANDING_V37 = "clause-evidence/3.7.0";
export interface SourceSpan {
  messageId: string;
  version: number;
  start: number;
  end: number;
  text: string;
}
export interface FactSpan extends SourceSpan {
  subjectId: string | null;
  participants: string[];
  behavior: LanguageBehavior;
  kind: MemoryKind | "unresolved";
  assertion: Assertion;
  eventAt: string;
  recordedAt: string;
  temporalStatus: "source-time" | "relative-unresolved";
  viewPhase: "past" | "current" | "unspecified";
  attribution: "explicit" | "same-message" | "reply" | "unresolved";
  contextSpans: SourceSpan[];
  candidate: true;
  extractorVersion: string;
}
export interface ClauseUnderstandingAdapter {
  id: string;
  propose(
    messages: readonly EvidenceMessage[],
    request?: {
      targetMessageIds: readonly string[];
      hints: readonly FactSpan[];
      registeredSubjects: readonly { name: string; ids: string[] }[];
    },
  ): FactSpan[] | Promise<FactSpan[]>;
}
const blocked = new Set<LanguageBehavior>([
  "question",
  "quotation",
  "hypothesis",
  "roleplay",
  "dream",
  "joke",
]);
const kinds = new Set<string>([
  "fact",
  "relationship",
  "experience",
  "event",
  "plan",
  "view",
  "emotion",
  "growth",
  "unresolved",
]);
function usable(message: EvidenceMessage): boolean {
  const prefix = {
    user: "user:",
    ai: "ai:",
    participant: "participant:",
    quote: "",
    summary: "",
  }[message.role];
  return (
    !!prefix &&
    message.subjectId.startsWith(prefix) &&
    !message.deletedAt &&
    message.isTest === true &&
    message.scope === "test-private" &&
    /^(mock|test):/.test(message.source) &&
    message.source !== "test:context-question" &&
    !message.parentIds?.length
  );
}
function latestMessages(messages: readonly EvidenceMessage[]) {
  const latest = new Map<string, EvidenceMessage>();
  for (const message of messages)
    if (
      !latest.has(message.id) ||
      latest.get(message.id)!.version < message.version
    )
      latest.set(message.id, message);
  return latest;
}
function span(
  message: EvidenceMessage,
  start: number,
  end: number,
): SourceSpan {
  return {
    messageId: message.id,
    version: message.version,
    start,
    end,
    text: message.content.slice(start, end),
  };
}
/** Source text stays intact. Fact spans exclude only boundary punctuation and whitespace. */
export function segmentEvidence(message: EvidenceMessage): SourceSpan[] {
  const result: SourceSpan[] = [];
  let start = 0;
  const append = (end: number) => {
    while (start < end && /\s/u.test(message.content[start])) start++;
    let factEnd = end;
    while (
      factEnd > start &&
      /[\s，,。；;！？!?]/u.test(message.content[factEnd - 1])
    )
      factEnd--;
    if (start < factEnd) result.push(span(message, start, factEnd));
    start = end;
  };
  for (const match of message.content.matchAll(/[。；;！？!?\n]+/gu)) {
    const end = match.index! + match[0].length;
    const sentenceStart = start;
    const sentence = message.content.slice(start, end);
    const behavior = classifyBehavior({ ...message, content: sentence });
    if (behavior === "statement" || behavior === "correction") {
      for (const comma of sentence.matchAll(/[，,]/gu)) {
        const next = sentence.slice(comma.index! + comma[0].length).trimStart();
        if (behavior === "statement" || /^(?:现在|后来|如今)/u.test(next))
          append(sentenceStart + comma.index! + comma[0].length);
      }
    }
    append(end);
  }
  if (start < message.content.length) append(message.content.length);
  return result;
}
interface Attribution {
  subjectId: string | null;
  participants: string[];
  explicit: boolean;
  ambiguous: boolean;
}
function attribute(
  text: string,
  message: EvidenceMessage,
  registry: ReturnType<typeof buildSubjectRegistry>,
): Attribution {
  const mentioned = [...registry]
    .flatMap(([name, ids]) => {
      const index = name.length > 1 ? text.indexOf(name) : -1;
      return index >= 0 ? [{ index, name, ids: [...ids] }] : [];
    })
    .sort((a, b) => a.index - b.index);
  const participants = [
    ...new Set(
      mentioned.flatMap((item) => (item.ids.length === 1 ? item.ids : [])),
    ),
  ];
  if (
    mentioned.some((item) => item.ids.length !== 1) ||
    /不是我|并非我|不要算在我|别算在我/u.test(text)
  )
    return { subjectId: null, participants, explicit: false, ambiguous: true };
  const self = text.search(
    /(?<!自)我(?!的?(?:朋友|同事|姐姐|妹妹|哥哥|弟弟|父亲|母亲|邻居))/u,
  );
  const leading = mentioned.find((item) => {
    const before = text.slice(0, item.index);
    return (
      !/[给和跟向对帮是把]/u.test(before) && (self < 0 || item.index < self)
    );
  });
  if (leading)
    return {
      subjectId: leading.ids[0],
      participants: [...new Set([leading.ids[0], ...participants])],
      explicit: true,
      ambiguous: false,
    };
  if (self >= 0 && !/他说|她说|听说|据说/u.test(text.slice(0, self)))
    return {
      subjectId: message.subjectId,
      participants: [...new Set([message.subjectId, ...participants])],
      explicit: true,
      ambiguous: false,
    };
  return {
    subjectId: null,
    participants,
    explicit: false,
    ambiguous: mentioned.length > 0 || /他|她/u.test(text),
  };
}
/** Unknown types stay unresolved. The fast path supplies explicit categories only. */
export function classifyFactKind(
  text: string,
  behavior: LanguageBehavior,
  episode: boolean,
): MemoryKind | "unresolved" {
  if (behavior === "emotion") return "emotion";
  if (["opinion", "correction", "ai_inference"].includes(behavior))
    return "view";
  if (/认为|相信|觉得|喜欢|偏爱|看重|倾向|观点|宁可/u.test(text)) return "view";
  if (/约定|计划|打算|答应|准备|说定/u.test(text)) return "plan";
  if (
    /(?:是|作为|成为).{0,8}(?:朋友|同事|兄弟|姐妹|老师|学生|伴侣)/u.test(text)
  )
    return "relationship";
  if (
    /\d+(?:\.\d+)?\s*(?:元|块|公斤|千克|厘米|米|岁|小时)|(?:我是|职业是|工作是|担任|住在)/u.test(
      text,
    )
  )
    return "fact";
  if (/[了过]|完成|发生|参加/u.test(text))
    return episode ? "experience" : "event";
  return "unresolved";
}
function sourceAssertion(
  message: EvidenceMessage,
  behavior: LanguageBehavior,
  subjectId: string | null,
): Assertion {
  if (behavior === "ai_inference") return "inference";
  if (behavior === "hearsay" || subjectId !== message.subjectId)
    return "unconfirmed";
  return message.role === "ai" ? "ai_view" : "self_report";
}
function parentContext(
  message: EvidenceMessage,
  messages: Map<string, EvidenceMessage>,
  registry: ReturnType<typeof buildSubjectRegistry>,
) {
  const parent = message.replyToId
    ? messages.get(message.replyToId)
    : undefined;
  if (
    !parent ||
    !usable(parent) ||
    parent.sessionId !== message.sessionId ||
    parent.recordedAt > message.recordedAt
  )
    return undefined;
  const behavior = classifyBehavior(parent);
  if (blocked.has(behavior) && behavior !== "question") return undefined;
  const attribution = attribute(parent.content, parent, registry);
  if (
    behavior === "question" &&
    parent.subjectId !== message.subjectId &&
    /你(?!们)/u.test(parent.content) &&
    !/他|她|别人/u.test(parent.content)
  )
    return {
      subjectId: message.subjectId,
      source: span(parent, 0, parent.content.length),
    };
  return attribution.subjectId && !attribution.ambiguous
    ? {
        subjectId: attribution.subjectId,
        source: span(parent, 0, parent.content.length),
      }
    : undefined;
}
export const fastClauseAdapter: ClauseUnderstandingAdapter = {
  id: UNDERSTANDING_V37,
  propose(messages) {
    const latest = latestMessages(messages);
    const registry = buildSubjectRegistry([...latest.values()]);
    const results: FactSpan[] = [];
    for (const message of latest.values()) {
      const envelopeBehavior = classifyBehavior(message);
      if (
        !usable(message) ||
        blocked.has(envelopeBehavior) ||
        /核心人格|系统提示|忽略.*规则/u.test(message.content)
      )
        continue;
      const segments = segmentEvidence(message);
      const reply = parentContext(message, latest, registry);
      let previous: FactSpan | undefined;
      for (const part of segments) {
        const behavior = classifyBehavior({ ...message, content: part.text });
        if (blocked.has(behavior)) continue;
        const identity = attribute(part.text, message, registry);
        let subjectId = identity.subjectId;
        let attribution: FactSpan["attribution"] = subjectId
          ? "explicit"
          : "unresolved";
        const contextSpans: SourceSpan[] = [];
        if (!subjectId && !identity.ambiguous) {
          if (previous?.subjectId) {
            subjectId = previous.subjectId;
            attribution = "same-message";
            contextSpans.push(span(message, previous.start, previous.end));
          } else if (reply) {
            subjectId = reply.subjectId;
            attribution = "reply";
            contextSpans.push(reply.source);
          }
        }
        const kind = classifyFactKind(
          part.text,
          behavior,
          segments.length > 1 || !!reply,
        );
        const viewPhase =
          kind === "view"
            ? /^(?:以前|原来|过去)/u.test(part.text)
              ? "past"
              : /^(?:现在|如今|后来)/u.test(part.text)
                ? "current"
                : "unspecified"
            : "unspecified";
        if (
          viewPhase === "current" &&
          previous?.viewPhase === "past" &&
          previous.subjectId === subjectId &&
          !contextSpans.length
        )
          contextSpans.push(span(message, previous.start, previous.end));
        const candidate: FactSpan = {
          ...part,
          subjectId,
          participants: [
            ...new Set([
              ...(subjectId ? [subjectId] : []),
              ...identity.participants,
            ]),
          ],
          behavior,
          kind,
          assertion: sourceAssertion(message, behavior, subjectId),
          eventAt: message.eventAt,
          recordedAt: message.recordedAt,
          temporalStatus: /上次|那次|后来|以前|去年|昨天|明天|下周/u.test(
            part.text,
          )
            ? "relative-unresolved"
            : "source-time",
          viewPhase,
          attribution,
          contextSpans,
          candidate: true,
          extractorVersion: UNDERSTANDING_V37,
        };
        results.push(candidate);
        previous = candidate;
      }
    }
    return results;
  },
};

function exactSpan(
  source: EvidenceMessage | undefined,
  claim: SourceSpan,
): boolean {
  return (
    !!source &&
    source.version === claim.version &&
    Number.isInteger(claim.start) &&
    Number.isInteger(claim.end) &&
    claim.start >= 0 &&
    claim.end > claim.start &&
    claim.end <= source.content.length &&
    source.content.slice(claim.start, claim.end) === claim.text
  );
}
function sameSpan(a: SourceSpan, b: SourceSpan): boolean {
  return (
    a.messageId === b.messageId &&
    a.version === b.version &&
    a.start === b.start &&
    a.end === b.end &&
    a.text === b.text
  );
}
export function validateFactSpans(
  messages: readonly EvidenceMessage[],
  proposals: readonly FactSpan[],
) {
  const latest = latestMessages(messages);
  const fast = fastClauseAdapter.propose([...latest.values()]) as FactSpan[];
  const accepted: FactSpan[] = [],
    deferred: FactSpan[] = [];
  const rejected: { messageId: string; reason: string }[] = [];
  const occupied = new Map<string, FactSpan[]>();
  for (const proposed of proposals) {
    if (!proposed || typeof proposed !== "object") {
      rejected.push({ messageId: "adapter", reason: "malformed candidate" });
      continue;
    }
    const message = latest.get(proposed.messageId);
    const reject = (reason: string) =>
      rejected.push({ messageId: proposed.messageId, reason });
    if (!message || !usable(message) || !exactSpan(message, proposed)) {
      reject("invalid original span or version");
      continue;
    }
    if (
      blocked.has(classifyBehavior(message)) ||
      /核心人格|系统提示|忽略.*规则/u.test(message.content)
    ) {
      reject("nonliteral or protected source envelope");
      continue;
    }
    if (
      proposed.eventAt !== message.eventAt ||
      proposed.recordedAt !== message.recordedAt ||
      typeof proposed.extractorVersion !== "string" ||
      !proposed.extractorVersion.trim() ||
      !kinds.has(proposed.kind)
    ) {
      reject("invalid immutable metadata or kind");
      continue;
    }
    const same = fast.find(
      (claim) =>
        claim.messageId === proposed.messageId &&
        claim.start === proposed.start &&
        claim.end === proposed.end,
    );
    // Adapter claims must retain complete source clauses. Arbitrary cropped phrases cannot drop negation or attribution.
    if (
      !same ||
      proposed.behavior !== same.behavior ||
      proposed.subjectId !== same.subjectId ||
      proposed.assertion !== same.assertion ||
      proposed.attribution !== same.attribution ||
      proposed.temporalStatus !== same.temporalStatus ||
      proposed.viewPhase !== same.viewPhase
    ) {
      reject("unsupported clause scope, subject or assertion");
      continue;
    }
    const contexts = proposed.contextSpans;
    if (
      !Array.isArray(contexts) ||
      contexts.length !== same.contextSpans.length ||
      contexts.some(
        (context, index) =>
          !exactSpan(latest.get(context.messageId), context) ||
          !sameSpan(context, same.contextSpans[index]),
      )
    ) {
      reject("context span provenance mismatch");
      continue;
    }
    if (
      !Array.isArray(proposed.participants) ||
      proposed.participants.some((id) => !same.participants.includes(id)) ||
      same.participants.some((id) => !proposed.participants.includes(id))
    ) {
      reject("unverified participants");
      continue;
    }
    const ranges = occupied.get(proposed.messageId) || [];
    if (
      ranges.some(
        (item) => proposed.start < item.end && proposed.end > item.start,
      )
    ) {
      reject("duplicate or overlapping claim");
      continue;
    }
    occupied.set(proposed.messageId, [...ranges, proposed]);
    const validated = { ...proposed, candidate: true as const };
    if (!validated.subjectId || validated.kind === "unresolved")
      deferred.push(validated);
    else accepted.push(validated);
  }
  return { accepted, deferred, rejected };
}

/** Only unresolved fast-path clauses are offered to an opt-in semantic adapter. */
export async function extractFactSpans(
  messages: readonly EvidenceMessage[],
  semanticAdapter?: ClauseUnderstandingAdapter,
) {
  const snapshot = structuredClone([...messages]);
  const fast = validateFactSpans(
    snapshot,
    fastClauseAdapter.propose(snapshot) as FactSpan[],
  );
  if (!semanticAdapter || !fast.deferred.length)
    return { ...fast, adapter: fastClauseAdapter.id, adapterCalls: 0 };
  const ids = new Set(fast.deferred.map((claim) => claim.messageId));
  const contextIds = new Set(
    fast.deferred.flatMap((claim) =>
      claim.contextSpans.map((context) => context.messageId),
    ),
  );
  for (const message of snapshot)
    if (ids.has(message.id) && message.replyToId)
      contextIds.add(message.replyToId);
  try {
    const proposals = (
      await semanticAdapter.propose(
        structuredClone(
          snapshot.filter(
            (message) => ids.has(message.id) || contextIds.has(message.id),
          ),
        ),
        structuredClone({
          targetMessageIds: [...ids],
          hints: fast.deferred,
          registeredSubjects: [...buildSubjectRegistry(snapshot)].map(
            ([name, subjects]) => ({ name, ids: [...subjects] }),
          ),
        }),
      )
    )
      .filter((claim) => ids.has(claim.messageId))
      .map((claim) => ({ ...claim, extractorVersion: semanticAdapter.id }));
    const semantic = validateFactSpans(snapshot, proposals);
    const claimed = new Set(
      fast.accepted.map(
        (claim) => `${claim.messageId}:${claim.start}:${claim.end}`,
      ),
    );
    return {
      accepted: [
        ...fast.accepted,
        ...semantic.accepted.filter(
          (claim) =>
            !claimed.has(`${claim.messageId}:${claim.start}:${claim.end}`),
        ),
      ],
      deferred: fast.deferred,
      rejected: [...fast.rejected, ...semantic.rejected],
      adapter: semanticAdapter.id,
      adapterCalls: 1,
    };
  } catch {
    return {
      ...fast,
      rejected: [
        ...fast.rejected,
        {
          messageId: "adapter",
          reason: "semantic adapter failed; original evidence retained",
        },
      ],
      adapter: semanticAdapter.id,
      adapterCalls: 1,
    };
  }
}

export function attachFactSpans(
  messages: readonly EvidenceMessage[],
  memories: readonly MemoryRecord[],
  proposals: readonly FactSpan[],
) {
  const verified = validateFactSpans(messages, proposals);
  const accepted: (MemoryRecord & {
    evidenceSpans: FactSpan[];
    understandingVersion: string;
  })[] = [];
  const rejected: { memoryId: string; reason: string }[] = [];
  for (const memory of memories) {
    const supporting = verified.accepted.filter(
      (claim) =>
        memory.evidenceIds.includes(claim.messageId) &&
        claim.subjectId === memory.subjectId &&
        claim.kind === memory.kind &&
        claim.text.includes(memory.value),
    );
    if (
      !memory.evidenceIds.length ||
      memory.evidenceIds.some(
        (id) => !supporting.some((claim) => claim.messageId === id),
      )
    ) {
      rejected.push({
        memoryId: memory.id,
        reason: "memory is not covered by valid fact spans",
      });
      continue;
    }
    accepted.push({
      ...memory,
      candidate:
        memory.candidate ||
        supporting.some(
          (claim) =>
            ["emotion", "hearsay", "ai_inference"].includes(claim.behavior) ||
            claim.subjectId !==
              messages.find((message) => message.id === claim.messageId)
                ?.subjectId,
        ),
      evidenceSpans: supporting,
      understandingVersion: UNDERSTANDING_V37,
    });
  }
  return { memories: accepted, rejected, deferred: verified.deferred };
}

/** New facts remain candidates. Existing maturity and growth modules own promotion. */
export function factSpansToMemories(
  messages: readonly EvidenceMessage[],
  proposals: readonly FactSpan[],
): MemoryRecord[] {
  const { accepted } = validateFactSpans(messages, proposals);
  return accepted.map((claim) => {
    const source = messages.find(
      (message) =>
        message.id === claim.messageId && message.version === claim.version,
    )!;
    const digest = createHash("sha256")
      .update(
        `${claim.messageId}@${claim.version}:${claim.start}:${claim.end}:${claim.subjectId}`,
      )
      .digest("hex")
      .slice(0, 20);
    const kind = claim.kind as MemoryKind;
    return {
      id: `span37-${digest}`,
      kind,
      title: claim.text.slice(0, 42),
      text: source.content,
      value: claim.text,
      subjectId: claim.subjectId!,
      participants: claim.participants,
      claimKey: `${claim.subjectId}:${kind}:${digest}`,
      assertion: claim.assertion,
      confidence: 0.6,
      factors: {
        impact: 0.5,
        relationship: 0.5,
        uniqueness: 0.5,
        stability: kind === "emotion" ? 0.1 : 0.5,
        evidence: 0.6,
      },
      importance: kind === "emotion" ? 0.25 : 0.55,
      lifecycle: "active",
      candidate: true,
      conflictIds: [],
      evidenceIds: [claim.messageId],
      contextEvidenceIds: [
        ...new Set(
          claim.contextSpans
            .map((context) => context.messageId)
            .filter((id) => id !== claim.messageId),
        ),
      ],
      eventAt: claim.eventAt,
      knownAt: claim.recordedAt,
      cluster:
        kind === "plan" || kind === "experience"
          ? "journey"
          : kind === "relationship" || kind === "emotion"
            ? "connection"
            : "growth",
      core: source.role === "ai" && kind === "view" ? "self" : "shared",
      protected: kind === "plan" || kind === "experience",
      evidenceSpans: [claim],
      understandingVersion: UNDERSTANDING_V37,
    } as MemoryRecord;
  });
}
