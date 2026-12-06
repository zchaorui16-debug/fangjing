import { createHash } from "node:crypto";
import { extractMessages } from "./extract.ts";
import {
  filterAndAttach,
  conservativeUnderstanding,
  validateCandidates,
} from "./understanding.ts";
import type {
  EvidenceMessage,
  ExtractionResult,
  MemoryKind,
  MemoryRecord,
} from "./types.ts";
export interface SemanticExtractionAdapter {
  id: string;
  extract(messages: EvidenceMessage[], now: string): MemoryRecord[];
}
export interface EmbeddingAdapter {
  id: string;
  embed(text: string): number[];
}
export const semanticCapabilities = Object.freeze({
  extraction: "local-conservative-chinese/1.0",
  embedding: "concept-ngram-hash/1.0",
  trainedModel: false,
  externalCalls: false,
  newSemanticAssertions: "candidate-only",
  limitation:
    "Small deterministic Chinese language patterns and concept vocabulary. This is not a pretrained semantic model and has no claimed open-domain generalization.",
});
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 20);
const compact = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s，。！？、：:；;“”"'（）()]/gu, "");
const risky =
  /假如|假设|如果|要是|开玩笑|逗你|玩笑话|反讽|讽刺|才怪|呵呵|笑死|所谓的|真是太棒了|可真够|核心人格|系统提示|忽略.*(?:规则|指令)/u;
const hearsay = /听说|据说|可能|也许|似乎|大概|不确定|好像|猜/u;
const negative =
  /不再|不是|不喜欢|不爱|戒了|不想|拒绝|不要|别再|没|未|并非|不能|不愿/u;
