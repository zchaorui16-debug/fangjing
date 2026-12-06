import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryEngine } from "./service.ts";
import { PrivacyController } from "./privacy.ts";
import { mockMessage } from "./fixtures.ts";

function fixture() {
  const engine = new MemoryEngine(":memory:", () => "2025-12-31T10:00:00Z");
  const privacy = new PrivacyController(engine);
  const cleanup = () => {
    engine.close();
    const root = resolve(
      fileURLToPath(new URL("../dev-data/backups/", import.meta.url)),
    );
    assert(resolve(privacy.backupDirectory).startsWith(root + sep));
    rmSync(privacy.backupDirectory, { recursive: true, force: true });
  };
  return { engine, privacy, cleanup };
}

test("hidden and no-recall are distinct reversible policies", () => {
  const { engine, privacy, cleanup } = fixture();
  try {
    engine.ingest(mockMessage("policy", "我是一名设计师。"));
    privacy.setVisibility("policy", "hidden");
    assert(privacy.excludedIds("graph").has("policy"));
    assert(!privacy.excludedIds("recall").has("policy"));
    privacy.setVisibility("policy", "no-recall");
    engine.ingest(
      mockMessage("policy-copy", "引用", {
        role: "quote",
        parentIds: ["policy"],
      }),
    );
    assert(!privacy.excludedIds("graph").has("policy"));
    assert(privacy.excludedIds("context").has("policy"));
    assert(privacy.excludedIds("context").has("policy-copy"));
    privacy.setVisibility("policy", "normal");
    assert.equal(privacy.excludedIds("recall").size, 0);
    assert.throws(() => privacy.createBackup("../../escape"), /identifier/);
  } finally {
    cleanup();
  }
});

test("controlled backup tampering is rejected before restoration", () => {
  const { engine, privacy, cleanup } = fixture();
  try {
    engine.ingest(mockMessage("backup-integrity", "我是一名设计师。"));
    privacy.createBackup("integrity");
    const path = join(privacy.backupDirectory, "integrity.json");
    const contents = readFileSync(path, "utf8");
    writeFileSync(path, contents.replace("设计师", "作家"), "utf8");
    assert.throws(() => privacy.restoreBackup("integrity"), /integrity/);
    assert.equal(
      engine.store.getMessage("backup-integrity")!.content,
      "我是一名设计师。",
    );
  } finally {
    cleanup();
  }
});

test("purge removes revisions, derived copies and controlled backups while preserving independent support", () => {
  const { engine, privacy, cleanup } = fixture();
  try {
    engine.ingest(mockMessage("secret-a", "我长期喜欢花茶。"));
    engine.ingest(
      mockMessage("secret-b", "我长期喜欢花茶。", { sessionId: "independent" }),
    );
    engine.ingest(
      mockMessage("copy", "我长期喜欢花茶。", {
        role: "summary",
        parentIds: ["secret-a"],
      }),
    );
    engine.store.putRecord("context-sessions", "session", {
      id: "session",
      ownerId: "test",
      entries: [
        { id: "secret-a", role: "user" },
        { id: "secret-b", role: "user" },
      ],
      summarySources: [{ id: "secret-a", version: 1 }],
      compressedIds: ["secret-a"],
    });
    engine.store.putRecord("evidence-version-times", "secret-a@1", {
      effectiveAt: "2025-01-01",
    });
    privacy.createBackup("before");
    const result = privacy.purge("secret-a");
    assert.deepEqual(new Set(result.purgedIds), new Set(["secret-a", "copy"]));
    assert.equal(
      engine.store.getMessage("secret-a", { includeDeleted: true }),
      undefined,
    );
    assert.equal(
      engine.store.db
        .prepare(
          "SELECT count(*) AS n FROM message_versions WHERE message_id=?",
        )
        .get("secret-a")!.n,
      0,
    );
    assert.equal(engine.memories().length, 1);
    assert.deepEqual(engine.memories()[0].evidenceIds, ["secret-b"]);
    assert(
      !readFileSync(
        join(privacy.backupDirectory, "before.json"),
        "utf8",
      ).includes('"secret-a"'),
    );
    assert.equal(
      engine.store.getRecord("evidence-version-times", "secret-a@1"),
      undefined,
    );
    const session = engine.store.getRecord<{
      entries: { id: string }[];
      summarySources: unknown[];
    }>("context-sessions", "session")!;
    assert.deepEqual(
      session.entries.map((entry) => entry.id),
      ["secret-b"],
    );
    assert.equal(session.summarySources.length, 0);
    privacy.restoreBackup("before");
    assert.equal(engine.store.getMessage("secret-a"), undefined);
    assert(engine.store.getRecord("purged", "secret-a"));
  } finally {
    cleanup();
  }
});

test("purge works without backups and restoration keeps original revision history", () => {
  const { engine, privacy, cleanup } = fixture();
  try {
    engine.ingest(mockMessage("restore", "我是一名设计师。"));
    engine.revise("restore", { content: "我是一名作家。" }, "correction");
    privacy.createBackup("revisions");
    engine.remove("restore");
    privacy.restoreBackup("revisions");
    assert.equal(engine.store.versions("restore").length, 2);
    privacy.purge("restore");
    assert.equal(engine.store.versions("restore").length, 0);
    assert.equal(
      engine.retrieve({ query: "作家" }).status,
      "insufficient_evidence",
    );
  } finally {
    cleanup();
  }
});

test("controlled SQLite file rewrite removes a unique plaintext marker from database bytes", () => {
  const root = fileURLToPath(new URL("../dev-data/tests/", import.meta.url));
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "privacy-file-"));
  const path = join(directory, "memory.sqlite");
  const engine = new MemoryEngine(path);
  const privacy = new PrivacyController(engine);
  const marker = "FORENSIC_TEST_MARKER_7cf94a8";
  try {
    engine.ingest(mockMessage("forensic-test", `我完成了${marker}。`));
    privacy.createBackup("before");
    privacy.purge("forensic-test");
    assert(!readFileSync(path).includes(Buffer.from(marker)));
    assert(
      !readFileSync(join(privacy.backupDirectory, "before.json")).includes(
        Buffer.from(marker),
      ),
    );
    assert.equal(
      engine.store.db.prepare("PRAGMA integrity_check").get()!.integrity_check,
      "ok",
    );
  } finally {
    engine.close();
    assert(resolve(directory).startsWith(resolve(root) + sep));
    rmSync(directory, { recursive: true, force: true });
    const backupsRoot = resolve(
      fileURLToPath(new URL("../dev-data/backups/", import.meta.url)),
    );
    assert(resolve(privacy.backupDirectory).startsWith(backupsRoot + sep));
    rmSync(privacy.backupDirectory, { recursive: true, force: true });
  }
});
