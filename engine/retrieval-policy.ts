import { DatabaseSync } from "node:sqlite";
import {
  evidenceTerms,
  type EvidenceHit,
  type EvidenceSearchOptions,
  PretrainedRetriever,
} from "./pretrained.ts";
import type { EvidenceMessage } from "./types.ts";
import {
  classifyBehavior,
  analyzeMessage,
  buildSubjectRegistry,
} from "./understanding.ts";

export interface EvidenceReranker {
  id: string;
  rank(
    query: string,
    docs: string[],
  ): Promise<{ index: number; score: number }[]>;
}
export type RecallGrade = "A" | "B" | "C";
export interface GradedEvidenceHit extends EvidenceHit {
  admission: { grade: RecallGrade; reasons: string[]; automatic: boolean };
  rerankScore?: number;
}
export function queryConstraints(
  query: string,
  messages: readonly EvidenceMessage[],
  subjectId?: string,
) {
  const names = new Map<string, Set<string>>();
  for (const message of messages) {
    const ids = names.get(message.sender) || new Set<string>();
    ids.add(message.subjectId);
    names.set(message.sender, ids);
  }
  const mentioned = [...names].filter(
    ([name]) => name.length > 1 && query.includes(name),
  );
  const ambiguous = mentioned.some(([, ids]) => ids.size > 1 && !subjectId);
  const subjects = mentioned.flatMap(([, ids]) => [...ids]);
  return {
    intent: /以前.*现在|观点|改变|看法/.test(query)
      ? "evolution"
      : /现在|目前|当前|最新/.test(query)
        ? "current"
        : /约定|承诺|计划/.test(query)
          ? "plan"
          : "history",
    years: [...new Set(query.match(/(?:19|20)\d{2}/g) || [])],
    numericFacets: [
      ...new Set(
        query
          .normalize("NFKC")
          .toLowerCase()
          .match(/[a-z]+[-_]?\d+/g) || [],
      ),
    ],
    subjects: [...new Set(subjects)],
    ambiguous,
  };
}

/** Ephemeral FTS contains only already-authorized evidence and is closed per request. */
export function ftsEvidence(
  query: string,
  messages: readonly EvidenceMessage[],
  limit = 30,
) {
  const terms = evidenceTerms(query);
  if (!terms.length) return [];
  const database = new DatabaseSync(":memory:");
  try {
    database.exec(
      "CREATE VIRTUAL TABLE evidence_fts USING fts5(id UNINDEXED,text)",
    );
    const insert = database.prepare(
      "INSERT INTO evidence_fts(id,text) VALUES(?,?)",
    );
    database.exec("BEGIN");
    for (const message of messages)
      insert.run(message.id, evidenceTerms(message.content).join(" "));
    database.exec("COMMIT");
    return database
      .prepare(
        "SELECT id,bm25(evidence_fts) AS score FROM evidence_fts WHERE evidence_fts MATCH ? ORDER BY score,id LIMIT ?",
      )
      .all(
        terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR "),
        limit,
      ) as { id: string; score: number }[];
  } finally {
    database.close();
  }
}

