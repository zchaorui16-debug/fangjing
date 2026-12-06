import { createHash } from "node:crypto";
import type { GraphNode } from "../src/data.ts";
import { EvidenceStore } from "./store.ts";
import { extractMessages } from "./extract.ts";
import { extractWithAdapter, semanticScores } from "./semantic.ts";
import {
  fastClauseAdapter,
  validateFactSpans,
  factSpansToMemories,
  UNDERSTANDING_V37,
} from "./understanding-v37.ts";
import { historicalMessages } from "./history.ts";
import { PrivacyController } from "./privacy.ts";
import { PretrainedRetriever } from "./pretrained.ts";
import { recallEvidence, type EvidenceReranker } from "./retrieval-policy.ts";
import {
  reconcileGrowth,
  rollbackGrowth,
  getCorePersonality,
} from "./growth.ts";
import type {
  EvidenceInput,
  EvidenceMessage,
  MemoryRecord,
  GrowthVersion,
  RelationRecord,
} from "./types.ts";

const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 18);
const memoryId = (id: string) => `m:${id}`;
const evidenceId = (id: string) => `e:${id}`;
const normalize = (value: string) => value.normalize("NFKC").toLowerCase();
export function chineseTerms(value: string): string[] {
  const text = normalize(value);
  const terms: string[] = [
    ...(text.match(/[a-z0-9:_-]+|[\p{Script=Han}]/gu) || []),
  ];
  for (const run of text.match(/[\p{Script=Han}]{2,}/gu) || []) {
    for (let index = 0; index < run.length - 1; index++)
      terms.push(run.slice(index, index + 2));
  }
  return [...new Set(terms)];
}
export interface RetrieveOptions {
  excludeEvidenceIds?: string[];
  query?: string;
  subjectId?: string;
  aboutSubjectId?: string;
  intentQuery?: string;
  kind?: MemoryRecord["kind"];
  from?: string;
  to?: string;
  knownBefore?: string;
  limit?: number;
  tokenBudget?: number;
  includeCandidates?: boolean;
  includeInvalid?: boolean;
  relatedTo?: string;
  semantic?: boolean;
  allowedSubjects?: string[];
}
function error(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}
export class MemoryEngine {
  private evidenceRetriever = new PretrainedRetriever();
  // Opt-in only after a local benchmark establishes an acceptable model.
  evidenceReranker?: EvidenceReranker;
  invalidateEvidenceCache() {
    this.evidenceRetriever.clearCache();
  }
  async warmEvidence(options: { allowDownload?: boolean } = {}) {
    return this.evidenceRetriever.initialize(options);
  }
  async retrieveEvidence(options: RetrieveOptions = {}) {
    options = { ...options };
    for (const field of ["from", "to", "knownBefore"] as const) {
      const value = options[field];
      if (value) {
        const expanded =
          value.length === 10
            ? value + (field === "from" ? "T00:00:00.000Z" : "T23:59:59.999Z")
            : value;
        const parsed = new Date(expanded);
        if (!Number.isFinite(parsed.getTime()))
          error("Invalid evidence query date");
        options[field] = parsed.toISOString();
      }
    }
    const retrievalRevision = this.revision;
    const excluded = new PrivacyController(this).excludedIds("recall");
    const source = options.knownBefore
      ? historicalMessages(this.store, options.knownBefore, "knownDate")
      : this.store.listMessages();
    const versions = new Map(
      source.map((message) => [message.id, message.version]),
    );
    const recalled = await recallEvidence(
      options.query || "",
      source.filter(
        (message) =>
          !excluded.has(message.id) &&
          !options.excludeEvidenceIds?.includes(message.id),
      ),
      {
        limit: options.limit ?? 5,
        subjectId: options.subjectId,
        aboutSubjectId: options.aboutSubjectId,
        intentQuery: options.intentQuery,
        allowedSubjects: options.allowedSubjects,
        from: options.from,
        to: options.to,
        knownBefore: options.knownBefore,
        mode: options.semantic ? "hybrid" : "lexical",
      },
      this.evidenceRetriever,
      this.evidenceReranker,
      options.knownBefore
        ? undefined
        : (query, messages, limit) =>
            this.store.searchOriginal(query, messages, limit),
    );
    const hits = recalled.results;
    if (this.revision !== retrievalRevision)
      return {
        status: "source_changed",
        results: [],
        revision: this.revision,
        promotesFact: false,
        backend: this.evidenceRetriever.status,
        diagnostics: {
          reason:
            "Archive changed while retrieving; retry against current identity and evidence registry",
        },
      };
    const latestExcluded = new PrivacyController(this).excludedIds("recall");
    const valid = hits.filter((hit) => {
      const current = this.store.getMessage(hit.message.id);
      return (
        current?.version === hit.message.version &&
        !latestExcluded.has(hit.message.id) &&
        (!options.allowedSubjects ||
          options.allowedSubjects.includes(hit.message.subjectId)) &&
        (hit.contextEvidenceIds || []).every((id) => {
          const reference = this.store.getMessage(id);
          return (
            reference &&
            reference.version === versions.get(id) &&
            !latestExcluded.has(id) &&
            (!options.allowedSubjects ||
              options.allowedSubjects.includes(reference.subjectId))
          );
        })
      );
    });
    return {
      status: valid.length ? "evidence_found" : "insufficient_evidence",
      results: valid,
      revision: this.revision,
      promotesFact: false,
      backend: this.evidenceRetriever.status,
      diagnostics: recalled.diagnostics,
    };
  }
  store: EvidenceStore;
  clock: () => string;
  constructor(path: string, clock = () => new Date().toISOString()) {
    this.store = new EvidenceStore(path);
    this.clock = clock;
    this.rebuild();
  }
  get revision() {
    return Number(this.store.getMeta("revision") || 0);
  }
  get consistencyRevision() {
    return Number(this.store.getMeta("consistency-revision") || 0);
  }
  private invalidateConsistency(clearEvidence = true) {
    this.store.setMeta(
      "consistency-revision",
      String(this.consistencyRevision + 1),
    );
    if (clearEvidence) this.invalidateEvidenceCache();
  }
  ingestContext(input: EvidenceInput, options: { derive: boolean }) {
    if (options.derive) return this.ingest(input);
    return this.store.transaction(() => {
      if (this.store.getRecord("purged", input.id))
        error("Permanently purged evidence ID cannot be reused", 409);
      const result = this.store.ingest(input);
      if (!result.duplicate) {
        this.store.putRecord("evidence-version-times", `${input.id}@1`, {
          effectiveAt: input.recordedAt,
        });
        if (!["summary", "quote"].includes(input.role))
          this.store.putRecord("pending-derivation", input.id, {
            id: input.id,
          });
        this.store.setMeta("revision", String(this.revision + 1));
      }
      return { ...result, revision: this.revision };
    });
  }
  flushPending() {
    if (this.store.listRecords("pending-derivation").length) this.rebuild();
  }
  memories(): MemoryRecord[] {
    return this.store.listRecords<MemoryRecord>("memories");
  }
  relations(): RelationRecord[] {
    return this.store.listRecords<RelationRecord>("relations");
  }
  growth(): GrowthVersion[] {
    return this.store.listRecords<GrowthVersion>("growth");
  }
  initialize(messages: EvidenceInput[]) {
    if (this.store.getMeta("initialized")) return;
    this.store.transaction(() => {
      messages.forEach((message) => this.store.ingest(message));
      this.rebuild();
      this.store.setMeta("initialized", "true");
    });
  }
  ingest(input: EvidenceInput) {
    return this.store.transaction(() => {
      if (this.store.getRecord("purged", input.id))
        error("Permanently purged evidence ID cannot be reused", 409);
      const result = this.store.ingest(input);
      if (!result.duplicate)
        this.store.putRecord("evidence-version-times", `${input.id}@1`, {
          effectiveAt: input.recordedAt,
        });
      if (!result.duplicate) this.rebuild();
      return { ...result, revision: this.revision };
    });
  }
  revise(id: string, patch: Partial<EvidenceInput>, reason: string) {
    return this.store.transaction(() => {
      const previous = this.store.getMessage(id);
      const result = this.store.revise(id, patch, reason);
      if (previous?.version !== result.version) this.invalidateConsistency();
      if (previous?.version !== result.version)
        this.store.putRecord(
          "evidence-version-times",
          `${id}@${result.version}`,
          { effectiveAt: this.clock() },
        );
      this.rebuild();
      return { message: result, revision: this.revision };
    });
  }
  remove(id: string) {
    return this.store.transaction(() => {
      const target = this.store.getMessage(id, { includeDeleted: true });
      if (!target) error("Evidence not found", 404);
      if (target.deletedAt)
        return {
          id,
          removedIds: [] as string[],
          revision: this.revision,
          deletion: "soft-delete",
        };
      const removed = new Set([id]);
      const children = new Map<string, string[]>();
      this.store
        .listMessages()
        .forEach((message) =>
          message.parentIds?.forEach((parent) =>
            children.set(parent, [...(children.get(parent) || []), message.id]),
          ),
        );
      const queue = [id];
      for (let cursor = 0; cursor < queue.length; cursor++)
        for (const child of children.get(queue[cursor]) || []) {
          if (!removed.has(child)) {
            removed.add(child);
            queue.push(child);
          }
        }
      this.invalidateConsistency();
      const before = this.memories()
        .filter((memory) =>
          memory.evidenceIds.some((source) => removed.has(source)),
        )
        .map((memory) => memory.id);
      removed.forEach((source) => {
        this.store.deleteMessage(source, this.clock());
        this.store.putRecord("deletion-causes", source, {
          id: source,
          rootId: id,
        });
      });
      this.rebuild();
      const activeIds = new Set(this.graph().nodes.map((node) => node.id));
      const positions = this.store.db
        .prepare("SELECT id FROM records WHERE namespace = 'positions'")
        .all() as { id: string }[];
      positions
        .filter((row) => !activeIds.has(row.id))
        .forEach((row) => this.store.deleteRecord("positions", row.id));
      return {
        id,
        removedIds: [...removed],
        affectedMemoryIds: before,
        revision: this.revision,
        deletion: "soft-delete",
        retained:
          "Recovery retains the raw message and revision copies in the isolated test database. Ordinary APIs, FTS, graph and growth exclude deleted evidence.",
      };
    });
  }
  restore(id: string) {
    return this.store.transaction(() => {
      this.invalidateConsistency();
      const target = this.store.getMessage(id, { includeDeleted: true });
      if (target?.parentIds?.some((parent) => !this.store.getMessage(parent)))
        error("Restore parent evidence before its derived copies", 409);
      this.store.restoreMessage(id);
      const causes = this.store.listRecords<{ id: string; rootId: string }>(
        "deletion-causes",
      );
      this.store.deleteRecord("deletion-causes", id);
      let restored = true;
      while (restored) {
        restored = false;
        causes
          .filter((cause) => cause.rootId === id)
          .forEach((cause) => {
            const message = this.store.getMessage(cause.id, {
              includeDeleted: true,
            });
            if (
              message?.deletedAt &&
              message.parentIds?.every(
                (parent) => !!this.store.getMessage(parent),
              )
            ) {
              this.store.restoreMessage(message.id);
              this.store.deleteRecord("deletion-causes", message.id);
              restored = true;
            }
          });
      }
      this.rebuild();
      return { id, revision: this.revision };
    });
  }
  private protectImportedCandidates(memories: MemoryRecord[]) {
    const imported = new Set(this.store.listRecords<{id:string}>("history-origin").map(row => row.id));
    for (const memory of memories) {
      if (memory.evidenceIds.some(id => imported.has(id))) {
        memory.candidate = true;
        if (memory.assertion === "explicit") memory.assertion = memory.subjectId === "ai:echo" ? "ai_view" : "self_report";
      }
    }
    return memories;
  }
  rebuild() {
    return this.store.transaction(() => {
      const messages = this.store.listMessages();
      const extracted = extractWithAdapter(messages, this.clock());
      const proposed = fastClauseAdapter.propose(messages);
      if (!Array.isArray(proposed))
        throw new Error("Synchronous fast extraction adapter required");
      const spans = validateFactSpans(messages, proposed);
      const clauseMemories = factSpansToMemories(
        messages,
        spans.accepted,
      ).filter(
        (clause) =>
          !extracted.memories.some(
            (existing) =>
              existing.kind === clause.kind &&
              existing.subjectId === clause.subjectId &&
              existing.evidenceIds.some((id) =>
                clause.evidenceIds.includes(id),
              ) &&
              clause.value.includes(existing.value),
          ),
      );
      const granularSources = new Set(
        clauseMemories.flatMap((memory) => memory.evidenceIds),
      );
      extracted.memories = [
        ...extracted.memories.filter(
          (memory) =>
            !memory.candidate ||
            !memory.id.startsWith("semantic-") ||
            !memory.evidenceIds.some((id) => granularSources.has(id)),
        ),
        ...clauseMemories,
      ];
      this.protectImportedCandidates(extracted.memories);
      extracted.extractor += `+${UNDERSTANDING_V37}`;
      extracted.rejected.push(...spans.rejected);
      extracted.memories.forEach((memory) => {
        const recalled = this.store.getRecord<{ at: string }>(
          "recalls",
          memory.id,
        );
        if (
          memory.lifecycle === "sleeping" &&
          recalled &&
          Date.parse(this.clock()) - Date.parse(recalled.at) < 30 * 86400000
        )
          memory.lifecycle = "active";
      });
      const memoryIds = new Set(extracted.memories.map((memory) => memory.id));
      this.store
        .listRecords<{ id: string }>("recalls")
        .filter((record) => !memoryIds.has(record.id))
        .forEach((record) => this.store.deleteRecord("recalls", record.id));
      const prior = this.growth();
      const growth = reconcileGrowth(
        extracted.memories,
        messages,
        prior,
        this.clock(),
      );
      this.store.clearRecords("memories");
      this.store.clearRecords("relations");
      this.store.clearRecords("growth");
      this.store.db.exec("DELETE FROM search");
      extracted.memories.forEach((memory) => {
        this.store.putRecord("memories", memory.id, memory);
        this.store.db
          .prepare("INSERT INTO search(id,text) VALUES (?,?)")
          .run(
            memory.id,
            chineseTerms(
              `${memory.title} ${memory.text} ${memory.value} ${memory.participants.join(" ")}`,
            ).join(" "),
          );
      });
      growth.forEach((version) =>
        this.store.putRecord("growth", version.id, version),
      );
      this.makeRelations(extracted.memories, messages).forEach((relation) =>
        this.store.putRecord("relations", relation.id, relation),
      );
      this.store.setMeta("extractor", extracted.extractor);
      this.store.setMeta("rejected", JSON.stringify(extracted.rejected));
      this.store.setMeta("revision", String(this.revision + 1));
      this.store.clearRecords("pending-derivation");
      this.invalidateConsistency(false);
      return {
        memories: extracted.memories.length,
        relations: this.relations().length,
        revision: this.revision,
      };
    });
  }
  private makeRelations(
    memories: MemoryRecord[],
    messages: EvidenceMessage[],
  ): RelationRecord[] {
    const byId = new Map(messages.map((message) => [message.id, message]));
    const result: RelationRecord[] = [];
    const add = (
      source: string,
      target: string,
      type: RelationRecord["type"],
      evidenceIds: string[],
      label: string,
      subjects: string[],
    ) => {
      const evidence = [...new Set(evidenceIds)]
        .map((id) => byId.get(id))
        .filter((message): message is EvidenceMessage => !!message);
      if (!evidence.length) return;
      result.push({
        id: `r:${hash(`${source}|${target}|${type}`)}`,
        source,
        target,
        type,
        evidenceIds: evidence.map((message) => message.id),
        subjects: [...new Set(subjects)],
        createdAt: evidence
          .map((message) => message.eventAt)
          .sort()
          .at(-1)!,
        knownAt: evidence
          .map((message) => message.recordedAt)
          .sort()
          .at(-1)!,
        valid: true,
        inferred: type === "inferred",
        label,
      });
    };
    memories.forEach((memory) => {
      const tentative =
        memory.candidate ||
        ["inference", "unconfirmed"].includes(memory.assertion);
      const type = tentative
        ? "inferred"
        : memory.core === "self"
          ? "growth"
          : "shared";
      add(
        memory.core === "self" ? "self-core" : "shared-core",
        memoryId(memory.id),
        type,
        memory.evidenceIds,
        tentative
          ? "待核实的提取候选"
          : memory.core === "self"
            ? "AI 自身非核心表达"
            : "共同对话中的记忆",
        [memory.subjectId],
      );
      add(
        `p:${memory.subjectId}`,
        memoryId(memory.id),
        tentative ? "inferred" : "confirmed",
        memory.evidenceIds,
        `断言主体 · ${memory.assertion}`,
        [memory.subjectId],
      );
      memory.participants
        .filter((subject) => subject !== memory.subjectId)
        .forEach((subject) =>
          add(
            `p:${subject}`,
            memoryId(memory.id),
            tentative ? "inferred" : "confirmed",
            memory.evidenceIds,
            "原始表达中提及的关系或共同参与者",
            [memory.subjectId, subject],
          ),
        );
      memory.evidenceIds.forEach((id) =>
        add(
          memoryId(memory.id),
          evidenceId(id),
          tentative ? "inferred" : "confirmed",
          [id],
          "提取所依据的原始消息",
          [memory.subjectId],
        ),
      );
      memory.conflictIds
        .filter((id) => memory.id < id)
        .forEach((id) => {
          const other = memories.find((item) => item.id === id);
          if (other)
            add(
              memoryId(memory.id),
              memoryId(other.id),
              "conflict",
              [...memory.evidenceIds, ...other.evidenceIds],
              "同主体同一断言的不同值，保留分歧",
              [memory.subjectId],
            );
        });
    });
    const claims = Map.groupBy(
      memories.filter(
        (memory) => memory.kind === "view" || memory.kind === "growth",
      ),
      (memory) => memory.claimKey,
    );
    claims.forEach((versions) => {
      versions.sort((left, right) => left.eventAt.localeCompare(right.eventAt));
      for (let index = 1; index < versions.length; index++) {
        const old = versions[index - 1],
          next = versions[index];
        add(
          memoryId(old.id),
          memoryId(next.id),
          "temporal",
          [...old.evidenceIds, ...next.evidenceIds],
          "同主题表达的时间先后，含义变化见证据",
          [next.subjectId],
        );
      }
    });
    return result;
  }
  rollback(id: string) {
    return this.store.transaction(() => {
      const next = rollbackGrowth(
        this.growth(),
        id,
        this.store.listMessages(),
        this.clock(),
      );
      this.store.clearRecords("growth");
      next.forEach((version) =>
        this.store.putRecord("growth", version.id, version),
      );
      this.store.audit("growth.rollback", { targetId: id });
      this.store.setMeta("revision", String(this.revision + 1));
      return { versions: next, revision: this.revision };
    });
  }
  core(subjectId = "ai:echo") {
    return getCorePersonality(subjectId);
  }
  evidenceSearch(
    query = "",
    options: {
      subjectId?: string;
      sessionId?: string;
      from?: string;
      to?: string;
      knownBefore?: string;
      limit?: number;
    } = {},
  ) {
    const limit = options.limit ?? 50;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      error("Evidence limit must be 1..200");
    const needle = normalize(query).trim();
    return this.store
      .listMessages()
      .filter(
        (message) =>
          (!needle || normalize(message.content).includes(needle)) &&
          (!options.subjectId || message.subjectId === options.subjectId) &&
          (!options.sessionId || message.sessionId === options.sessionId) &&
          (!options.from || message.eventAt >= options.from) &&
          (!options.to || message.eventAt <= options.to) &&
          (!options.knownBefore || message.recordedAt <= options.knownBefore),
      )
      .sort((left, right) => right.eventAt.localeCompare(left.eventAt))
      .slice(0, limit);
  }
  retrieve(options: RetrieveOptions = {}) {
    this.flushPending();
    options = { ...options };
    for (const field of ["from", "to", "knownBefore"] as const) {
      if (options[field]?.length === 10)
        options[field] +=
          field === "from" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    }
    const limit = options.limit ?? 10,
      tokenBudget = options.tokenBudget ?? 4000;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !Number.isInteger(tokenBudget) ||
      tokenBudget < 0 ||
      tokenBudget > 100000
    )
      error("limit must be 1..100 and tokenBudget 0..100000");
    for (const value of [options.from, options.to, options.knownBefore])
      if (value && !Number.isFinite(Date.parse(value)))
        error("Invalid query date");
    const query = normalize(options.query || "").trim();
    const terms = chineseTerms(query);
    const lexical = new Map<string, number>();
    if (terms.length) {
      const match = terms
        .map((term) => `"${term.replaceAll('"', '""')}"`)
        .join(" OR ");
      const rows = this.store.db
        .prepare(
          "SELECT id, bm25(search) AS rank FROM search WHERE search MATCH ? ORDER BY rank LIMIT 300",
        )
        .all(match) as { id: string; rank: number }[];
      rows.forEach((row, index) => lexical.set(row.id, 1 / (1 + index * 0.08)));
    }
    const excluded = new PrivacyController(this).excludedIds("recall");
    const archiveMessages = options.knownBefore
      ? historicalMessages(this.store, options.knownBefore, "knownDate")
      : this.store.listMessages();
    const activeMessages = archiveMessages.filter(
      (message) =>
        !excluded.has(message.id) &&
        (!options.allowedSubjects ||
          options.allowedSubjects.includes(message.subjectId)) &&
        (!options.knownBefore || message.recordedAt <= options.knownBefore) &&
        (!options.to || message.eventAt <= options.to),
    );
    const messages = new Map(
      activeMessages.map((message) => [message.id, message]),
    );
    const memoryPool =
      options.knownBefore ||
      options.to ||
      excluded.size > 0 ||
      options.allowedSubjects
        ? extractWithAdapter(
            activeMessages,
            options.knownBefore || options.to || this.clock(),
          ).memories
        : this.memories();
    memoryPool.forEach((memory) => {
      const recalled = this.store.getRecord<{ at: string }>(
        "recalls",
        memory.id,
      );
      if (
        !options.knownBefore &&
        !options.to &&
        memory.lifecycle === "sleeping" &&
        recalled &&
        Date.parse(this.clock()) - Date.parse(recalled.at) < 30 * 86400000
      )
        memory.lifecycle = "active";
    });
    const semantic = options.semantic
      ? semanticScores(query, memoryPool)
      : new Map<string, number>();
    const related = options.relatedTo
      ? new Set(
          this.relations()
            .filter(
              (relation) =>
                relation.source === options.relatedTo ||
                relation.target === options.relatedTo,
            )
            .flatMap((relation) => [relation.source, relation.target]),
        )
      : null;
    const now = Date.parse(this.clock());
    const scored = memoryPool
      .filter((memory) => {
        if (!options.includeCandidates && memory.candidate) return false;
        if (!options.includeInvalid && memory.lifecycle === "invalid")
          return false;
        return (
          (!options.subjectId || memory.subjectId === options.subjectId) &&
          (!options.kind || memory.kind === options.kind) &&
          (!options.from || memory.eventAt >= options.from) &&
          (!options.to || memory.eventAt <= options.to) &&
          (!options.knownBefore || memory.knownAt <= options.knownBefore) &&
          (!related || related.has(memoryId(memory.id))) &&
          [...memory.evidenceIds, ...(memory.contextEvidenceIds || [])].every(
            (id) => messages.has(id),
          ) &&
          (!options.allowedSubjects ||
            options.allowedSubjects.includes(memory.subjectId))
        );
      })
      .map((memory) => {
        const haystack = normalize(
          `${memory.title} ${memory.text} ${memory.value}`,
        );
        const exact = query ? haystack.includes(query) : true;
        const coverage = terms.length
          ? terms.filter((term) => haystack.includes(term)).length /
            terms.length
          : 1;
        const age = Math.max(0, (now - Date.parse(memory.eventAt)) / 86400000);
        const recency = memory.protected ? 1 : 1 / (1 + age / 180);
        const score =
          (exact ? 5 : 0) +
          (lexical.get(memory.id) || 0) * 2 +
          coverage * 2 +
          memory.importance +
          memory.confidence * 0.4 +
          recency * 0.3 +
          (semantic.get(memory.id) || 0) * 4;
        return {
          memory,
          score,
          exact,
          coverage,
          reason: {
            exactMatch: exact,
            termCoverage: coverage,
            lexical: lexical.has(memory.id),
            importance: memory.importance,
            evidenceConfidence: memory.confidence,
            recency,
            semantic: semantic.get(memory.id) || 0,
          },
        };
      })
      .filter(
        (item) =>
          !query ||
          item.exact ||
          (item.coverage >= 0.5 && lexical.has(item.memory.id)) ||
          (semantic.get(item.memory.id) || 0) >= 0.55,
      );
    scored.sort(
      (left, right) =>
        right.score - left.score ||
        left.memory.id.localeCompare(right.memory.id),
    );
    const results: {
      memory: MemoryRecord;
      score: number;
      reason: unknown;
      citations: EvidenceMessage[];
      tokenUpperBound: number;
    }[] = [];
    let used = 0;
    for (const item of scored) {
      if (results.length >= limit) break;
      const citations = [
        ...new Set([
          ...item.memory.evidenceIds,
          ...(item.memory.contextEvidenceIds || []),
        ]),
      ].map((id) => messages.get(id)!);
      const itemPayload = {
        memory: item.memory,
        citations,
        score: Number(item.score.toFixed(4)),
        reason: item.reason,
        tokenUpperBound: 0,
      };
      const tokenUpperBound =
        Buffer.byteLength(JSON.stringify(itemPayload), "utf8") + 32;
      if (used + tokenUpperBound > tokenBudget) continue;
      results.push({
        memory: item.memory,
        score: Number(item.score.toFixed(4)),
        reason: item.reason,
        citations,
        tokenUpperBound,
      });
      used += tokenUpperBound;
    }
    let awakened = false;
    this.store.transaction(() => {
      results.forEach((result) => {
        if (
          result.memory.lifecycle !== "sleeping" ||
          options.knownBefore ||
          options.to
        )
          return;
        result.memory.lifecycle = "active";
        this.store.putRecord("memories", result.memory.id, result.memory);
        this.store.putRecord("recalls", result.memory.id, {
          id: result.memory.id,
          at: this.clock(),
        });
        awakened = true;
      });
      if (awakened) this.store.setMeta("revision", String(this.revision + 1));
    });
    const reliable = results.some(
      (result) =>
        !result.memory.candidate &&
        result.memory.confidence >= 0.8 &&
        result.memory.lifecycle !== "invalid",
    );
    return {
      status: reliable ? "ok" : "insufficient_evidence",
      reason: reliable
        ? undefined
        : results.length
          ? "candidates_only"
          : scored.length
            ? "budget_too_small"
            : "no_reliable_match",
      results,
      tokenUpperBound: used,
      tokenBudget,
      budgetMethod: "utf8-byte-upper-bound-v1",
      revision: this.revision,
      capabilities: {
        chineseFts: true,
        semanticVectors: !!options.semantic,
        extractor: this.store.getMeta("extractor"),
      },
    };
  }
  graph(options: { at?: string; basis?: "date" | "knownDate" } = {}) {
    return this.store.transaction(() => this.buildGraph(options));
  }
  private buildGraph(options: { at?: string; basis?: "date" | "knownDate" }) {
    if (
      options.at &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(options.at) ||
        !Number.isFinite(Date.parse(options.at)))
    )
      error("Invalid graph snapshot date");
    if (options.basis && !["date", "knownDate"].includes(options.basis))
      error("Invalid graph time basis");
    const excluded = new PrivacyController(this).excludedIds("graph");
    const messages = (
      options.at
        ? historicalMessages(this.store, options.at, options.basis || "date")
        : this.store.listMessages()
    ).filter((message) => !excluded.has(message.id));
    const memories = options.at
      ? extractWithAdapter(messages, `${options.at}T23:59:59.999Z`).memories
      : excluded.size
        ? extractWithAdapter(messages, this.clock()).memories
        : this.memories();
    const growth = options.at
      ? reconcileGrowth(memories, messages, [], `${options.at}T23:59:59.999Z`)
      : this.growth();
    const raw = new Map(messages.map((message) => [message.id, message]));
    const graphNodes: GraphNode[] = [];
    const position = (
      id: string,
      cluster: string,
    ): [number, number, number] => {
      const prior = this.store.getRecord<[number, number, number]>(
        "positions",
        id,
      );
      if (prior) return prior;
      const center: Record<string, [number, number, number]> = {
        growth: [-10, 5, 0],
        creation: [-8, -5, 1],
        journey: [9, 5, 0],
        connection: [10, -5, -1],
      };
      const bytes = Buffer.from(hash(id), "hex");
      const next = center[cluster].map(
        (value, index) => value + (bytes[index] / 255 - 0.5) * 9,
      ) as [number, number, number];
      this.store.putRecord("positions", id, next);
      return next;
    };
    const dialogue = (ids: string[]) =>
      ids
        .map((id) => raw.get(id))
        .filter((message): message is EvidenceMessage => !!message)
        .map((message) => ({
          speaker: message.sender,
          text: message.content,
          date: message.eventAt.slice(0, 10),
          messageId: message.id,
          version: message.version,
        }));
    const first =
      messages
        .map((message) => message.eventAt)
        .sort()[0]
        ?.slice(0, 10) || this.store.getMeta('archive-created-at')?.slice(0,10) || "2025-01-01";
    const base = {
      status: "confirmed" as const,
      date: first,
      knownDate: first,
      evidence: [],
      summary: this.store.getMeta('archive-classification')?.startsWith('personal-daily')?'日常私有档案的逻辑核心，不代表历史证据':"结构化测试档案的逻辑核心",
    };
    graphNodes.push({
      ...base,
      id: "self-core",
      title: `${this.store.getMeta('character-display-name')||'回声'} · 自主成长`,
      type: "person",
      cluster: "growth",
      position: [-7, 0, 0],
    });
    graphNodes.push({
      ...base,
      id: "shared-core",
      title: "共同经历",
      type: "bridge",
      cluster: "journey",
      position: [7, 0, 0],
    });
    const subjects = [
      ...new Set(memories.flatMap((memory) => memory.participants)),
    ];
    subjects.forEach((subject) => {
      const own =
        memories.find((memory) => memory.subjectId === subject) ||
        memories.find((memory) => memory.participants.includes(subject))!;
      const evidence = messages.filter((message) =>
        own.evidenceIds.includes(message.id),
      );
      const names: Record<string, string> = {
        "user:linyu": "林屿",
        "ai:echo": "回声",
        "participant:chen": "陈禾",
        "participant:yao": "林遥",
      };
      const speaker = messages.find((message) => message.subjectId === subject);
      graphNodes.push({
        id: `p:${subject}`,
        title: speaker?.sender || names[subject] || subject,
        type: "person",
        cluster: own.cluster,
        position: position(`p:${subject}`, own.cluster),
        date:
          evidence
            .map((message) => message.eventAt)
            .sort()[0]
            ?.slice(0, 10) || first,
        knownDate:
          evidence
            .map((message) => message.recordedAt)
            .sort()[0]
            ?.slice(0, 10) || first,
        status: "confirmed",
        summary: `主体 ${subject} · ${speaker ? "直接发言者" : "原始对话中被提及的参与者"}`,
        evidence: dialogue(evidence.map((message) => message.id)),
      });
    });
    memories.forEach((memory) => {
      const status =
        memory.lifecycle === "invalid" || memory.conflictIds.length
          ? "conflict"
          : memory.candidate
            ? "inferred"
            : memory.lifecycle === "sleeping"
              ? "sleeping"
              : "confirmed";
      const versions = growth
        .filter(
          (version) =>
            version.key === memory.claimKey &&
            version.subjectId === memory.subjectId &&
            version.status !== "withdrawn" &&
            version.value,
        )
        .sort((left, right) => left.version - right.version);
      graphNodes.push({
        id: memoryId(memory.id),
        memoryId: memory.id,
        title: memory.title,
        type:
          memory.kind === "view" ||
          memory.kind === "fact" ||
          memory.kind === "growth"
            ? "idea"
            : memory.kind === "relationship"
              ? "bridge"
              : memory.kind === "emotion"
                ? "special"
                : "event",
        cluster: memory.cluster,
        position: position(memoryId(memory.id), memory.cluster),
        date: memory.eventAt.slice(0, 10),
        knownDate: memory.knownAt.slice(0, 10),
        status,
        candidate: memory.candidate,
        lifecycle: memory.lifecycle,
        assertion: memory.assertion,
        summary: `${memory.text} · ${memory.assertion} · 生命周期 ${memory.lifecycle} · 重要性 ${memory.importance.toFixed(2)} / 证据可信度 ${memory.confidence.toFixed(2)}`,
        evidence: dialogue(memory.evidenceIds),
        history: versions.map((version) => ({
          date: version.evidenceIds
            .map((id) => raw.get(id)?.recordedAt || version.createdAt)
            .sort()
            .at(-1)!
            .slice(0, 10),
          text: `V${version.version} · ${version.status} · ${version.value} · ${version.reason} · 持久记录 ${version.createdAt}`,
          growthVersionId: version.id,
          status: version.status,
        })),
      });
    });
    const cited = new Set(messages.map((message) => message.id));
    cited.forEach((id) => {
      const message = raw.get(id)!;
      const memory = memories.find((item) => item.evidenceIds.includes(id));
      const cluster = memory?.cluster || "connection";
      graphNodes.push({
        id: evidenceId(id),
        originalMessageId: id,
        title: `证据 · ${message.sender} ${message.eventAt.slice(5, 10)}`,
        type: "evidence",
        cluster,
        position: position(evidenceId(id), cluster),
        date: message.eventAt.slice(0, 10),
        knownDate: message.recordedAt.slice(0, 10),
        status: "confirmed",
        summary: `测试原始消息 ${message.id} · V${message.version} · ${message.source} · ${message.role} · ${memory ? "已提取，结论以断言状态为准" : "未形成可靠结构化记忆"}`,
        evidence: dialogue([id]),
      });
    });
    const ids = new Set(graphNodes.map((node) => node.id));
    const relations = options.at
      ? this.makeRelations(memories, messages)
      : this.relations();
    const graphEdges = relations
      .filter(
        (relation) => ids.has(relation.source) && ids.has(relation.target),
      )
      .map((relation) => ({
        source: relation.source,
        target: relation.target,
        type: relation.type,
        label: relation.label,
        date: relation.createdAt.slice(0, 10),
        knownDate: relation.knownAt.slice(0, 10),
        evidenceIds: relation.evidenceIds.map(evidenceId),
      }));
    const months = [
      ...new Set(
        graphNodes.flatMap((node) => [
          node.date.slice(0, 7),
          node.knownDate.slice(0, 7),
        ]),
      ),
    ].sort();
    const firstMonth = months[0] || "2025-01",
      lastMonth = months.at(-1) || "2025-12";
    const timelineDates: string[] = [];
    const start = new Date(`${firstMonth}-01T00:00:00Z`),
      end = new Date(`${lastMonth}-01T00:00:00Z`);
    for (
      let current = start;
      current <= end;
      current = new Date(
        Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 1),
      )
    )
      timelineDates.push(
        new Date(
          Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + 1, 0),
        )
          .toISOString()
          .slice(0, 10),
      );
    return {
      nodes: graphNodes,
      edges: graphEdges,
      timelineDates,
      revision: this.revision,
      at: options.at,
      basis: options.basis,
      isTest: true,
      source: "isolated-sqlite",
      extractor: this.store.getMeta("extractor"),
    };
  }
  close() {
    this.store.close();
  }
}
