import { DatabaseSync } from "node:sqlite";
import { mkdirSync, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvidenceInput, EvidenceMessage } from "./types.ts";
import { originalTerms } from "./original-index.ts";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const inputFields = [
  "id",
  "sessionId",
  "sender",
  "subjectId",
  "role",
  "content",
  "eventAt",
  "recordedAt",
  "source",
  "scope",
  "isTest",
  "parentIds",
  "replyToId",
  "originId",
] as const;
const roles = new Set(["user", "ai", "participant", "quote", "summary"]);

function failure(message: string, status = 400): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function isWithin(root: string, path: string): boolean {
  const pathRelative = relative(root, path);
  return (
    pathRelative !== "" &&
    !pathRelative.startsWith(`..${sep}`) &&
    pathRelative !== ".." &&
    !isAbsolute(pathRelative)
  );
}

function rejectSymbolicLink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink())
      throw failure("Symbolic links are forbidden in database paths", 403);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

/** SQLite, WAL and journals are all restricted to this prototype's dev-data tree. */
export function resolvePath(path: string): string {
  if (path === ":memory:") return path;
  if (typeof path !== "string" || !path.trim() || path.includes("\0"))
    throw failure("Invalid test database path");
  const supplied = resolve(path);
  const lexicalRoot = resolve(projectRoot, "dev-data");
  if (!isWithin(lexicalRoot, supplied))
    throw failure(
      "Database must be inside this project's dev-data directory",
      403,
    );
  const canonicalRoot = realpathSync(projectRoot);
  const candidate = join(canonicalRoot, relative(projectRoot, supplied));
  const components = relative(canonicalRoot, candidate).split(sep);
  let cursor = canonicalRoot;
  for (const component of components) {
    cursor = join(cursor, component);
    rejectSymbolicLink(cursor);
  }
  mkdirSync(dirname(candidate), { recursive: true });
  const realParent = realpathSync(dirname(candidate));
  const permittedRoot = join(canonicalRoot, "dev-data");
  if (realParent !== permittedRoot && !isWithin(permittedRoot, realParent))
    throw failure("Database path escaped the development directory", 403);
  rejectSymbolicLink(candidate);
  return candidate;
}

function validate(input: EvidenceInput): EvidenceInput {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw failure("Evidence must be an object");
  for (const field of inputFields.filter(
    (field) =>
      field !== "isTest" &&
      field !== "parentIds" &&
      field !== "replyToId" &&
      field !== "originId",
  )) {
    if (typeof input[field] !== "string" || !input[field].trim())
      throw failure(`Invalid evidence field ${field}`);
  }
  if (input.isTest !== true || input.scope !== "test-private")
    throw failure(
      "Only explicitly marked test-private evidence is accepted",
      403,
    );
  if (!/^(mock|test):/.test(input.source))
    throw failure("Evidence source must use mock: or test:", 403);
  if (!roles.has(input.role)) throw failure("Unsupported evidence role");
  if (
    input.replyToId !== undefined &&
    (typeof input.replyToId !== "string" ||
      !input.replyToId.trim() ||
      input.replyToId === input.id)
  )
    throw failure("replyToId must reference a different message ID");
  if (
    input.originId !== undefined &&
    (typeof input.originId !== "string" || !input.originId.trim())
  )
    throw failure("originId must be a nonempty lineage ID");
  if (
    input.parentIds !== undefined &&
    (!Array.isArray(input.parentIds) ||
      input.parentIds.some(
        (id) => typeof id !== "string" || !id.trim() || id === input.id,
      ))
  )
    throw failure("parentIds must contain other evidence IDs");
  if (input.parentIds)
    input = { ...input, parentIds: [...new Set(input.parentIds)].sort() };
  for (const field of ["eventAt", "recordedAt"] as const) {
    const value = input[field];
    const parsed = new Date(value);
    if (
      !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== value.slice(0, 10)
    )
      throw failure(`Invalid ISO UTC date ${field}`);
  }
  if (new Date(input.recordedAt).getTime() < new Date(input.eventAt).getTime())
    throw failure("recordedAt cannot precede eventAt");
  // Fixed field order makes repeated submissions independent of JSON key order.
  return Object.fromEntries(
    inputFields.map((field) => [field, input[field]]),
  ) as unknown as EvidenceInput;
}

function inputOnly(message: EvidenceMessage): EvidenceInput {
  return Object.fromEntries(
    inputFields.map((field) => [field, message[field]]),
  ) as unknown as EvidenceInput;
}

export class EvidenceStore {
  readonly db: DatabaseSync;
  readonly path: string;
  private depth = 0;

