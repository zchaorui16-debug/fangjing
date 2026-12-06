import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve, sep } from "node:path";
import { MemoryEngine } from "./service.ts";
import { mockMessage } from "./fixtures.ts";
import { PrivacyController } from "./privacy.ts";
import { IncrementalSnapshot } from "./incremental-snapshot.ts";
test("incremental snapshots retain raw versions, ordering and frozen records", () => {
  const engine = new MemoryEngine(":memory:");
  try {
    const cache = new IncrementalSnapshot(engine.store.db);
    for (const id of ["z", "_a", "a", "😀"])
      engine.store.ingest(mockMessage(id, `记录${id}`));
    assert.deepEqual(cache.snapshot(), engine.store.listMessages());
    assert(Object.isFrozen(cache.snapshot()));
    assert(Object.isFrozen(cache.snapshot()[0]));
    const before = cache.snapshot();
    engine.store.revise("a", { content: "修订后的原文。" }, "模拟纠错");
    assert.equal(cache.snapshot().find((row) => row.id === "a")!.version, 2);
    assert.equal(before.find((row) => row.id === "a")!.version, 1);
    assert.equal(cache.diagnostics.rebuilds, 1);
  } finally {
    engine.close();
  }
});
test("policy changes, newly appended derivatives and physical deletion invalidate exclusion", () => {
  const engine = new MemoryEngine(":memory:");
  try {
    engine.ingest(mockMessage("parent", "原始独立证据。"));
    const cache = new IncrementalSnapshot(engine.store.db);
    const privacy = new PrivacyController(engine);
    cache.excluded("context");
    privacy.setVisibility("parent", "no-recall");
    engine.store.ingest(
      mockMessage("child", "派生总结。", {
        role: "summary",
        subjectId: "ai:echo",
        parentIds: ["parent"],
      }),
    );
    assert(cache.excluded("context").has("child"));
    const exposed = cache.excluded("context") as Set<string>;
    exposed.clear();
    assert(cache.excluded("context").has("parent"));
    privacy.setVisibility("parent", "normal");
    assert(!cache.excluded("context").has("child"));
    privacy.setVisibility("parent", "hidden");
    assert(cache.excluded("graph").has("parent"));
    assert(!cache.excluded("recall").has("parent"));
    engine.store.transaction(() => {
      engine.store.db
        .prepare("DELETE FROM message_versions WHERE message_id=?")
        .run("parent");
      engine.store.db.prepare("DELETE FROM messages WHERE id=?").run("parent");
    });
    assert(cache.excluded("context").has("child"));
  } finally {
    engine.close();
  }
});
test("transaction reads cannot poison cache across rollback and reused sequence numbers", () => {
  const engine = new MemoryEngine(":memory:");
  try {
    const cache = new IncrementalSnapshot(engine.store.db);
    assert.throws(
      () =>
        engine.store.transaction(() => {
          engine.store.ingest(mockMessage("rolled-back", "不应保存。"));
          assert(cache.snapshot().some((row) => row.id === "rolled-back"));
          assert.throws(() => cache.epochs(), /Uncommitted/);
          throw new Error("rollback");
        }),
      /rollback/,
    );
    engine.store.ingest(mockMessage("committed", "新提交。"));
    assert.deepEqual(
      cache.snapshot().map((row) => row.id),
      ["committed"],
    );
    assert(cache.diagnostics.transactionBypasses > 0);
    cache.invalidate();
    assert.equal(cache.snapshot().length, 1);
  } finally {
    engine.close();
  }
});
test("journal gaps and sequence rollback rebuild from current authoritative rows", () => {
  const engine = new MemoryEngine(":memory:");
  try {
    const cache = new IncrementalSnapshot(engine.store.db, 2);
    engine.store.ingest(mockMessage("a", "初稿。"));
    cache.snapshot();
    engine.store.revise("a", { content: "更新一。" }, "修改");
    engine.store.db.exec("DELETE FROM phase38_snapshot_changes");
    engine.store.ingest(mockMessage("b", "新条目。"));
    assert.deepEqual(cache.snapshot(), engine.store.listMessages());
    assert(cache.diagnostics.rebuilds >= 2);
    engine.store.db.exec("DELETE FROM phase38_snapshot_changes");
    cache.snapshot();
    assert(cache.diagnostics.rebuilds >= 3);
  } finally {
    engine.close();
  }
});
test("cross-connection SQL changes are visible without relying on engine revision", () => {
  const root = fileURLToPath(new URL("../dev-data/tests/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "snapshot-cross-"));
  const file = join(directory, "isolated.sqlite");
  const engine = new MemoryEngine(file);
  let other: DatabaseSync | undefined;
  try {
    engine.store.ingest(mockMessage("source", "初始原文。"));
    const cache = new IncrementalSnapshot(engine.store.db);
    cache.snapshot();
    other = new DatabaseSync(file);
    const changed = {
      ...engine.store.getMessage("source")!,
      content: "外部连接的受控SQL更正。",
      version: 2,
    };
    other
      .prepare("UPDATE messages SET json=? WHERE id=?")
      .run(JSON.stringify(changed), changed.id);
    assert.equal(cache.snapshot()[0].version, 2);
    other
      .prepare(
        "INSERT INTO records(namespace,id,json) VALUES('visibility',?,?)",
      )
      .run(changed.id, JSON.stringify({ id: changed.id, mode: "no-recall" }));
    assert(cache.excluded("context").has(changed.id));
  } finally {
    other?.close();
    engine.close();
    assert(resolve(directory).startsWith(resolve(root) + sep));
    rmSync(directory, { recursive: true, force: true });
  }
});
