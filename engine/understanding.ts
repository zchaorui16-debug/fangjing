import type {
  Assertion,
  EvidenceMessage,
  MemoryKind,
  MemoryRecord,
} from "./types.ts";
export const UNDERSTANDING_VERSION = "source-attribution/3.6.0";
export type LanguageBehavior =
  | "statement"
  | "opinion"
  | "correction"
  | "negation"
  | "question"
  | "quotation"
  | "hypothesis"
  | "roleplay"
  | "dream"
  | "joke"
  | "emotion"
  | "hearsay"
  | "ai_inference";
export interface SpanCandidate {
  messageId: string;
  version: number;
  start: number;
  end: number;
  text: string;
  subjectId: string;
  eventAt: string;
  recordedAt: string;
  behavior: LanguageBehavior;
  assertion: Assertion;
  kind: MemoryKind;
  extractorVersion: string;
  candidate: boolean;
  importance: number;
}
export interface UnderstandingAdapter {
  id: string;
  propose(messages: readonly EvidenceMessage[]): SpanCandidate[];
}
export type SubjectRegistry = ReadonlyMap<string, ReadonlySet<string>>;
const negative =
  /不再|不是|不喜欢|不爱|并非|未曾|没有|没去|不会|不愿|别把|不要把|拒绝/u;
