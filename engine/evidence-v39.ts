import { createHash } from "node:crypto";
import type { EvidenceMessage } from "./types.ts";
import type { MemoryEngine } from "./service.ts";
import { PrivacyController } from "./privacy.ts";

export type MessageId39 = `message:${string}`;
export type ClaimId39 = `claim:${string}`;
export type SourceSpanId39 = `span:${string}`;
export const messageId39 = (id: string): MessageId39 =>
  `message:${encodeURIComponent(id)}`;
export const claimId39 = (id: string): ClaimId39 =>
  `claim:${encodeURIComponent(id)}`;
export interface SourceSpan39 {
  sourceSpanId: SourceSpanId39;
  messageId: MessageId39;
  sourceId: string;
  version: number;
  start: number;
  end: number;
  text: string;
  senderId: string;
  recordedAt: string;
  eventAt: string;
  role: EvidenceMessage["role"];
}
export function allowedSource39(
  source: EvidenceMessage | undefined,
  subjects: string[],
  excluded: Set<string>,
): source is EvidenceMessage {
  return (
    !!source &&
    !source.deletedAt &&
    !excluded.has(source.id) &&
    subjects.includes(source.subjectId) &&
    source.isTest &&
    source.scope === "test-private" &&
    /^(test|mock):/.test(source.source) &&
    source.role !== "summary" &&
    !source.parentIds?.length
  );
}
export function evidenceCatalog39(
  engine: MemoryEngine,
  records: EvidenceMessage[],
  subjects: string[],
): SourceSpan39[] {
  const excluded = new PrivacyController(engine).excludedIds("recall");
  return records
    .filter((source) => allowedSource39(source, subjects, excluded))
    .map((source) => ({
      sourceSpanId: `span:${createHash("sha256")
        .update(
          JSON.stringify([
            source.id,
            source.version,
            0,
            source.content.length,
            source.content,
          ]),
        )
        .digest("hex")
        .slice(0, 24)}`,
      messageId: messageId39(source.id),
      sourceId: source.id,
      version: source.version,
      start: 0,
      end: source.content.length,
      text: source.content,
      senderId: source.subjectId,
      recordedAt: source.recordedAt,
      eventAt: source.eventAt,
      role: source.role,
    }));
}
export interface ModelAnswer39 {
  answer: string;
  status: "supported" | "partial" | "insufficient" | "conflict";
  citations: {
    sourceSpanId: string;
    support: "supports" | "partial" | "contradicts" | "topic-only";
  }[];
}
/** Integrity and access audit only. Existence is NOT proof of semantic entailment. */
export function resolveCitations39(
  engine: MemoryEngine,
  output: ModelAnswer39,
  catalog: SourceSpan39[],
  subjects: string[],
  archiveChanged: boolean,
) {
  const excluded = new PrivacyController(engine).excludedIds("recall");
  const shapeValid =
    !!output &&
    typeof output.answer === "string" &&
    output.answer.length <= 8000 &&
    ["supported", "partial", "insufficient", "conflict"].includes(
      output.status,
    ) &&
    Array.isArray(output.citations) &&
    output.citations.length <= 12;
  const audit = (shapeValid ? output.citations : []).map((selection) => {
    const span = catalog.find(
      (item) => item.sourceSpanId === selection?.sourceSpanId,
    );
    const current = span && engine.store.getMessage(span.sourceId);
    const valid =
      !!span &&
      allowedSource39(current, subjects, excluded) &&
      current.version === span.version &&
      current.subjectId === span.senderId &&
      current.content.length === span.end &&
      current.content.slice(span.start, span.end) === span.text &&
      ["supports", "partial", "contradicts", "topic-only"].includes(
        selection.support,
      );
    return {
      sourceSpanId: selection?.sourceSpanId,
      valid,
      support: selection?.support,
      reason: valid
        ? "source-integrity-valid-semantic-support-separate"
        : "not-in-allowlist-or-source-invalid",
    };
  });
  const supportedRequired =
    shapeValid && ["supported", "partial"].includes(output.status);
  const semanticDeclared =
    !supportedRequired ||
    audit.some(
      (item) => item.support === "supports" || item.support === "partial",
    );
  const usable =
    shapeValid &&
    !archiveChanged &&
    audit.every((item) => item.valid) &&
    semanticDeclared &&
    (!supportedRequired || audit.length > 0) &&
    (output.status !== "conflict" || audit.length > 0);
  const citations = usable
    ? [...new Set(output.citations.map((item) => item.sourceSpanId))].map(
        (id) => {
          const span = catalog.find((item) => item.sourceSpanId === id)!;
          const selection = output.citations.find(
            (item) => item.sourceSpanId === id,
          )!;
          return {
            sourceSpanId: span.sourceSpanId,
            messageId: span.messageId,
            id: span.sourceId,
            version: span.version,
            start: span.start,
            end: span.end,
            quote: span.text,
            support: selection.support,
            semanticSupport:
              "model-assessed-not-independently-verified" as const,
          };
        },
      )
    : [];
  return {
    usable,
    audit,
    delivered: usable
      ? { ...output, citations }
      : {
          answer: archiveChanged
            ? "档案已变化，请重新查询。"
            : "证据引用未通过检查，本次无法可靠回答。",
          status: "insufficient" as const,
          citations: [],
        },
  };
}
