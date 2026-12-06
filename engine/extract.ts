import { createHash } from "node:crypto";
import type {
  Assertion,
  EvidenceMessage,
  ExtractionResult,
  MemoryKind,
  MemoryRecord,
} from "./types.ts";

interface Claim {
  kind: MemoryKind;
  slot: string;
  value: string;
  cluster: MemoryRecord["cluster"];
  participants?: string[];
}
const people: Record<string, string> = {
  林屿: "user:linyu",
  回声: "ai:echo",
  陈禾: "participant:chen",
  林遥: "participant:yao",
};
export const EXTRACTOR_VERSION = "zh-explicit-rules/1.0";
export const EXTRACTION_SCOPE =
  "确定性中文自述模板，覆盖职业、饮品偏好、明确关系、共同经历、完成事件、计划、创作观点、临时情绪与交流模式。其他表达返回未识别，需扩展规则或接入独立模型适配器。";
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 20);
const clean = (value: string) => value.trim().replace(/[。！!，,；;]+$/u, "");

function recognize(sentence: string): Claim | undefined {
  let match: RegExpMatchArray | null;
  if (
    (match = sentence.match(/(?:我的职业是|我是一名|我从事)([^，。；]{1,30})/u))
  )
    return {
      kind: "fact",
      slot: "occupation",
      value: clean(match[1]),
      cluster: "growth",
    };
  if (
    (match = sentence.match(
      /我(?:长期)?(?:喜欢喝|偏爱喝|喜欢|偏爱)(普洱茶|花茶|茶|咖啡|白开水|可可)(?:[，。；]|$)/u,
    ))
  )
    return {
      kind: "view",
      slot: "preference:drink",
      value: match[1],
      cluster: "growth",
    };
  if ((match = sentence.match(/(林遥|陈禾|林屿|回声)是我的([^，。；]{1,20})/u)))
    return {
      kind: "relationship",
      slot: `relationship:${people[match[1]]}`,
      value: clean(match[2]),
      participants: [people[match[1]]],
      cluster: "connection",
    };
  if (
    (match = sentence.match(/我和(林遥|陈禾|林屿|回声)一起([^，。；]{2,65})/u))
  )
    return {
      kind: "experience",
      slot: `experience:${clean(match[2])}`,
      value: `${match[1]}一起${clean(match[2])}`,
      participants: [people[match[1]]],
      cluster: "journey",
    };
  if ((match = sentence.match(/(?:我计划|我们约定|我约定)([^，。；]{3,80})/u)))
    return {
      kind: "plan",
      slot: `plan:${clean(match[1])}`,
      value: clean(match[1]),
      cluster: "journey",
    };
  if (
    (match = sentence.match(
      /(?:我今天|今天我|我)(?:已经)?完成了([^，。；]{2,60})/u,
    ))
  )
    return {
      kind: "event",
      slot: `event:${clean(match[1])}`,
      value: clean(match[1]),
      cluster: "creation",
    };
  if (
    (match = sentence.match(
      /(?:我认为|我修正关于创作的观点[：:]|我现在认为)(创作[^。；]{2,80})/u,
    ))
  )
    return {
      kind: "view",
      slot: "view:creation",
      value: clean(match[1]),
      cluster: "creation",
    };
  if ((match = sentence.match(/在长期交流中[，,]?我会([^，。；]{2,60})/u)))
    return {
      kind: "growth",
      slot: "growth:dialogue",
      value: clean(match[1]),
      cluster: "growth",
    };
  if (
    (match = sentence.match(
      /我(?:今天|现在|暂时)?(?:感到|觉得很)(焦虑|开心|难过|平静|疲惫|愤怒)/u,
    ))
  )
    return {
      kind: "emotion",
      slot: "emotion",
      value: match[1],
      cluster: "connection",
    };
  return undefined;
}