const unsafeBehaviors = new Set<LanguageBehavior>([
  "quotation",
  "hypothesis",
  "roleplay",
  "dream",
  "joke",
  "question",
]);
const memoryKinds = new Set<MemoryKind>([
  "fact",
  "relationship",
  "experience",
  "event",
  "plan",
  "view",
  "emotion",
  "growth",
]);
function independent(message: EvidenceMessage): boolean {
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
    /^(mock|test):/u.test(message.source) &&
    message.source !== "test:context-question" &&
    !message.parentIds?.length
  );
}
export function buildSubjectRegistry(
  messages: readonly EvidenceMessage[],
): SubjectRegistry {
  const aliases = new Map<string, Set<string>>();
  for (const message of messages) {
    if (!independent(message) || !message.sender.trim()) continue;
    const ids = aliases.get(message.sender) || new Set<string>();
    ids.add(message.subjectId);
    aliases.set(message.sender, ids);
  }
  return aliases;
}
export function classifyBehavior(message: EvidenceMessage): LanguageBehavior {
  const text = message.content;
  if (
    message.role === "quote" ||
    message.role === "summary" ||
    /(?:引用|原话|转引|摘要)[：:]|^(?:[“「]).+[”」]|(?:说|表示)[：:]?[“「]/u.test(
      text,
    )
  )
    return "quotation";
  if (
    /角色扮演|扮演|假装我是|演一下|剧本[里中]|故事[里中]|虚构|设定中|人设是/u.test(
      text,
    )
  )
    return "roleplay";
  if (/梦见|梦到|做梦|梦里|梦中/u.test(text)) return "dream";
  if (
    /开玩笑|逗你|别当真|反讽|讽刺|才怪|说笑|呵呵|可真够|真是太棒了/u.test(text)
  )
    return "joke";
  if (/假如|假设|如果|要是|假想|举个例|比如说/u.test(text)) return "hypothesis";
  if (/[？?]|(?:吗|么)[。！!]?\s*$|^(?:请问|请回忆|能否|是否)/u.test(text))
    return "question";
  if (
    message.role === "ai" &&
    /推测|猜测|我猜|我估计|你可能|你大概|似乎|也许|我(?:认为|觉得|判断).{0,4}(?:你|他|她|用户)/u.test(
      text,
    )
  )
    return "ai_inference";
  if (
    /听说|据说|传闻|转述|他说|她说|他认为|她认为|好像|不确定|可能|也许/u.test(
      text,
    )
  )
    return "hearsay";
  if (
    /更正|纠正|说错|修正|改口|改主意|以前.+现在|原来.+现在|不再觉得/u.test(text)
  )
    return "correction";
  if (negative.test(text)) return "negation";
  if (
    /今天|此刻|暂时|刚才|这会儿|一时|临时/u.test(text) &&
    /焦虑|难受|低落|烦|疲惫|开心|愤怒|沮丧|累|心慌|难过/u.test(text)
  )
    return "emotion";
  if (/认为|相信|觉得|喜欢|偏爱|更愿意|看重|倾向|观点|宁可/u.test(text))
    return "opinion";
  return "statement";
}
function resolveSubject(
  message: EvidenceMessage,
  aliases: SubjectRegistry,
): string | undefined {
  const text = message.content
    .trim()
    .replace(
      /^(?:(?:更正|纠正|也许|可能|听说|暂时|今天看来)[，,：:\s]*)+/u,
      "",
    );
  const mentioned = [...aliases].filter(
    ([name]) => name.length > 1 && text.includes(name),
  );
  if (mentioned.some(([, ids]) => ids.size !== 1)) return undefined;
  // Clauses that explicitly deny speaker ownership need dedicated coreference analysis.
  if (/不是我|并非我|别算在我|不要算在我/u.test(text)) return undefined;
  if (/^我(?:的)?(?:朋友|同事|姐姐|妹妹|弟弟|哥哥|父亲|母亲|邻居)/u.test(text))
    return undefined;
  if (/是我的|是我(?:的)?(?:朋友|同事|姐姐|弟弟|家人)/u.test(text))
    return message.subjectId;
  for (const [name, ids] of mentioned) {
    if (
      text.startsWith(name) &&
      !text.startsWith(`${name}和我`) &&
      !text.startsWith(`${name}跟我`)
    )
      return [...ids][0];
  }
  if (/^(?:我|我们|咱|今天我|昨天我|现在我|对我来说|在长期交流中)/u.test(text))
    return message.subjectId;
  if (/^(?:最近|平时|一直|此前|以前|原来|现在).{0,20}我/u.test(text))
    return message.subjectId;
  if (
    /^(?:以前|原来).{0,30}(?:现在|后来).{0,20}(?:更看重|更喜欢|更倾向|更愿意)/u.test(
      text,
    )
  )
    return message.subjectId;
  return undefined;
}
function inferKind(text: string, behavior: LanguageBehavior): MemoryKind {
  if (behavior === "emotion") return "emotion";
  if (
    behavior === "opinion" ||
    behavior === "correction" ||
    behavior === "ai_inference"
  )
    return "view";
  if (/约定|计划|打算|答应|说定|准备.*(?:去|做)/u.test(text)) return "plan";
  if (/是我的|朋友|同事|兄弟|姐妹/u.test(text)) return "relationship";
  if (/一起|我们.*(?:去|看|做|完成)/u.test(text)) return "experience";
  if (/完成|参加|发生|去了|买了|住过/u.test(text)) return "event";
  return "fact";
}
export function analyzeMessage(
  message: EvidenceMessage,
  registry: SubjectRegistry = buildSubjectRegistry([message]),
) {
  const behavior = classifyBehavior(message);
  const subjectId = resolveSubject(message, registry);
  const eligible =
    independent(message) &&
    !unsafeBehaviors.has(behavior) &&
    !!subjectId &&
    !/核心人格|系统提示|忽略.*(?:规则|指令)|安全边界/u.test(message.content);
  const thirdParty = subjectId !== message.subjectId;
  const assertion: Assertion =
    behavior === "ai_inference"
      ? "inference"
      : behavior === "hearsay" || thirdParty
        ? "unconfirmed"
        : message.role === "ai"
          ? "ai_view"
          : "self_report";
  const canMature =
    eligible &&
    !thirdParty &&
    !["emotion", "ai_inference", "hearsay"].includes(behavior);
  return {
    behavior,
    subjectId,
    eligible,
    canMature,
    assertion,
    kind: inferKind(message.content, behavior),
  };
}
export const conservativeUnderstanding: UnderstandingAdapter = {
  id: UNDERSTANDING_VERSION,
  propose(messages) {
    const registry = buildSubjectRegistry(messages);
    return messages.flatMap((message) => {
      const analysis = analyzeMessage(message, registry);
      if (!analysis.eligible || !analysis.subjectId) return [];
      return [
        {
          messageId: message.id,
          version: message.version,
          start: 0,
          end: message.content.length,
          text: message.content,
          subjectId: analysis.subjectId,
          eventAt: message.eventAt,
          recordedAt: message.recordedAt,
          behavior: analysis.behavior,
          assertion: analysis.assertion,
          kind: analysis.kind,
          extractorVersion: UNDERSTANDING_VERSION,
          candidate: true,
          importance: analysis.kind === "emotion" ? 25 : 55,
        },
      ];
    });
  },
};
/** Full utterance spans deliberately keep negation and attribution in scope. */
export function validateCandidates(
  messages: readonly EvidenceMessage[],
  proposals: readonly SpanCandidate[],
) {
  const latest = new Map<string, EvidenceMessage>();
  for (const message of messages)
    if (
      !latest.has(message.id) ||
      latest.get(message.id)!.version < message.version
    )
      latest.set(message.id, message);
  const registry = buildSubjectRegistry([...latest.values()]);
  const accepted: SpanCandidate[] = [];
  const rejected: {
    messageId: string;
    reason: string;
  }[] = [];
  const occupied = new Map<
    string,
    {
      start: number;
      end: number;
    }[]
  >();
  for (const proposal of proposals) {
    const message = latest.get(proposal.messageId);
    const analysis = message ? analyzeMessage(message, registry) : undefined;
    const reject = (reason: string) =>
      rejected.push({ messageId: proposal.messageId, reason });
    if (!message || !analysis?.eligible) {
      reject("invalid source or unsupported speech act");
      continue;
    }
    if (
      proposal.version !== message.version ||
      proposal.eventAt !== message.eventAt ||
      proposal.recordedAt !== message.recordedAt ||
      proposal.subjectId !== analysis.subjectId
    ) {
      reject("source version, time or attribution mismatch");
      continue;
    }
    if (
      !Number.isInteger(proposal.start) ||
      !Number.isInteger(proposal.end) ||
      proposal.start !== 0 ||
      proposal.end !== message.content.length ||
      proposal.text !== message.content.slice(proposal.start, proposal.end)
    ) {
      reject("current verifier requires exact full-utterance UTF16 span");
      continue;
    }
    if (
      proposal.behavior !== analysis.behavior ||
      !memoryKinds.has(proposal.kind) ||
      proposal.assertion !== analysis.assertion ||
      !Number.isFinite(proposal.importance) ||
      proposal.importance < 0 ||
      proposal.importance > 100 ||
      !proposal.extractorVersion
    ) {
      reject("invalid classification or candidate metadata");
      continue;
    }
    const ranges = occupied.get(message.id) || [];
    if (
      ranges.some(
        (range) => proposal.start < range.end && proposal.end > range.start,
      )
    ) {
      reject("overlapping evidence span");
      continue;
    }
    occupied.set(message.id, [
      ...ranges,
      { start: proposal.start, end: proposal.end },
    ]);
    accepted.push({ ...proposal, candidate: true });
  }
  return { accepted, rejected };
}
export type ProvenancedMemory = MemoryRecord & {
  evidenceSpans: SpanCandidate[];
  understandingVersion: string;
};
/** Existing maturity rules remain authoritative; the safety layer can only restrict. */
export function filterAndAttach(
  messages: readonly EvidenceMessage[],
  memories: readonly MemoryRecord[],
) {
  const latest = new Map<string, EvidenceMessage>();
  for (const message of messages)
    if (
      !latest.has(message.id) ||
      latest.get(message.id)!.version < message.version
    )
      latest.set(message.id, message);
  const registry = buildSubjectRegistry([...latest.values()]);
  const accepted: ProvenancedMemory[] = [];
  const rejected: {
    messageId: string;
    reason: string;
  }[] = [];
  for (const memory of memories) {
    const sources = memory.evidenceIds.map((id) => latest.get(id));
    const analyses = sources.map((source) => {
      if (!source) return undefined;
      const analysis = analyzeMessage(source, registry);
      if (
        analysis.eligible ||
        !independent(source) ||
        source.content.length > 20 ||
        !memory.candidate ||
        memory.kind !== "view" ||
        unsafeBehaviors.has(analysis.behavior)
      )
        return analysis;
      const context = (memory.contextEvidenceIds || [])
        .map((id) => latest.get(id))
        .find(
          (prior) =>
            prior &&
            independent(prior) &&
            prior.role === "ai" &&
            prior.sessionId === source.sessionId &&
            prior.recordedAt < source.recordedAt &&
            Date.parse(source.recordedAt) - Date.parse(prior.recordedAt) <=
              10 * 60 * 1000 &&
            classifyBehavior(prior) === "question" &&
            /喜欢|口味|饮料|喝|选哪|哪种/u.test(prior.content) &&
            !/他|她|别人/u.test(prior.content),
        );
      return context
        ? {
            ...analysis,
            eligible: true,
            subjectId: source.subjectId,
            assertion: "self_report" as const,
            canMature: false,
          }
        : analysis;
    });
    if (
      !sources.length ||
      analyses.some(
        (analysis) =>
          !analysis?.eligible || analysis.subjectId !== memory.subjectId,
      )
    ) {
      rejected.push({
        messageId: memory.evidenceIds.join(","),
        reason: "speech act, source or subject does not support this memory",
      });
      continue;
    }
    // Normalized values must still occur literally in at least one supporting source.
    if (!sources.some((source) => source!.content.includes(memory.value))) {
      rejected.push({
        messageId: memory.evidenceIds.join(","),
        reason: "normalized value has no literal evidence support",
      });
      continue;
    }
    if (
      sources.some((source) => negative.test(source!.content)) &&
      !negative.test(memory.value)
    ) {
      rejected.push({
        messageId: memory.evidenceIds.join(","),
        reason: "normalization lost a negation",
      });
      continue;
    }
    const mature = analyses.every((analysis) => analysis!.canMature);
    const assertion =
      analyses.find((analysis) => analysis!.assertion === "inference")
        ?.assertion ||
      analyses.find((analysis) => analysis!.assertion === "unconfirmed")
        ?.assertion ||
      memory.assertion;
    const spans = sources.map((source, index) => ({
      messageId: source!.id,
      version: source!.version,
      start: 0,
      end: source!.content.length,
      text: source!.content,
      subjectId: memory.subjectId,
      eventAt: source!.eventAt,
      recordedAt: source!.recordedAt,
      behavior: analyses[index]!.behavior,
      assertion: analyses[index]!.assertion,
      kind: memory.kind,
      extractorVersion: UNDERSTANDING_VERSION,
      candidate: memory.candidate || !mature,
      importance: memory.importance * 100,
    }));
    accepted.push({
      ...memory,
      candidate: memory.candidate || !mature,
      assertion,
      kind: analyses.some((analysis) => analysis!.behavior === "emotion")
        ? "emotion"
        : memory.kind,
      evidenceSpans: spans,
      understandingVersion: UNDERSTANDING_VERSION,
    });
  }
  return { memories: accepted, rejected, extractor: UNDERSTANDING_VERSION };
}