export async function recallEvidence(
  query: string,
  messages: readonly EvidenceMessage[],
  options: EvidenceSearchOptions,
  retriever: PretrainedRetriever,
  reranker?: EvidenceReranker,
  lexicalSearch=ftsEvidence,
): Promise<{ results: GradedEvidenceHit[]; diagnostics: unknown }> {
  if (
    !Number.isInteger(options.limit) ||
    options.limit < 1 ||
    options.limit > 100
  )
    throw Object.assign(new Error("Evidence retrieval limit must be 1..100"), {
      status: 400,
    });
  // Reuse the existing source/role/date/permission filter before any new channel sees text.
  const authorized = messages.filter(
    (message) =>
      !message.deletedAt &&
      message.isTest &&
      message.scope === "test-private" &&
      /^(test|mock):/.test(message.source) &&
      message.source !== "test:context-question" &&
      !message.parentIds?.length &&
      message.role !== "summary" &&
      (message.role === "ai"
        ? message.subjectId.startsWith("ai:")
        : message.role === "user"
          ? message.subjectId.startsWith("user:")
          : (message.role === "participant" &&
              message.subjectId.startsWith("participant:")) ||
            (message.role === "quote" &&
              /^(participant|user|ai):/.test(message.subjectId))) &&
      (!options.allowedSubjects ||
        options.allowedSubjects.includes(message.subjectId)) &&
      (!options.subjectId || options.subjectId === message.subjectId) &&
      (!options.from || message.eventAt >= options.from) &&
      (!options.to ||
        message.eventAt <=
          (options.to.length === 10
            ? options.to + "T23:59:59.999Z"
            : options.to)) &&
      (!options.knownBefore ||
        message.recordedAt <=
          (options.knownBefore.length === 10
            ? options.knownBefore + "T23:59:59.999Z"
            : options.knownBefore)),
  );
  const constraints = queryConstraints(
    options.intentQuery || query,
    messages.filter(
      (message) =>
        !message.deletedAt &&
        (!options.allowedSubjects ||
          options.allowedSubjects.includes(message.subjectId)),
    ),
    options.aboutSubjectId || options.subjectId,
  );
  const registry = buildSubjectRegistry(authorized);
  const candidates = authorized.filter(
    (message) =>
      (!options.aboutSubjectId ||
        analyzeMessage(message, registry).subjectId ===
          options.aboutSubjectId ||
        (message.subjectId === options.aboutSubjectId &&
          !analyzeMessage(message, registry).subjectId)) &&
      (!constraints.subjects.length ||
        constraints.subjects.includes(
          analyzeMessage(message, registry).subjectId || message.subjectId,
        )) &&
      constraints.numericFacets.every(
        (facet) =>
          message.content.normalize("NFKC").toLowerCase().includes(facet) ||
          (constraints.years.includes(facet) &&
            message.eventAt.startsWith(facet)),
      ) &&
      (!constraints.years.length ||
        constraints.years.every(
          (year) =>
            message.content.includes(year) ||
            (!/(?:19|20)\d{2}/.test(message.content) &&
              message.eventAt.startsWith(year)),
        )),
  );
  const lexical = lexicalSearch(query, candidates,30);
  const vector = await retriever.search(query, candidates, {
    ...options,
    limit: 30,
  });
  const byId = new Map(candidates.map((message) => [message.id, message]));
  const fused = new Map<string, GradedEvidenceHit>();
  const terms = evidenceTerms(query);
  for (const [index, item] of vector.entries())
    fused.set(item.message.id, {
      ...item,
      score: 1 / (61 + index),
      admission: { grade: "B", reasons: [], automatic: false },
    });
  for (const [index, item] of lexical.entries()) {
    const existing = fused.get(item.id);
    if (existing) {
      existing.score += 1 / (61 + index);
      existing.channels.push("sqlite-fts5");
    } else {
      const message = byId.get(item.id)!;
      const coverage =
        terms.filter((term) =>
          message.content.normalize("NFKC").toLowerCase().includes(term),
        ).length / Math.max(1, terms.length);
      fused.set(item.id, {
        message,
        score: 1 / (61 + index),
        channels: ["sqlite-fts5"],
        similarity: 0,
        lexicalCoverage: coverage,
        contextEvidenceIds: [],
        verification: {
          grounded: true,
          promotesFact: false,
          stance: "direct-record",
        },
        admission: { grade: "B", reasons: [], automatic: false },
      });
    }
  }
  let ranked = [...fused.values()].sort(
    (a, b) => b.score - a.score || a.message.id.localeCompare(b.message.id),
  );
  let rerankStatus = "disabled-unvalidated";
  if (reranker && ranked.length) {
    try {
      const scores = await reranker.rank(
        query,
        ranked.map((hit) => hit.message.content),
      );
      if (
        scores.length !== ranked.length ||
        new Set(scores.map((item) => item.index)).size !== ranked.length ||
        scores.some(
          (item) =>
            !Number.isInteger(item.index) ||
            item.index < 0 ||
            item.index >= ranked.length ||
            !Number.isFinite(item.score),
        )
      )
        throw new Error("Invalid reranker response");
      for (const item of scores) ranked[item.index].rerankScore = item.score;
      ranked.sort(
        (a, b) => b.rerankScore! - a.rerankScore! || b.score - a.score,
      );
      rerankStatus = reranker.id;
    } catch {
      rerankStatus = "failed-retained-rrf";
    }
  }
  for (const hit of ranked) {
    const reasons: string[] = [];
    const text = hit.message.content;
    const attribution = analyzeMessage(hit.message, registry);
    if (
      attribution.subjectId &&
      attribution.subjectId !== hit.message.subjectId
    )
      reasons.push("third-party-claim-needs-independent-corroboration");
    if (
      [
        "ai_inference",
        "emotion",
        "hearsay",
        "hypothesis",
        "roleplay",
        "dream",
        "quotation",
        "joke",
        "question",
      ].includes(classifyBehavior(hit.message))
    )
      reasons.push("non-direct-or-uncertain-source");
    if (constraints.ambiguous) reasons.push("ambiguous-registered-name");
    if (
      /假如|假设|如果|梦|扮演|引用|听说|据说|也许|可能|猜|反讽|讽刺|开玩笑|才怪|[？?]/.test(
        text,
      )
    )
      reasons.push("non-direct-or-uncertain-source");
    if (constraints.intent === "current" || constraints.intent === "evolution")
      reasons.push("requires-version-comparison");
    const ownCoverage =
      terms.filter((term) =>
        text.normalize("NFKC").toLowerCase().includes(term),
      ).length / Math.max(1, terms.length);
    if (ownCoverage < 0.8) reasons.push("insufficient-literal-corroboration");
    if (terms.length < 2) reasons.push("query-too-broad");
    const grade: RecallGrade =
      constraints.ambiguous ||
      reasons.includes("non-direct-or-uncertain-source")
        ? "C"
        : reasons.length
          ? "B"
          : "A";
    hit.admission = {
      grade,
      reasons: reasons.length
        ? reasons
        : ["authorized-direct-record-with-literal-corroboration"],
      automatic: grade === "A",
    };
  }
  return {
    results: ranked.slice(0, options.limit),
    diagnostics: {
      constraints,
      candidateCount: ranked.length,
      reranker: rerankStatus,
      autoPolicy:
        "literal-corroboration-v1; semantic/rerank score alone never admits",
    },
  };
}
