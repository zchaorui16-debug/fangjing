import type { DatabaseSync } from "node:sqlite";
import type { EvidenceMessage } from "./types.ts";

function freezeMessage(message: EvidenceMessage): EvidenceMessage {
  if (message.parentIds) Object.freeze(message.parentIds);
  return Object.freeze(message);
}
/** Experimental cache over the isolated database. It never owns authoritative text. */
export class IncrementalSnapshot {
  private messages = new Map<string, EvidenceMessage>();
  private children = new Map<string, Set<string>>();
  private visibility = new Map<string, string>();
  private deletedIds = new Set<string>();
  private missingParents = new Set<string>();
  private snapshotCache = new Map<boolean, readonly EvidenceMessage[]>();
  private lastSequence = -1;
  private policySequence = 0;
  private exclusionCache = new Map<string, ReadonlySet<string>>();
  readonly diagnostics = {
    rebuilds: 0,
    incrementalReads: 0,
    changedMessages: 0,
    transactionBypasses: 0,
  };
  readonly db: DatabaseSync;
  readonly retainedChanges: number;
  constructor(db: DatabaseSync, retainedChanges = 10000) {
    this.db = db;
    this.retainedChanges = retainedChanges;
    if (!Number.isInteger(retainedChanges) || retainedChanges < 2)
      throw new Error("Invalid retained journal length");
    if (db.isTransaction)
      throw new Error("Install snapshot journal outside a transaction");
    db.exec(
      `CREATE TABLE IF NOT EXISTS phase38_snapshot_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,id TEXT NOT NULL);`,
    );
    db.exec(
      "CREATE TABLE IF NOT EXISTS phase38_snapshot_settings(id INTEGER PRIMARY KEY CHECK(id=1),retained INTEGER NOT NULL)",
    );
    const settings = db
      .prepare("SELECT retained FROM phase38_snapshot_settings WHERE id=1")
      .get() as { retained: number } | undefined;
    if (settings && settings.retained !== retainedChanges)
      throw new Error("Journal retention differs from installed configuration");
    if (!settings)
      db.prepare(
        "INSERT INTO phase38_snapshot_settings(id,retained) VALUES(1,?)",
      ).run(retainedChanges);
    for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
      const row = operation === "DELETE" ? "old" : "new";
      db.exec(`CREATE TRIGGER IF NOT EXISTS phase38_snapshot_messages_${operation.toLowerCase()} AFTER ${operation} ON messages BEGIN
        INSERT INTO phase38_snapshot_changes(kind,id) VALUES('message',${row}.id);
        DELETE FROM phase38_snapshot_changes WHERE seq<(SELECT max(seq)-${retainedChanges} FROM phase38_snapshot_changes);
      END;`);
      const condition =
        operation === "UPDATE"
          ? "old.namespace='visibility' OR new.namespace='visibility'"
          : `${row}.namespace='visibility'`;
      db.exec(`CREATE TRIGGER IF NOT EXISTS phase38_snapshot_visibility_${operation.toLowerCase()} AFTER ${operation} ON records WHEN ${condition} BEGIN
        INSERT INTO phase38_snapshot_changes(kind,id) VALUES('policy',${row}.id);
        DELETE FROM phase38_snapshot_changes WHERE seq<(SELECT max(seq)-${retainedChanges} FROM phase38_snapshot_changes);
      END;`);
    }
    this.rebuild();
  }
  invalidate() {
    this.lastSequence = -1;
    this.policySequence = 0;
    this.messages.clear();
    this.children.clear();
    this.visibility.clear();
    this.deletedIds.clear();
    this.missingParents.clear();
    this.snapshotCache.clear();
    this.exclusionCache.clear();
  }
  private replace(id: string, next?: EvidenceMessage) {
    this.snapshotCache.clear();
    const prior = this.messages.get(id);
    for (const parent of prior?.parentIds || []) {
      const children = this.children.get(parent);
      children?.delete(id);
      if (children?.size === 0) {
        this.children.delete(parent);
        this.missingParents.delete(parent);
      }
    }
    if (!next) {
      this.messages.delete(id);
      this.deletedIds.delete(id);
      if (this.children.has(id)) this.missingParents.add(id);
      return;
    }
    this.messages.set(id, freezeMessage(next));
    this.missingParents.delete(id);
    if (next.deletedAt) this.deletedIds.add(id);
    else this.deletedIds.delete(id);
    for (const parent of next.parentIds || []) {
      const children = this.children.get(parent) || new Set<string>();
      children.add(id);
      this.children.set(parent, children);
      if (!this.messages.has(parent)) this.missingParents.add(parent);
    }
  }
  private loadPolicies() {
    this.visibility.clear();
    for (const row of this.db
      .prepare("SELECT id,json FROM records WHERE namespace='visibility'")
      .all() as { id: string; json: string }[]) {
      const policy = JSON.parse(row.json);
      this.visibility.set(row.id, policy.mode);
    }
  }
  private rebuild() {
    this.messages.clear();
    this.children.clear();
    this.exclusionCache.clear();
    this.deletedIds.clear();
    this.missingParents.clear();
    this.snapshotCache.clear();
    for (const row of this.db
      .prepare("SELECT id,json FROM messages ORDER BY id")
      .all() as { id: string; json: string }[])
      this.replace(row.id, JSON.parse(row.json));
    this.loadPolicies();
    this.lastSequence = Number(
      (
        this.db
          .prepare(
            "SELECT coalesce(max(seq),0) AS value FROM phase38_snapshot_changes",
          )
          .get() as { value: number }
      ).value,
    );
    this.policySequence = Number(
      (
        this.db
          .prepare(
            "SELECT coalesce(max(seq),0) AS value FROM phase38_snapshot_changes WHERE kind='policy'",
          )
          .get() as { value: number }
      ).value,
    );
    this.diagnostics.rebuilds++;
  }
  private refresh() {
    const bounds = this.db
      .prepare(
        "SELECT coalesce(min(seq),0) AS lo,coalesce(max(seq),0) AS hi FROM phase38_snapshot_changes",
      )
      .get() as { lo: number; hi: number };
    if (
      this.lastSequence < 0 ||
      bounds.hi < this.lastSequence ||
      (bounds.lo > this.lastSequence + 1 && bounds.hi !== this.lastSequence)
    ) {
      this.rebuild();
      return;
    }
    if (bounds.hi === this.lastSequence) return;
    const changes = this.db
      .prepare(
        "SELECT seq,kind,id FROM phase38_snapshot_changes WHERE seq>? ORDER BY seq",
      )
      .all(this.lastSequence) as { seq: number; kind: string; id: string }[];
    const ids = new Set(
      changes
        .filter((change) => change.kind === "message")
        .map((change) => change.id),
    );
    for (const id of ids) {
      const row = this.db
        .prepare("SELECT json FROM messages WHERE id=?")
        .get(id) as { json: string } | undefined;
      this.replace(id, row ? JSON.parse(row.json) : undefined);
      this.diagnostics.changedMessages++;
    }
    const policies = changes.filter((change) => change.kind === "policy");
    if (policies.length) {
      this.loadPolicies();
      this.policySequence = policies.at(-1)!.seq;
    }
    this.lastSequence = bounds.hi;
    this.exclusionCache.clear();
    this.diagnostics.incrementalReads++;
  }
  /** Reads in an active transaction are ephemeral so rollback cannot poison shared state. */
  private view() {
    if (this.db.isTransaction) {
      this.diagnostics.transactionBypasses++;
      const messages = new Map<string, EvidenceMessage>();
      for (const row of this.db
        .prepare("SELECT id,json FROM messages ORDER BY id")
        .all() as { id: string; json: string }[])
        messages.set(row.id, freezeMessage(JSON.parse(row.json)));
      const visibility = new Map<string, string>();
      for (const row of this.db
        .prepare("SELECT id,json FROM records WHERE namespace='visibility'")
        .all() as { id: string; json: string }[])
        visibility.set(row.id, JSON.parse(row.json).mode);
      return { messages, visibility, temporary: true };
    }
    this.refresh();
    return {
      messages: this.messages,
      visibility: this.visibility,
      temporary: false,
    };
  }
  snapshot(includeDeleted = false): readonly EvidenceMessage[] {
    const view = this.view();
    const existing = !view.temporary
      ? this.snapshotCache.get(includeDeleted)
      : undefined;
    if (existing) return existing;
    const rows = Object.freeze(
      [...view.messages.values()]
        .filter((message) => includeDeleted || !message.deletedAt)
        .sort((a, b) => Buffer.compare(Buffer.from(a.id), Buffer.from(b.id))),
    );
    if (!view.temporary) this.snapshotCache.set(includeDeleted, rows);
    return rows;
  }
  excluded(purpose: "graph" | "recall" | "context"): ReadonlySet<string> {
    const view = this.view();
    const cached = !view.temporary
      ? this.exclusionCache.get(purpose)
      : undefined;
    if (cached) return new Set(cached);
    const excluded = new Set<string>(
      view.temporary ? [] : [...this.deletedIds, ...this.missingParents],
    );
    if (view.temporary)
      for (const message of view.messages.values()) {
        if (message.deletedAt) excluded.add(message.id);
        // A physically missing parent is never allowed to support a surviving derivative.
        for (const parent of message.parentIds || [])
          if (!view.messages.has(parent)) excluded.add(parent);
      }
    for (const [id, mode] of view.visibility)
      if (
        (mode === "hidden" && purpose === "graph") ||
        (mode === "no-recall" && purpose !== "graph")
      )
        excluded.add(id);
    const children = view.temporary
      ? new Map<string, Set<string>>()
      : this.children;
    if (view.temporary)
      for (const message of view.messages.values())
        for (const parent of message.parentIds || []) {
          const ids = children.get(parent) || new Set<string>();
          ids.add(message.id);
          children.set(parent, ids);
        }
    const queue = [...excluded];
    for (let index = 0; index < queue.length; index++)
      for (const child of children.get(queue[index]) || [])
        if (!excluded.has(child)) {
          excluded.add(child);
          queue.push(child);
        }
    if (!view.temporary) this.exclusionCache.set(purpose, excluded);
    return new Set(excluded);
  }
  epochs() {
    if (this.db.isTransaction)
      throw new Error("Uncommitted snapshot has no reusable epoch");
    this.view();
    return { data: this.lastSequence, policy: this.policySequence };
  }
}
