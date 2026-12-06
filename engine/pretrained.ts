import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { EvidenceMessage } from "./types.ts";

export const PRETRAINED_MODEL = "Xenova/bge-small-zh-v1.5";
export const MODEL_CACHE = fileURLToPath(
  new URL("../dev-data/models/", import.meta.url),
);
export interface EvidenceSearchOptions {
  limit: number;
  subjectId?: string;
  aboutSubjectId?: string;
  intentQuery?: string;
  allowedSubjects?: readonly string[];
  from?: string;
  to?: string;
  knownBefore?: string;
  mode?: "lexical" | "semantic" | "hybrid";
}
export interface EvidenceHit {
  message: EvidenceMessage;
  score: number;
  channels: string[];
  similarity: number;
  lexicalCoverage: number;
  contextEvidenceIds: string[];
  verification: {
    grounded: true;
    promotesFact: false;
    stance: "direct-record" | "uncertain-record";
  };
}
export interface LocalEmbeddingBackend {
  id: string;
  embed(texts: string[], query: boolean): Promise<number[][]>;
}
const normalized = (value: string) => value.normalize("NFKC").toLowerCase();
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const endDate = (value?: string) =>
  value?.length === 10 ? `${value}T23:59:59.999Z` : value;
export function evidenceTerms(value: string): string[] {
  const text = normalized(value).replace(
    /还记得|记得|请问|能不能|那一次|那次|我们|你们/g,
    "",
  );
  const terms: string[] = [...(text.match(/[a-z0-9]+/g) || [])];
  for (const run of text.match(/[\p{Script=Han}]{2,}/gu) || []) {
    for (let index = 0; index < run.length - 1; index++)
      terms.push(run.slice(index, index + 2));
  }
  return [...new Set(terms)];
}
function cosine(left: number[], right: number[]) {
  if (
    !left.length ||
    left.length !== right.length ||
    !left.every(Number.isFinite) ||
    !right.every(Number.isFinite)
  )
    return 0;
  const denominator = Math.hypot(...left) * Math.hypot(...right);
  return denominator
    ? left.reduce((total, value, index) => total + value * right[index], 0) /
        denominator
    : 0;
}
function chunks(text: string): string[] {
  const characters = Array.from(text);
  const output: string[] = [];
  for (let index = 0; index < characters.length; index += 340)
    output.push(characters.slice(index, index + 380).join(""));
  return output.length ? output : [""];
}