  constructor(path: string) {
    this.path = resolvePath(path);
    this.db = new DatabaseSync(this.path);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS message_versions (message_id TEXT NOT NULL REFERENCES messages(id), version INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(message_id,version));
      CREATE TABLE IF NOT EXISTS records (namespace TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(namespace,id));
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED, text);
      CREATE VIRTUAL TABLE IF NOT EXISTS original_search USING fts5(id UNINDEXED, text);
      CREATE TABLE IF NOT EXISTS audits (id INTEGER PRIMARY KEY, time TEXT NOT NULL, action TEXT NOT NULL, json TEXT NOT NULL);
    `);
    if (this.getMeta("original-index-version") !== "2")
      this.transaction(() => {
        this.db.exec("DELETE FROM original_search");
        for (const message of this.listMessages())
          this.updateOriginalIndex(message);
        this.setMeta("original-index-version", "2");
      });
  }

  transaction<T>(operation: () => T): T {
    const level = this.depth++;
    const savepoint = `store_level_${level}`;
    try {
      this.db.exec(level ? `SAVEPOINT ${savepoint}` : "BEGIN IMMEDIATE");
      const result = operation();
      if (result && typeof (result as { then?: unknown }).then === "function")
        throw failure("SQLite operations must be synchronous");
      this.db.exec(level ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT");
      return result;
    } catch (error) {
      try {
        this.db.exec(
          level
            ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`
            : "ROLLBACK",
        );
      } catch {
        /* Preserve the original database error. */
      }
      throw error;
    } finally {
      this.depth--;
    }
  }

  ingest(input: EvidenceInput): {
    message: EvidenceMessage;
    duplicate: boolean;
  } {
    const normalized = validate(input);
    return this.transaction(() => {
      const previous = this.getMessage(input.id, { includeDeleted: true });
      if (previous) {
        if (previous.deletedAt)
          throw failure("Deleted evidence requires explicit restore", 409);
        if (JSON.stringify(inputOnly(previous)) !== JSON.stringify(normalized))
          throw failure(
            "Message ID already exists with different content; use explicit revision",
            409,
          );
        return { message: previous, duplicate: true };
      }
      this.validateParents(normalized, false);
      const message: EvidenceMessage = {
        ...normalized,
        version: 1,
        deletedAt: null,
      };
      this.db
        .prepare("INSERT INTO messages(id,json) VALUES (?,?)")
        .run(message.id, JSON.stringify(message));
      this.saveVersion(message);
      this.updateOriginalIndex(message);
      this.audit("message_ingested", {
        id: message.id,
        version: message.version,
      });
      return { message, duplicate: false };
    });
  }

  revise(
    id: string,
    patch: Partial<EvidenceInput>,
    reason: string,
  ): EvidenceMessage {
    if (typeof reason !== "string" || !reason.trim())
      throw failure("A revision reason is required");
    if (!patch || typeof patch !== "object" || Array.isArray(patch))
      throw failure("Revision patch must be an object");
    if (
      Object.keys(patch).some(
        (field) =>
          !inputFields.includes(field as (typeof inputFields)[number]) ||
          ["id", "isTest", "scope", "source"].includes(field),
      )
    )
      throw failure("Revision cannot modify protected fields");
    return this.transaction(() => {
      const previous = this.getMessage(id);
      if (!previous) throw failure("Active evidence not found", 404);
      const normalized = validate({ ...inputOnly(previous), ...patch });
      this.validateParents(normalized);
      if (JSON.stringify(normalized) === JSON.stringify(inputOnly(previous)))
        return previous;
      const message = {
        ...normalized,
        version: previous.version + 1,
        deletedAt: null,
      };
      this.saveCurrent(message);
      this.saveVersion(message);
      this.audit("message_revised", { id, version: message.version, reason });
      return message;
    });
  }

  getMessage(
    id: string,
    options: { includeDeleted?: boolean } = {},
  ): EvidenceMessage | undefined {
    const row = this.db
      .prepare("SELECT json FROM messages WHERE id=?")
      .get(id) as { json: string } | undefined;
    if (!row) return undefined;
    const message = JSON.parse(row.json) as EvidenceMessage;
    return message.deletedAt && !options.includeDeleted ? undefined : message;
  }

  listMessages(options: { includeDeleted?: boolean } = {}): EvidenceMessage[] {
    const rows = this.db
      .prepare("SELECT json FROM messages ORDER BY id")
      .all() as { json: string }[];
    return rows
      .map((row) => JSON.parse(row.json) as EvidenceMessage)
      .filter((message) => options.includeDeleted || !message.deletedAt);
  }

  versions(id: string): EvidenceMessage[] {
    if (!this.getMessage(id)) return [];
    return (
      this.db
        .prepare(
          "SELECT json FROM message_versions WHERE message_id=? ORDER BY version",
        )
        .all(id) as { json: string }[]
    ).map((row) => JSON.parse(row.json));
  }

  deleteMessage(id: string, at = new Date().toISOString()): EvidenceMessage {
    if (!Number.isFinite(Date.parse(at)))
      throw failure("Invalid deletion timestamp");
    return this.transaction(() => {
      const previous = this.getMessage(id, { includeDeleted: true });
      if (!previous) throw failure("Evidence not found", 404);
      if (previous.deletedAt) return previous;
      const message = { ...previous, deletedAt: at };
      this.saveCurrent(message);
      // Derived graph and growth cleanup is owned by the enclosing engine transaction.
      this.db.prepare("DELETE FROM search WHERE id=?").run(id);
      this.audit("message_deleted", { id, at });
      return message;
    });
  }

  restoreMessage(id: string): EvidenceMessage {
    return this.transaction(() => {
      const previous = this.getMessage(id, { includeDeleted: true });
      if (!previous) throw failure("Evidence not found", 404);
      if (!previous.deletedAt) return previous;
      const message = { ...previous, deletedAt: null };
      this.saveCurrent(message);
      this.audit("message_restored", { id });
      return message;
    });
  }

  putRecord(namespace: string, id: string, value: unknown): void {
    this.db
      .prepare(
        "INSERT INTO records(namespace,id,json) VALUES (?,?,?) ON CONFLICT(namespace,id) DO UPDATE SET json=excluded.json",
      )
      .run(namespace, id, JSON.stringify(value));
  }
  getRecord<T>(namespace: string, id: string): T | undefined {
    const row = this.db
      .prepare("SELECT json FROM records WHERE namespace=? AND id=?")
      .get(namespace, id) as { json: string } | undefined;
    return row ? (JSON.parse(row.json) as T) : undefined;
  }
  listRecords<T>(namespace: string): T[] {
    return (
      this.db
        .prepare("SELECT json FROM records WHERE namespace=? ORDER BY id")
        .all(namespace) as { json: string }[]
    ).map((row) => JSON.parse(row.json) as T);
  }
  clearRecords(namespace: string): void {
    this.db.prepare("DELETE FROM records WHERE namespace=?").run(namespace);
  }
  deleteRecord(namespace: string, id: string): void {
    this.db
      .prepare("DELETE FROM records WHERE namespace=? AND id=?")
      .run(namespace, id);
  }
  getMeta(key: string): string | undefined {
    return (
      this.db.prepare("SELECT value FROM metadata WHERE key=?").get(key) as
        | { value: string }
        | undefined
    )?.value;
  }
  setMeta(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(key, value);
  }
  audit(action: string, data: unknown): void {
    this.db
      .prepare("INSERT INTO audits(time,action,json) VALUES (?,?,?)")
      .run(new Date().toISOString(), action, JSON.stringify(data));
  }
  audits(): { id: number; time: string; action: string; data: unknown }[] {
    return (
      this.db.prepare("SELECT * FROM audits ORDER BY id").all() as {
        id: number;
        time: string;
        action: string;
        json: string;
      }[]
    ).map((row) => ({
      id: row.id,
      time: row.time,
      action: row.action,
      data: JSON.parse(row.json),
    }));
  }
  close(): void {
    this.db.close();
  }
  private saveCurrent(message: EvidenceMessage): void {
    this.updateOriginalIndex(message);
    this.db
      .prepare("UPDATE messages SET json=? WHERE id=?")
      .run(JSON.stringify(message), message.id);
  }
  private updateOriginalIndex(message: EvidenceMessage) {
    const row = this.db
      .prepare("SELECT rowid AS source_row FROM messages WHERE id=?")
      .get(message.id) as { source_row: number } | undefined;
    if (!row) return;
    this.db
      .prepare("DELETE FROM original_search WHERE rowid=?")
      .run(row.source_row);
    if (
      !message.deletedAt &&
      message.role !== "summary" &&
      !message.parentIds?.length
    )
      this.db
        .prepare("INSERT INTO original_search(rowid,id,text) VALUES(?,?,?)")
        .run(
          row.source_row,
          message.id,
          originalTerms(message.content).join(" "),
        );
  }
  searchOriginal(
    query: string,
    messages: readonly EvidenceMessage[],
    limit = 30,
  ) {
    const terms = originalTerms(query);
    if (!terms.length || !messages.length) return [];
    return this.db
      .prepare(
        "SELECT id,bm25(original_search) AS score FROM original_search WHERE original_search MATCH ? AND id IN (SELECT value FROM json_each(?)) ORDER BY score,id LIMIT ?",
      )
      .all(
        terms
          .map((term) => '"' + term.replaceAll('"', '""') + '"')
          .join(" OR "),
        JSON.stringify(messages.map((message) => message.id)),
        limit,
      ) as { id: string; score: number }[];
  }
  private validateParents(input: EvidenceInput, checkAncestors = true): void {
    const pending = [...(input.parentIds || [])];
    const visited = new Set<string>();
    while (pending.length) {
      const id = pending.pop()!;
      if (id === input.id)
        throw failure("Evidence provenance cannot contain a cycle");
      if (visited.has(id)) continue;
      visited.add(id);
      const source = this.getMessage(id);
      if (!source) throw failure("Parent evidence must be active");
      if (checkAncestors) pending.push(...(source.parentIds || []));
    }
  }
  private saveVersion(message: EvidenceMessage): void {
    this.db
      .prepare(
        "INSERT INTO message_versions(message_id,version,json) VALUES (?,?,?)",
      )
      .run(message.id, message.version, JSON.stringify(message));
  }
}