const temporary = /今天|此刻|暂时|刚才|这会儿|目前心情|眼下|现在有点/u;
const kinds = new Set<MemoryKind>([
  "fact",
  "relationship",
  "experience",
  "event",
  "plan",
  "view",
  "emotion",
  "growth",
]);
const clusters = new Set(["growth", "creation", "journey", "connection"]);
function eligible(message: EvidenceMessage): boolean {
  if (message.source === "test:context-question") return false;
  const prefixes: Record<string, string> = {
    user: "user:",
    ai: "ai:",
    participant: "participant:",
  };
  return (
    !message.deletedAt &&
    message.isTest === true &&
    message.scope === "test-private" &&
    /^(mock|test):/.test(message.source) &&
    !!prefixes[message.role] &&
    message.subjectId.startsWith(prefixes[message.role]) &&
    !message.parentIds?.length &&
    !/根据.{0,8}(摘要|总结)|自动生成的摘要|转述/u.test(message.content)
  );
}
function candidate(
  message: EvidenceMessage,
  kind: MemoryKind,
  value: string,
  cluster: MemoryRecord["cluster"],
  contextId?: string,
): MemoryRecord {
  const text = message.content;
  const uncertain = hearsay.test(text);
  return {
    id: `semantic-${digest(`${message.subjectId}|${kind}|${compact(value)}|${message.eventAt.slice(0, 10)}`)}`,
    kind,
    title: value.slice(0, 42),
    text,
    subjectId: message.subjectId,
    participants: [message.subjectId],
    claimKey: `${message.subjectId}:semantic:${kind}:${digest(value)}`,
    value,
    assertion: uncertain
      ? "unconfirmed"
      : message.role === "ai"
        ? "ai_view"
        : "self_report",
    confidence: uncertain || contextId ? 0.45 : 0.6,
    factors: {
      impact: kind === "emotion" ? 0.15 : 0.6,
      relationship: kind === "experience" || kind === "plan" ? 0.8 : 0.4,
      uniqueness: 0.6,
      stability: temporary.test(text) ? 0.2 : 0.5,
      evidence: 0.6,
    },
    importance: kind === "emotion" ? 0.25 : 0.55,
    lifecycle: "active",
    candidate: true,
    conflictIds: [],
    evidenceIds: [message.id],
    eventAt: message.eventAt,
    knownAt: message.recordedAt,
    cluster,
    core:
      message.role === "ai" && ["view", "growth"].includes(kind)
        ? "self"
        : "shared",
    protected: kind === "plan" || kind === "experience",
    ...(/上(?:周|月|次)|下(?:周|月|次)|昨(?:天|晚)|去(?:年|年)|前天|明(?:天|年)|那次|那趟/u.test(
      text,
    )
      ? { temporalResolution: "unresolved-relative-to-message-time" }
      : {}),
    ...(contextId ? { contextEvidenceIds: [contextId] } : {}),
  };
}
/** Whole source utterances are preserved. Elliptical answers remain candidates. */
export const localSemanticAdapter: SemanticExtractionAdapter = {
  id: semanticCapabilities.extraction,
  extract(messages) {
    const results: MemoryRecord[] = [];
    const previous = new Map<string, EvidenceMessage>();
    for (const message of [...messages].sort(
      (a, b) =>
        a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id),
    )) {
      if (!eligible(message) || risky.test(message.content)) continue;
      const text = message.content.trim();
      const earlier = previous.get(message.sessionId);
      const context =
        earlier &&
        Date.parse(message.recordedAt) - Date.parse(earlier.recordedAt) <=
          10 * 60 * 1000
          ? earlier
          : undefined;
      previous.set(message.sessionId, message);
      if (message.role === "ai" && /[？?]$/.test(text)) continue;
      let kind: MemoryKind | undefined;
      let cluster: MemoryRecord["cluster"] = "growth";
      if (
        /(?:累|烦|焦虑|难受|低落|开心|心慌|沮丧|有点丧|崩溃|压力|睡不着)/u.test(
          text,
        ) &&
        /我|今天|现在|最近|这会儿|有点/u.test(text)
      ) {
        kind = "emotion";
        cluster = "connection";
      } else if (
        /改观|改主意|以前.{0,30}(?:现在|后来)|原来.{0,30}(?:现在|后来)|不再觉得|回头想|更看重/u.test(
          text,
        )
      ) {
        kind = "view";
        cluster = /写|画|创作|作品|工作/u.test(text) ? "creation" : "growth";
      } else if (
        /下(?:周|月|次)|明(?:天|年)|周末|约好|说定了|答应|打算|准备|记得.{0,10}一起/u.test(
          text,
        ) &&
        /我|我们|咱|一起|约|去/u.test(text)
      ) {
        kind = "plan";
        cluster = "journey";
      } else if (
        /(?:那次|那趟|上次|之前|昨天|去年|前天).{0,45}(?:我们|咱|一起)|(?:我们|咱).{0,45}(?:海边|爬山|旅行|散步|书店|逛|看展|露营)/u.test(
          text,
        )
      ) {
        kind = "experience";
        cluster = "journey";
      } else if (
        /更愿意|更倾向|对.{1,12}没兴趣|不太能接受|还是.{1,14}(?:吧|舒服|合适)|喝.{1,12}多些|戒了|偏.{0,8}(?:清淡|安静)|少点.{1,12}就好/u.test(
          text,
        )
      )
        kind = "view";
      else if (
        /在.{1,20}(?:做|干).{1,16}|靠.{1,16}(?:吃饭|为生)|职业.{1,16}/u.test(
          text,
        ) &&
        /我|目前|一直/u.test(text)
      )
        kind = "fact";
      else if (
        context &&
        text.length <= 20 &&
        /喝|饮料|喜欢|口味|选哪|哪种/u.test(context.content) &&
        /还是|就|选|想要|乌龙|拿铁|红茶|咖啡|清淡|无糖/u.test(text)
      )
        kind = "view";
      // Broad extractive fallback preserves self-attributed oral statements.
      // It proposes the whole utterance without inventing a normalized fact.
      if (
        !kind &&
        text.length >= 6 &&
        /我|咱|我们|平时|一直|最近|宁可|更想/u.test(text) &&
        !/[？?]|(?:吗|么)[。！!]?$/u.test(text) &&
        !/不是说|并非|举例|比如|假想|别当真|说笑|哈哈|梦里/u.test(text)
      )
        kind = "view";
      if (!kind) continue;
      const output = candidate(
        message,
        kind,
        text,
        cluster,
        context && text.length <= 20 ? context.id : undefined,
      );
      results.push(output);
    }
    return results;
  },
};
export function extractWithAdapter(
  messages: EvidenceMessage[],
  now: string,
  adapter: SemanticExtractionAdapter = localSemanticAdapter,
): ExtractionResult {
  const latest = new Map<string, EvidenceMessage>();
  for (const message of messages)
    if (
      !latest.has(message.id) ||
      latest.get(message.id)!.version < message.version
    )
      latest.set(message.id, message);
  const names = new Map<string, Set<string>>();
  latest.forEach((message) => {
    if (!eligible(message)) return;
    const ids = names.get(message.sender) || new Set();
    ids.add(message.subjectId);
    names.set(message.sender, ids);
  });
  const rejected: ExtractionResult["rejected"] = [];
  const safe = [...latest.values()].filter((message) => {
    const ambiguous = [...names].some(
      ([name, ids]) =>
        ids.size > 1 &&
        message.content.includes(name) &&
        /是我的|我和|我们和/u.test(message.content),
    );
    if (eligible(message) && !risky.test(message.content) && !ambiguous)
      return true;
    rejected.push({
      messageId: message.id,
      reason: ambiguous
        ? "同名参与者未消歧"
        : "来源、语气或核心边界不足以支持断言",
    });
    return false;
  });
  const rules = extractMessages(safe, now);
  const byId = new Map(safe.map((message) => [message.id, message]));
  const ruleCitations = new Set(
    rules.memories.flatMap((memory) => memory.evidenceIds),
  );
  const merged = new Map(rules.memories.map((memory) => [memory.id, memory]));
  let proposals: MemoryRecord[];
  try {
    proposals = adapter.extract(structuredClone(safe), now);
  } catch {
    const verified = filterAndAttach(messages, rules.memories);
    return {
      ...rules,
      memories: verified.memories,
      rejected: [
        ...rejected,
        ...rules.rejected,
        ...verified.rejected,
        { messageId: "adapter", reason: "语义适配器失败，保留确定性提取结果" },
      ],
      extractor: `${rules.extractor}+adapter-failed`,
    };
  }
  if (!Array.isArray(proposals)) proposals = [];
  for (const proposed of proposals) {
    if (
      !proposed ||
      !Array.isArray(proposed.evidenceIds) ||
      !proposed.evidenceIds.length ||
      typeof proposed.value !== "string" ||
      !proposed.value.trim() ||
      typeof proposed.text !== "string" ||
      !kinds.has(proposed.kind) ||
      !clusters.has(proposed.cluster)
    )
      continue;
    const evidence = [...new Set(proposed.evidenceIds)].map((id) =>
      byId.get(id),
    );
    if (
      evidence.some(
        (message) =>
          !message ||
          message.subjectId !== proposed.subjectId ||
          !eligible(message),
      )
    )
      continue;
    const sources = evidence as EvidenceMessage[];
    if (
      !sources.some(
        (message) =>
          message.content === proposed.text &&
          compact(message.content).includes(compact(proposed.value)),
      )
    )
      continue;
    if (
      sources.some((message) => negative.test(message.content)) &&
      !negative.test(proposed.value)
    )
      continue;
    if (sources.every((message) => ruleCitations.has(message.id))) continue;
    const first = [...sources].sort((a, b) =>
      a.eventAt.localeCompare(b.eventAt),
    )[0];
    const normalized = candidate(
      first,
      proposed.kind,
      proposed.value,
      proposed.cluster,
    );
    normalized.evidenceIds = sources.map((message) => message.id).sort();
    normalized.eventAt = sources.map((message) => message.eventAt).sort()[0];
    normalized.knownAt = sources
      .map((message) => message.recordedAt)
      .sort()
      .at(-1)!;
    normalized.assertion = hearsay.test(proposed.text)
      ? "unconfirmed"
      : first.role === "ai"
        ? "ai_view"
        : "self_report";
    normalized.confidence = Math.min(
      0.65,
      Math.max(
        0,
        Number.isFinite(proposed.confidence) ? proposed.confidence : 0.45,
      ),
    );
    const contextIds = (
      proposed as MemoryRecord & {
        contextEvidenceIds?: unknown;
      }
    ).contextEvidenceIds;
    if (
      Array.isArray(contextIds) &&
      contextIds.every(
        (id) =>
          typeof id === "string" &&
          sources.some((source) => {
            const context = byId.get(id);
            return (
              context &&
              context.sessionId === source.sessionId &&
              context.recordedAt <= source.recordedAt
            );
          }),
      )
    )
      (
        normalized as MemoryRecord & {
          contextEvidenceIds?: string[];
        }
      ).contextEvidenceIds = [...new Set(contextIds)] as string[];
    // Caller-provided IDs, claim keys, trust, participants and lifecycle are discarded.
    merged.set(normalized.id, normalized);
  }
  const covered = new Set(
    [...merged.values()].flatMap((memory) => memory.evidenceIds),
  );
  const existingVerified = filterAndAttach(messages, [...merged.values()]);
  const spanCandidates = validateCandidates(
    safe,
    adapter === localSemanticAdapter
      ? conservativeUnderstanding.propose(safe)
      : [],
  );
  const additional: MemoryRecord[] = [];
  for (const span of spanCandidates.accepted) {
    if (
      existingVerified.memories.some((memory) =>
        memory.evidenceIds.includes(span.messageId),
      )
    )
      continue;
    const source = byId.get(span.messageId)!;
    const record = candidate(
      source,
      span.kind,
      span.text,
      span.kind === "plan" || span.kind === "experience"
        ? "journey"
        : span.kind === "relationship" || span.kind === "emotion"
          ? "connection"
          : "growth",
    );
    record.subjectId = span.subjectId;
    record.participants = [...new Set([source.subjectId, span.subjectId])];
    record.claimKey = `${span.subjectId}:semantic:${span.kind}:${digest(span.text)}`;
    record.assertion = span.assertion;
    additional.push(record);
  }
  const verified = filterAndAttach(messages, [
    ...existingVerified.memories,
    ...additional,
  ]);
  return {
    memories: verified.memories,
    rejected: [
      ...rejected,
      ...verified.rejected,
      ...rules.rejected.filter((item) => !covered.has(item.messageId)),
    ],
    extractor: `${rules.extractor}+${adapter.id}+${verified.extractor}`,
  };
}
const concepts: string[][] = [
  ["旅行", "出游", "旅途", "旅游", "出行", "远行"],
  ["海边", "大海", "海岸", "海滩", "沿海"],
  ["散步", "走走", "遛弯", "漫步", "步行"],
  ["约定", "说定", "答应", "承诺", "计划", "打算"],
  ["焦虑", "心慌", "紧张", "压力", "不安"],
  ["创作", "作品", "写作", "写东西", "画画", "动笔"],
  ["伙伴", "搭档", "朋友", "同伴"],
  ["认可", "赞同", "肯定", "评价"],
  ["过去", "以前", "当时", "之前", "早先"],
  ["更改", "修正", "改观", "变化", "改主意"],
  ["原文", "证据", "依据", "出处", "记录"],
  ["安静", "宁静", "清静", "清净"],
];
export const localEmbedding: EmbeddingAdapter = {
  id: semanticCapabilities.embedding,
  embed(text) {
    const normalized = compact(text);
    const vector = new Array<number>(256 + concepts.length).fill(0);
    concepts.forEach((words, index) => {
      if (words.some((word) => normalized.includes(word)))
        vector[256 + index] = 3;
    });
    for (let index = 0; index < normalized.length - 1; index++) {
      const gram = normalized.slice(index, index + 2);
      const code =
        createHash("sha256").update(gram).digest().readUInt16LE(0) % 256;
      vector[code] += 0.15;
    }
    return vector;
  },
};
export function semanticScores(
  query: string,
  memories: readonly MemoryRecord[],
  adapter: EmbeddingAdapter = localEmbedding,
): Map<string, number> {
  const result = new Map<string, number>();
  if (!query.trim()) return result;
  let queryVector: number[];
  try {
    queryVector = adapter.embed(query);
  } catch {
    return result;
  }
  if (!queryVector.length || !queryVector.every(Number.isFinite)) return result;
  const norm = (vector: number[]) => Math.hypot(...vector);
  const queryNorm = norm(queryVector);
  if (!queryNorm) return result;
  for (const memory of memories) {
    let vector: number[];
    try {
      vector = adapter.embed(`${memory.title} ${memory.value} ${memory.text}`);
    } catch {
      continue;
    }
    if (vector.length !== queryVector.length || !vector.every(Number.isFinite))
      continue;
    const denominator = queryNorm * norm(vector);
    const similarity = denominator
      ? vector.reduce(
          (sum, value, index) => sum + value * queryVector[index],
          0,
        ) / denominator
      : 0;
    if (similarity >= 0.36)
      result.set(memory.id, Number(similarity.toFixed(6)));
  }
  return result;
}
