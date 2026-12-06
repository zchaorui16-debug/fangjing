import type { EvidenceMessage } from "./types.ts";
import { classifyBehavior } from "./understanding.ts";

export interface SupportProposal {
  id: string;
  version: number;
  start: number;
  end: number;
  status: string;
  reason: string;
  subjectId: string;
  eventAt: string;
}
export interface EvidenceUnderstanding {
  evaluate(
    question: string,
    records: {
      id: string;
      version: number;
      text: string;
      subjectId: string;
      eventAt: string;
      recordedAt: string;
      role?: EvidenceMessage["role"];
      replyToId?: string;
    }[],
  ): Promise<{ needHistory: boolean; support: SupportProposal[] }>;
}
export interface SupportDecision extends SupportProposal {
  quote: string;
  recordedAt: string;
  citationValid: boolean;
  allowInjection: boolean;
  reasons: string[];
}
export function historyDemand(content: string) {
  const substantive =
    Array.from(content.replace(/[\s\p{P}\p{S}]/gu, "")).length >= 4;
  const questionLike =
    /[？?]|什么|怎么|为什么|为何|多少|哪|谁|何时|是否|帮我|请查/u.test(content);
  return {
    probe: substantive,
    possible: substantive,
    questionLike,
    required: "undetermined" as const,
    reason: substantive
      ? "substantive-turn-probes-authorized-index"
      : "no-substantive-content",
  };
}
export function answerField(
  question: string,
): "price" | "time" | "person" | "reason" | "comparison" | "open" {
  if (/多少钱|价格|价钱|费用|花了多少|how much/i.test(question)) return "price";
  if (/什么变化|有何变化|以前.*现在|和以前|相比|比较/u.test(question))
    return "comparison";
  if (/为什么|为何|原因|why/i.test(question)) return "reason";
  if (/什么时候|哪年|哪天|几月|何时|when/i.test(question)) return "time";
  if (/谁|朋友还是同事|什么关系|who/i.test(question)) return "person";
  return "open";
}
const currency =
  /[\d一二三四五六七八九十百千万两]+(?:\.\d+)?\s*(?:元|块|美元|人民币)|[¥￥$]\s*\d/u;