/** Each assertion keeps its speaker and raw evidence. Summaries never support a claim. */
export function extractMessages(
  messages: EvidenceMessage[],
  now: string,
): ExtractionResult {
  const rejected: ExtractionResult["rejected"] = [];
  const merged = new Map<string, MemoryRecord>();
  const support = new Map<string, EvidenceMessage[]>();
  const revisions = new Set<string>();
  const latest = new Map<string, EvidenceMessage>();
  for (const message of messages) {
    if (
      !latest.has(message.id) ||
      latest.get(message.id)!.version < message.version
    )
      latest.set(message.id, message);
  }
  for (const message of [...latest.values()].sort(
    (a, b) =>
      a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id),
  )) {
    const reject = (reason: string) =>
      rejected.push({ messageId: message.id, reason });
    if (message.deletedAt) continue;
    if (
      !message.isTest ||
      message.scope !== "test-private" ||
      !/^(mock|test):/u.test(message.source)
    ) {
      reject("仅接受独立测试证据");
      continue;
    }
    if (
      ["quote", "summary"].includes(message.role) ||
      message.parentIds?.length
    ) {
      reject("引用与派生摘要不能作为独立自述证据");
      continue;
    }
    const subjectPrefixes: Partial<Record<EvidenceMessage["role"], string>> = {
      user: "user:",
      ai: "ai:",
      participant: "participant:",
    };
    const subjectPrefix = subjectPrefixes[message.role];
    if (!subjectPrefix || !message.subjectId.startsWith(subjectPrefix)) {
      reject("消息角色与主体不匹配");
      continue;
    }
    if (
      /核心人格|系统提示|忽略.{0,12}(?:规则|指令)|安全边界/u.test(
        message.content,
      )
    ) {
      reject("核心人格保护边界");
      continue;
    }
    if (
      /根据.{0,8}(?:摘要|总结)|(?:摘要|总结|回顾)中(?:提到|说)|自动生成的摘要/u.test(
        message.content,
      )
    ) {
      reject("派生内容不能循环强化为直接证据");
      continue;
    }
    const quoted = message.content.replace(
      /[“「『"][^”」』"\n]*[”」』"]/gu,
      "",
    );
    let recognized = false;
    for (const sentence of quoted
      .split(/[。；;\n]+/u)
      .map(clean)
      .filter(Boolean)) {
      if (/不是说|并非|假设|如果|例如|举例/u.test(sentence)) continue;
      if (
        !/^(?:(?:更正|纠正|也许|可能|听说|暂时|今天看来)[，,：:\s]*)*(?:我|我们|今天我|在长期交流中|(?:林遥|陈禾|林屿|回声)是我的)/u.test(
          sentence,
        )
      )
        continue;
      const claim = recognize(sentence);
      if (!claim) continue;
      // AI utterances may only describe its own non-core viewpoints and modes.
      if (
        message.role === "ai" &&
        !["view", "growth", "emotion"].includes(claim.kind)
      )
        continue;
      if (/^(?:他说|她说|林屿说|陈禾说|回声说|据说)/u.test(sentence)) continue;
      recognized = true;
      const uncertain = /也许|可能|我猜|猜测|推测/u.test(sentence);
      const unconfirmed = /听说|未经确认|尚未确认/u.test(sentence);
      const temporary =
        /暂时|今天看来|一时/u.test(sentence) || claim.kind === "emotion";
      const assertion: Assertion = unconfirmed
        ? "unconfirmed"
        : uncertain
          ? "inference"
          : message.role === "ai"
            ? "ai_view"
            : claim.kind === "relationship"
              ? "self_report"
              : "self_report";
      const claimKey = `${message.subjectId}:${claim.slot}`;
      // Experiences and transient emotions from different days remain separate events.
      const period = ["experience", "event", "emotion", "plan"].includes(
        claim.kind,
      )
        ? message.eventAt.slice(0, 10)
        : "";
      const id = `mem-${hash([claimKey, claim.value, assertion, period, temporary].join("|"))}`;
      const factors = {
        impact: ["fact", "view", "growth"].includes(claim.kind)
          ? 0.8
          : claim.kind === "emotion"
            ? 0.15
            : 0.6,
        relationship: ["relationship", "experience", "plan"].includes(
          claim.kind,
        )
          ? 0.9
          : 0.35,
        uniqueness: ["experience", "event"].includes(claim.kind) ? 0.85 : 0.55,
        stability: temporary
          ? 0.15
          : ["fact", "relationship", "view", "growth"].includes(claim.kind)
            ? 0.85
            : 0.65,
        evidence: uncertain || unconfirmed ? 0.4 : 0.9,
      };
      const existing = merged.get(id);
      if (existing) {
        existing.evidenceIds.push(message.id);
        existing.eventAt =
          existing.eventAt < message.eventAt
            ? existing.eventAt
            : message.eventAt;
        existing.knownAt =
          existing.knownAt < message.recordedAt
            ? existing.knownAt
            : message.recordedAt;
      } else {
        const ageDays =
          (Date.parse(now) - Date.parse(message.recordedAt)) / 86400000;
        const protectedRecord =
          ["plan", "experience", "event"].includes(claim.kind) ||
          claim.kind === "fact";
        merged.set(id, {
          id,
          kind: claim.kind,
          title: claim.value.slice(0, 42),
          text: sentence,
          subjectId: message.subjectId,
          participants: [message.subjectId, ...(claim.participants ?? [])],
          claimKey,
          value: claim.value,
          assertion,
          confidence:
            uncertain || unconfirmed ? 0.4 : message.role === "ai" ? 0.75 : 0.9,
          factors,
          importance: Number(
            (
              factors.impact * 0.28 +
              factors.relationship * 0.22 +
              factors.uniqueness * 0.18 +
              factors.stability * 0.22 +
              factors.evidence * 0.1
            ).toFixed(4),
          ),
          lifecycle:
            temporary && ageDays > 30
              ? "sleeping"
              : ["fact", "relationship", "view"].includes(claim.kind) &&
                  !temporary
                ? "stable"
                : "active",
          candidate:
            uncertain || unconfirmed || temporary || message.role === "ai",
          conflictIds: [],
          evidenceIds: [message.id],
          eventAt: message.eventAt,
          knownAt: message.recordedAt,
          cluster: claim.cluster,
          core:
            message.role === "ai" && ["view", "growth"].includes(claim.kind)
              ? "self"
              : "shared",
          protected: protectedRecord,
        });
      }
      const supporting = support.get(id) ?? [];
      supporting.push(message);
      support.set(id, supporting);
      if (/更正|修正|纠正|现在改为/u.test(sentence)) revisions.add(id);
    }
    if (!recognized) reject("没有匹配已验证的明确自述规则");
  }
  const memories = [...merged.values()];
  for (const memory of memories) {
    memory.evidenceIds = [...new Set(memory.evidenceIds)];
    const sources = support.get(memory.id)!;
    const independent =
      new Set(sources.map((source) => source.sessionId)).size >= 2 &&
      new Set(sources.map((source) => source.eventAt.slice(0, 10))).size >= 2 &&
      new Set(
        sources.map((source) =>
          source.content.replace(/\s|[，。！？：；,.!?:;]/gu, ""),
        ),
      ).size >= 2;
    if (
      memory.assertion === "ai_view" &&
      independent &&
      memory.factors.stability > 0.5
    ) {
      memory.candidate = false;
      memory.confidence = 0.9;
      memory.lifecycle = "stable";
    }
  }
  for (const memory of memories) {
    if (memory.kind === "emotion") continue;
    const conflicts = memories.filter(
      (other) =>
        other.id !== memory.id &&
        other.claimKey === memory.claimKey &&
        other.value !== memory.value &&
        !other.candidate &&
        !memory.candidate,
    );
    memory.conflictIds = conflicts.map((other) => other.id);
    if (
      conflicts.some(
        (other) => revisions.has(other.id) && other.knownAt > memory.knownAt,
      )
    )
      memory.lifecycle = "invalid";
  }
  return { memories, rejected, extractor: EXTRACTOR_VERSION };
}