/** Retrieval of original evidence never inserts extracted facts or graph edges. */
export class PretrainedRetriever {
  readonly model = PRETRAINED_MODEL;
  status = {
    trained: false,
    backend: "lexical-fallback",
    error: "",
    cacheDir: MODEL_CACHE,
  };
  private backend?: LocalEmbeddingBackend;
  private loading?: Promise<void>;
  private vectors = new Map<string, { owner: string; values: number[][] }>();
  private queries = new Map<string, number[]>();
  constructor(
    options: {
      backend?: LocalEmbeddingBackend;
      minimumSimilarity?: number;
    } = {},
  ) {
    this.backend = options.backend;
    this.minimumSimilarity = options.minimumSimilarity ?? 0.5;
    if (this.backend)
      this.status = { ...this.status, trained: true, backend: this.backend.id };
  }
  readonly minimumSimilarity: number;
  async initialize(options: { allowDownload?: boolean } = {}): Promise<void> {
    if (this.backend) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const libraryName = "@huggingface/transformers";
      const library = await import(libraryName);
      library.env.cacheDir = MODEL_CACHE;
      library.env.allowRemoteModels = options.allowDownload === true;
      library.env.useBrowserCache = false;
      try {
        const extractor = await library.pipeline(
          "feature-extraction",
          PRETRAINED_MODEL,
          {
            dtype: "int8",
            device: "cpu",
            cache_dir: MODEL_CACHE,
            local_files_only: options.allowDownload !== true,
            session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
          },
        );
        this.backend = {
          id: `${PRETRAINED_MODEL}/int8-cls`,
          async embed(texts, query) {
            const input = query
              ? texts.map(
                  (text) => `为这个句子生成表示以用于检索相关文章：${text}`,
                )
              : texts;
            const tensor = await extractor(input, {
              pooling: "cls",
              normalize: true,
              truncation: true,
              max_length: 512,
            });
            return tensor.tolist() as number[][];
          },
        };
        this.status = {
          ...this.status,
          trained: true,
          backend: this.backend.id,
          error: "",
        };
      } finally {
        // Query/document text can never be sent to a remote inference provider.
        library.env.allowRemoteModels = false;
      }
    })();
    try {
      await this.loading;
    } catch (error) {
      this.status.error = (error as Error).message;
      throw error;
    } finally {
      this.loading = undefined;
    }
  }
  clearCache(ids?: readonly string[]) {
    if (!ids) {
      this.vectors.clear();
      this.queries.clear();
      return;
    }
    const removed = new Set(ids);
    for (const [key, item] of this.vectors)
      if (removed.has(item.owner)) this.vectors.delete(key);
    this.queries.clear();
  }
  async search(
    query: string,
    messages: readonly EvidenceMessage[],
    options: EvidenceSearchOptions,
  ): Promise<EvidenceHit[]> {
    if (
      !Number.isInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > 100
    )
      throw new Error("Evidence retrieval limit must be 1..100");
    if (!query.trim()) return [];
    const years = query.match(/(?:19|20)\d{2}/g) || [];
    const permitted = messages.filter(
      (message) =>
        !message.deletedAt &&
        message.isTest === true &&
        message.scope === "test-private" &&
        /^(mock|test):/.test(message.source) &&
        message.source !== "test:context-question" &&
        !["summary", "quote"].includes(message.role) &&
        !message.parentIds?.length &&
        (message.role === "ai"
          ? message.subjectId.startsWith("ai:")
          : message.role === "user"
            ? message.subjectId.startsWith("user:")
            : message.role === "participant" &&
              message.subjectId.startsWith("participant:")) &&
        (!options.allowedSubjects ||
          options.allowedSubjects.includes(message.subjectId)) &&
        (!options.from || message.eventAt >= options.from) &&
        (!options.to || message.eventAt <= endDate(options.to)!) &&
        (!options.knownBefore ||
          message.recordedAt <= endDate(options.knownBefore)!),
    );
    const candidates = permitted.filter(
      (message) =>
        (!options.subjectId || message.subjectId === options.subjectId) &&
        (!years.length ||
          years.every(
            (year) =>
              message.content.includes(year) ||
              (!/(?:19|20)\d{2}/.test(message.content) &&
                message.eventAt.startsWith(year)),
          )),
    );
    const validIds = new Set(candidates.map((message) => message.id));
    for (const [key, item] of this.vectors)
      if (!validIds.has(item.owner)) this.vectors.delete(key);
    const terms = evidenceTerms(query);
    const order = new Map(
      messages.map((message, index) => [message.id, index]),
    );
    const previousByMessage = new Map<string, EvidenceMessage>();
    const previousBySession = new Map<string, EvidenceMessage>();
    const permittedById = new Map(
      permitted.map((message) => [message.id, message]),
    );
    for (const message of [...permitted].sort(
      (a, b) =>
        a.recordedAt.localeCompare(b.recordedAt) ||
        order.get(a.id)! - order.get(b.id)!,
    )) {
      const previous = message.replyToId
        ? permittedById.get(message.replyToId)
        : previousBySession.get(message.sessionId);
      if (
        previous &&
        previous.sessionId === message.sessionId &&
        previous.recordedAt <= message.recordedAt
      )
        previousByMessage.set(message.id, previous);
      if (
        options.allowedSubjects ||
        !options.subjectId ||
        message.subjectId === options.subjectId
      )
        previousBySession.set(message.sessionId, message);
    }
    const scored = candidates.map((message) => {
      const context =
        message.content.length <= 80
          ? previousByMessage.get(message.id)
          : undefined;
      const document = context
        ? `会话前文：${context.content}\n原始回复：${message.content}`
        : message.content;
      const text = normalized(document);
      const exact = text.includes(normalized(query).trim());
      const coverage = terms.length
        ? terms.filter((term) => text.includes(term)).length / terms.length
        : 0;
      return {
        message,
        document,
        contextEvidenceIds: context ? [context.id] : [],
        exact,
        coverage,
        lexical: (exact ? 3 : 0) + coverage,
        similarity: 0,
      };
    });
    const mode = options.mode || "hybrid";
    if (mode !== "lexical") {
      if (!this.backend) {
        try {
          await this.initialize();
        } catch {
          /* Capability and error explicitly report cache-only fallback. */
        }
      }
      if (this.backend) {
        try {
          const queryKey = digest(query);
          let vector = this.queries.get(queryKey);
          if (!vector) {
            vector = (await this.backend.embed([query], true))[0];
            this.queries.set(queryKey, vector);
          }
          for (const item of scored) {
            const key = digest(
              `${item.message.id}@${item.message.version}|${item.document}`,
            );
            let stored = this.vectors.get(key);
            if (!stored) {
              stored = {
                owner: item.message.id,
                values: await this.backend.embed(chunks(item.document), false),
              };
              this.vectors.set(key, stored);
            }
            item.similarity = Math.max(
              0,
              ...stored.values.map((value) => cosine(vector!, value)),
            );
          }
          if (this.queries.size > 128)
            this.queries.delete(this.queries.keys().next().value!);
        } catch (error) {
          this.status.error = (error as Error).message;
          if (mode === "semantic") return [];
        }
      } else if (mode === "semantic") return [];
    }
    const lexicalOrder = [...scored].sort(
      (a, b) =>
        b.lexical - a.lexical || a.message.id.localeCompare(b.message.id),
    );
    const semanticOrder = [...scored].sort(
      (a, b) =>
        b.similarity - a.similarity || a.message.id.localeCompare(b.message.id),
    );
    const lexicalRanks = new Map(
      lexicalOrder.map((item, index) => [item.message.id, index + 1]),
    );
    const semanticRanks = new Map(
      semanticOrder.map((item, index) => [item.message.id, index + 1]),
    );
    const semanticFloor = Math.max(
      this.minimumSimilarity,
      Math.max(0, ...scored.map((item) => item.similarity)) - 0.06,
    );
    return scored
      .filter((item) =>
        mode === "semantic"
          ? item.similarity >= semanticFloor
          : item.exact ||
            item.coverage >= 0.55 ||
            item.similarity >= semanticFloor,
      )
      .map((item) => {
        const channels: string[] = [];
        if (item.exact || item.coverage >= 0.55)
          channels.push("original-keyword");
        if (mode !== "lexical" && item.similarity >= semanticFloor)
          channels.push("local-pretrained-vector");
        const rrf =
          (mode !== "semantic" && item.lexical > 0
            ? 1 / (60 + lexicalRanks.get(item.message.id)!)
            : 0) +
          (mode !== "lexical" && item.similarity > 0
            ? 1 / (60 + semanticRanks.get(item.message.id)!)
            : 0);
        return {
          message: item.message,
          score:
            mode === "semantic"
              ? item.similarity
              : rrf + (item.exact ? 0.008 : 0) + item.coverage * 0.003,
          channels,
          similarity: item.similarity,
          lexicalCoverage: item.coverage,
          contextEvidenceIds: item.contextEvidenceIds,
          verification: {
            grounded: true as const,
            promotesFact: false as const,
            stance: /也许|可能|假设|如果|玩笑|反讽|不确定|好像/.test(
              item.message.content,
            )
              ? ("uncertain-record" as const)
              : ("direct-record" as const),
          },
        };
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.similarity - a.similarity ||
          a.message.id.localeCompare(b.message.id),
      )
      .slice(0, options.limit);
  }
}