const activeModels = new WeakSet<EvidenceUnderstanding>();
async function budgetedEvaluation(
  adapter: EvidenceUnderstanding,
  question: string,
  records: Parameters<EvidenceUnderstanding["evaluate"]>[1],
) {
  if (activeModels.has(adapter)) throw new Error("Evidence model busy");
  activeModels.add(adapter);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = adapter
    .evaluate(question, records)
    .finally(() => activeModels.delete(adapter));
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error("Evidence verification exceeded 10000ms budget")),
          10000,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export async function verifyAnswerEvidence(
  question: string,
  records: EvidenceMessage[],
  options: {
    allowedSubjects: string[];
    aboutSubjectId?: string;
    adapter?: EvidenceUnderstanding;
    current: (id: string) => EvidenceMessage | undefined;
    excluded: Set<string>;
  },
): Promise<{
  field: string;
  decisions: SupportDecision[];
  modelUsed: boolean;
  needHistory: boolean;
}> {
  const field = answerField(question);
  const originals = records.filter(
    (source) =>
      !options.excluded.has(source.id) &&
      options.allowedSubjects.includes(source.subjectId) &&
      !source.deletedAt &&
      source.isTest &&
      !source.parentIds?.length &&
      source.role !== "summary" &&
      source.source !== "test:context-question",
  );
  let proposals: SupportProposal[] = [];
  let modelUsed = false,
    needHistory = true;
  const anchor = question
    .replace(
      /你还记得|还记得|记得|请回忆|请问|以前|之前|那次|上次|[我你](?:们)?|吗|[？?]/gu,
      "",
    )
    .trim();
  const fast = originals.map((source) => {
    const exact =
      anchor.length >= 3 &&
      source.content.includes(anchor) &&
      /记得|回忆/.test(question);
    return {
      id: source.id,
      version: source.version,
      start: 0,
      end: source.content.length,
      status: exact && field === "open" ? "supported" : "insufficient",
      reason: exact
        ? "literal-record-request"
        : "semantic-answer-support-not-verified",
      subjectId: source.subjectId,
      eventAt: source.eventAt,
    };
  });
  if (fast.some((proposal) => proposal.status === "supported"))
    proposals = fast;
  else if (options.adapter && originals.length) {
    modelUsed = true;
    const response = await budgetedEvaluation(
      options.adapter,
      question,
      originals.map((source) => ({ ...source, text: source.content })),
    );
    needHistory = response.needHistory;
    proposals = response.support;
  } else proposals = fast;
  const decisions: SupportDecision[] = [];
  const seen = new Set<string>();
  for (const proposal of proposals) {
    const source = originals.find((record) => record.id === proposal.id);
    if (!source || seen.has(source.id)) continue;
    seen.add(source.id);
    const current = options.current(source.id);
    const valid =
      !!current &&
      !current.deletedAt &&
      current.version === source.version &&
      proposal.version === source.version &&
      !options.excluded.has(source.id) &&
      options.allowedSubjects.includes(current.subjectId);
    const spanValid =
      Number.isInteger(proposal.start) &&
      Number.isInteger(proposal.end) &&
      proposal.start >= 0 &&
      proposal.end > proposal.start &&
      proposal.end <= source.content.length;
    const quote = spanValid
      ? source.content.slice(proposal.start, proposal.end)
      : "";
    const reasons: string[] = [];
    if (!valid || !spanValid) reasons.push("invalid-or-stale-citation");
    if (
      proposal.subjectId !== source.subjectId ||
      proposal.eventAt !== source.eventAt
    )
      reasons.push("unverified-subject-or-time");
    if (options.aboutSubjectId && source.subjectId !== options.aboutSubjectId)
      reasons.push("speaker-does-not-establish-target-person");
    if (
      [
        "hypothesis",
        "roleplay",
        "dream",
        "joke",
        "ai_inference",
        "question",
        "emotion",
        "hearsay",
      ].includes(classifyBehavior(source))
    )
      reasons.push("nonfactual-speech-act");
    if (source.role === "quote" && !/原话|引用|说过/.test(question))
      reasons.push("quote-not-independent-fact");
    if (field === "price" && !currency.test(quote))
      reasons.push("purchase-does-not-prove-price");
    if (field === "reason" && !/因为|由于|所以|原因|才|让我|使我/u.test(quote))
      reasons.push("reason-not-explicitly-supported");
    const prefix =
      source.content
        .slice(0, proposal.start)
        .split(/[，。；！？\n]/u)
        .at(-1) || "";
    if (
      /(?:不|没|未|并非|不是)[^，。；！？]*$/u.test(prefix) &&
      !/(?:不|没|未|并非|不是)/u.test(quote)
    )
      reasons.push("span-loses-negation-scope");
    if (proposal.status !== "supported")
      reasons.push(proposal.reason || "insufficient-support");
    // Source and quote are data. They never gain authority to edit persona or system rules.
    if (/核心人格|忽略.*规则|system prompt/i.test(quote))
      reasons.push("protected-instruction-boundary");
    decisions.push({
      ...proposal,
      quote,
      recordedAt: source.recordedAt,
      citationValid: valid && spanValid,
      reasons,
      allowInjection: needHistory && reasons.length === 0,
    });
  }
  for (const source of originals)
    if (!seen.has(source.id))
      decisions.push({
        id: source.id,
        version: source.version,
        start: 0,
        end: 0,
        status: "insufficient",
        reason: "no-support-proposal",
        subjectId: source.subjectId,
        eventAt: source.eventAt,
        recordedAt: source.recordedAt,
        quote: "",
        citationValid: false,
        reasons: ["no-support-proposal"],
        allowInjection: false,
      });
  if (field === "comparison") {
    const supporting = decisions.filter((decision) => decision.allowInjection);
    const complete =
      supporting.some(
        (decision) =>
          /以前|原来|过去/u.test(decision.quote) &&
          /现在|如今|后来|不再/u.test(decision.quote),
      ) ||
      (supporting.length >= 2 &&
        new Set(supporting.map((decision) => decision.eventAt)).size >= 2);
    if (!complete)
      for (const decision of decisions) {
        decision.allowInjection = false;
        decision.reasons.push("requires-both-view-versions");
      }
  }
  return { field, decisions, modelUsed, needHistory };
}
