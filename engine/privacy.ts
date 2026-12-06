import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
  lstatSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolvePath } from "./store.ts";
import type { MemoryEngine } from "./service.ts";
import type { EvidenceMessage } from "./types.ts";
const memoryOwners = new WeakMap<object, string>();

type Visibility = "hidden" | "no-recall" | "normal";
interface Backup {
  format: "memory-test-backup/1";
  createdAt: string;
  messages: EvidenceMessage[];
  versions: EvidenceMessage[];
  versionTimes: { id: string; value: unknown }[];
}
function fail(message: string, status = 400): never {
  throw Object.assign(new Error(message), { status });
}

export class PrivacyController {
  readonly engine: MemoryEngine;
  readonly backupDirectory: string;
  constructor(engine: MemoryEngine) {
    this.engine = engine;
    if (engine.store.path === ":memory:" && !memoryOwners.has(engine.store))
      memoryOwners.set(engine.store, randomUUID());
    const owner = createHash("sha256")
      .update(memoryOwners.get(engine.store) || engine.store.path)
      .digest("hex")
      .slice(0, 20);
    const root = fileURLToPath(
      new URL(`../dev-data/backups/${owner}/`, import.meta.url),
    );
    this.backupDirectory = dirname(resolvePath(join(root, "placeholder.json")));
  }
  private backupPath(name: string) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name))
      fail("Backup name must be a simple identifier");
    return resolvePath(join(this.backupDirectory, `${name}.json`));
  }
  setVisibility(id: string, mode: Visibility) {
    this.engine.invalidateEvidenceCache();
    if (!["hidden", "no-recall", "normal"].includes(mode))
      fail("Unknown privacy mode");
    if (!this.engine.store.getMessage(id))
      fail("Active evidence not found", 404);
    this.engine.store.transaction(() => {
      this.engine.store.putRecord("visibility", id, { id, mode });
      this.engine.store.setMeta("revision", String(this.engine.revision + 1));
      this.engine.store.setMeta(
        "consistency-revision",
        String(this.engine.consistencyRevision + 1),
      );
    });
    return { id, mode, revision: this.engine.revision };
  }
  excludedIds(purpose: "graph" | "recall" | "context"): Set<string> {
    const records = this.engine.store.listRecords<{
      id: string;
      mode: Visibility;
    }>("visibility");
    const excluded = new Set(
      records
        .filter(
          (record) =>
            (record.mode === "hidden" && purpose === "graph") ||
            (record.mode === "no-recall" && purpose !== "graph"),
        )
        .map((record) => record.id),
    );
    this.engine.store
      .listMessages({ includeDeleted: true })
      .filter((message) => !!message.deletedAt)
      .forEach((message) => excluded.add(message.id));
    const messages = this.engine.store.listMessages({ includeDeleted: true });
    let expanded = true;
    while (expanded) {
      expanded = false;
      messages.forEach((message) => {
        if (
          !excluded.has(message.id) &&
          message.parentIds?.some((parent) => excluded.has(parent))
        ) {
          excluded.add(message.id);
          expanded = true;
        }
      });
    }
    return excluded;
  }
  createBackup(name: string) {
    const path = this.backupPath(name);
    const store = this.engine.store;
    const snapshot = store.transaction<Backup>(() => {
      const messages = store.listMessages();
      const ids = new Set(messages.map((message) => message.id));
      const times = store.db
        .prepare(
          "SELECT id,json FROM records WHERE namespace='evidence-version-times'",
        )
        .all() as { id: string; json: string }[];
      return {
        format: "memory-test-backup/1",
        createdAt: this.engine.clock(),
        messages,
        versions: messages.flatMap((message) => store.versions(message.id)),
        versionTimes: times
          .filter((row) => [...ids].some((id) => row.id.startsWith(`${id}@`)))
          .map((row) => ({ id: row.id, value: JSON.parse(row.json) })),
      };
    });
    writeFileSync(path, JSON.stringify(snapshot), {
      encoding: "utf8",
      flag: "wx",
    });
    store.putRecord("controlled-backups", name, {
      name,
      digest: createHash("sha256")
        .update(JSON.stringify(snapshot))
        .digest("hex"),
      createdAt: snapshot.createdAt,
    });
    return {
      name,
      messages: snapshot.messages.length,
      createdAt: snapshot.createdAt,
      retained: "active evidence and original revisions only",
    };
  }
  restoreBackup(name: string) {
    const snapshot = this.readBackup(this.backupPath(name));
    const store = this.engine.store;
    return store.transaction(() => {
      let restored = 0,
        skipped = 0;
      const pending = [...snapshot.messages];
      while (pending.length) {
        let progress = false;
        for (let index = pending.length - 1; index >= 0; index--) {
          const message = pending[index];
          if (store.getRecord("purged", message.id)) {
            pending.splice(index, 1);
            skipped++;
            progress = true;
            continue;
          }
          if (message.parentIds?.some((id) => !store.getMessage(id))) continue;
          const existing = store.getMessage(message.id, {
            includeDeleted: true,
          });
          if (!existing) {
            store.ingest(message);
            // Restore original versions after validated ingestion, preserving exact provenance.
            store.db
              .prepare("DELETE FROM message_versions WHERE message_id=?")
              .run(message.id);
            for (const version of snapshot.versions.filter(
              (item) => item.id === message.id,
            ))
              store.db
                .prepare(
                  "INSERT INTO message_versions(message_id,version,json) VALUES (?,?,?)",
                )
                .run(
                  version.id,
                  version.version,
                  JSON.stringify({ ...version, deletedAt: null }),
                );
            store.db
              .prepare("UPDATE messages SET json=? WHERE id=?")
              .run(JSON.stringify({ ...message, deletedAt: null }), message.id);
            restored++;
          } else if (existing.deletedAt) {
            store.restoreMessage(existing.id);
            restored++;
          }
          pending.splice(index, 1);
          progress = true;
        }
        if (!progress) {
          skipped += pending.length;
          break;
        }
      }
      snapshot.versionTimes.forEach((item) => {
        if (
          !store.getRecord("evidence-version-times", item.id) &&
          !store
            .listRecords<{ id: string }>("purged")
            .some((record) => item.id.startsWith(`${record.id}@`))
        )
          store.putRecord("evidence-version-times", item.id, item.value);
      });
      this.engine.rebuild();
      store.audit("backup_restored", { name, restored, skipped });
      return { name, restored, skipped, revision: this.engine.revision };
    });
  }
  private readBackup(path: string): Backup {
    if (lstatSync(path).isSymbolicLink())
      fail("Backup symbolic links are forbidden", 403);
    const contents = readFileSync(path, "utf8");
    const name = path
      .split(/[\\/]/)
      .at(-1)!
      .replace(/\.json$/, "");
    const registry = this.engine.store.getRecord<{ digest: string }>(
      "controlled-backups",
      name,
    );
    if (
      !registry ||
      registry.digest !== createHash("sha256").update(contents).digest("hex")
    )
      fail("Controlled backup integrity verification failed", 409);
    const snapshot = JSON.parse(contents) as Backup;
    if (
      snapshot.format !== "memory-test-backup/1" ||
      !Array.isArray(snapshot.messages) ||
      !Array.isArray(snapshot.versions) ||
      !Array.isArray(snapshot.versionTimes)
    )
      fail("Invalid controlled backup");
    for (const message of [...snapshot.messages, ...snapshot.versions])
      if (
        !message.isTest ||
        message.scope !== "test-private" ||
        !/^(mock|test):/.test(message.source)
      )
        fail("Backup contains non-test evidence", 403);
    return snapshot;
  }
  purge(id: string) {
    this.engine.invalidateEvidenceCache();
    const store = this.engine.store;
    if (
      !store.getMessage(id, { includeDeleted: true }) &&
      !store.getRecord("purged", id)
    )
      fail("Evidence not found", 404);
    const removed = new Set([id]);
    const all = store.listMessages({ includeDeleted: true });
    let changed = true;
    while (changed) {
      changed = false;
      all.forEach((message) => {
        if (
          !removed.has(message.id) &&
          message.parentIds?.some((parent) => removed.has(parent))
        ) {
          removed.add(message.id);
          changed = true;
        }
      });
    }
    // Rewrite backups first. A failed backup rewrite aborts the operation conservatively.
    const backups = readdirSync(this.backupDirectory).filter((name) =>
      /^[a-zA-Z0-9_-]+\.json$/.test(name),
    );
    const snapshots = backups.map((filename) => ({
      path: this.backupPath(filename.slice(0, -5)),
      snapshot: this.readBackup(this.backupPath(filename.slice(0, -5))),
    }));
    let expandedBackups = true;
    while (expandedBackups) {
      expandedBackups = false;
      snapshots.forEach(({ snapshot }) =>
        snapshot.messages.forEach((message) => {
          if (
            !removed.has(message.id) &&
            message.parentIds?.some((parent) => removed.has(parent))
          ) {
            removed.add(message.id);
            expandedBackups = true;
          }
        }),
      );
    }
    for (const { path, snapshot } of snapshots) {
      snapshot.messages = snapshot.messages.filter(
        (message) => !removed.has(message.id),
      );
      snapshot.versions = snapshot.versions.filter(
        (message) => !removed.has(message.id),
      );
      snapshot.versionTimes = snapshot.versionTimes.filter(
        (item) =>
          ![...removed].some((source) => item.id.startsWith(`${source}@`)),
      );
      const temporary = resolvePath(`${path}.rewrite`);
      writeFileSync(temporary, JSON.stringify(snapshot), {
        encoding: "utf8",
        flag: "w",
      });
      renameSync(temporary, path);
      const name = path
        .split(/[\\/]/)
        .at(-1)!
        .replace(/\.json$/, "");
      store.putRecord("controlled-backups", name, {
        name,
        digest: createHash("sha256")
          .update(JSON.stringify(snapshot))
          .digest("hex"),
        createdAt: snapshot.createdAt,
      });
    }
    store.db.exec("PRAGMA secure_delete=ON");
    store.transaction(() => {
      if (store.getMessage(id)) this.engine.remove(id);
      removed.forEach((source) => {
        store.db
          .prepare("DELETE FROM message_versions WHERE message_id=?")
          .run(source);
        store.db.prepare("DELETE FROM original_search WHERE id=?").run(source);
        store.db.prepare("DELETE FROM messages WHERE id=?").run(source);
        for (const namespace of ["visibility", "deletion-causes"])
          store.deleteRecord(namespace, source);
        store.putRecord("purged", source, {
          id: source,
          at: this.engine.clock(),
        });
      });
      const records = store.db
        .prepare("SELECT namespace,id,json FROM records")
        .all() as { namespace: string; id: string; json: string }[];
      for (const record of records) {
        if (record.namespace === "purged") continue;
        if (record.namespace.startsWith("context")) {
          if (record.namespace !== "context-sessions") {
            store.deleteRecord(record.namespace, record.id);
            continue;
          }
          const session = JSON.parse(record.json);
          if (Array.isArray(session.entries))
            session.entries = session.entries.filter(
              (entry: { id: string }) => !removed.has(entry.id),
            );
          if (Array.isArray(session.compressedIds))
            session.compressedIds = session.compressedIds.filter(
              (source: string) => !removed.has(source),
            );
          session.summarySources = [];
          if (session.responseSources)
            session.responseSources = Object.fromEntries(
              Object.entries(session.responseSources).filter(
                ([key, references]) =>
                  !removed.has(key) &&
                  Array.isArray(references) &&
                  !(references as { id: string }[]).some((reference) =>
                    removed.has(reference.id),
                  ),
              ),
            );
          for (const key of [
            "summary",
            "summaries",
            "context",
            "response",
            "recent",
          ])
            delete session[key];
          store.putRecord(record.namespace, record.id, session);
        } else if (
          ["positions", "recalls", "evidence-version-times"].includes(
            record.namespace,
          ) &&
          [...removed].some(
            (source) =>
              record.id === source ||
              record.id === `e:${source}` ||
              record.id.startsWith(`${source}@`),
          )
        )
          store.deleteRecord(record.namespace, record.id);
        else if (/vector|cache|embedding/i.test(record.namespace))
          store.deleteRecord(record.namespace, record.id);
      }
      const audits = store.audits();
      audits
        .filter((audit) =>
          [...removed].some((source) =>
            JSON.stringify(audit.data).includes(source),
          ),
        )
        .forEach((audit) =>
          store.db.prepare("DELETE FROM audits WHERE id=?").run(audit.id),
        );
      this.engine.rebuild();
      const graphIds = new Set(
        this.engine.graph().nodes.map((node) => node.id),
      );
      (
        store.db
          .prepare("SELECT id FROM records WHERE namespace='positions'")
          .all() as { id: string }[]
      )
        .filter((row) => !graphIds.has(row.id))
        .forEach((row) => store.deleteRecord("positions", row.id));
      store.audit("evidence_purged", {
        ids: [...removed],
        controlledBackups: backups.length,
      });
    });
    store.db.exec(
      "PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)",
    );
    return {
      id,
      purgedIds: [...removed],
      controlledBackups: backups.length,
      revision: this.engine.revision,
      assurance:
        "Controlled SQLite logical records, revisions, derived indexes, context references and registered backup files rewritten",
      limitations: [
        "OS or SSD remnants",
        "filesystem snapshots",
        "Git history and exported screenshots",
        "unregistered external copies",
      ],
    };
  }
}
