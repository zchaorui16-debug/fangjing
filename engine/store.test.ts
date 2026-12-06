import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { mkdirSync, rmSync, symlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EvidenceStore, resolvePath } from "./store.ts";
import type { EvidenceInput } from "./types.ts";

const sample: EvidenceInput = {
  id: "test-message",
  sessionId: "test-session",
  sender: "模拟用户",
  subjectId: "test-user",
  role: "user",
  content: "【测试】我喜欢清晨散步。",
  eventAt: "2025-02-01",
  recordedAt: "2025-02-03",
  source: "test:store-suite",
  scope: "test-private",
  isTest: true,
};

test("idempotency preserves raw message and requires explicit correction", () => {
  const store = new EvidenceStore(":memory:");
  try {
    assert.equal(store.ingest(sample).duplicate, false);
    assert.equal(store.ingest({ ...sample }).duplicate, true);
    assert.equal(store.listMessages().length, 1);
    assert.throws(() => store.ingest({ ...sample, content: "不同正文" }), {
      status: 409,
    });
    assert.equal(store.getMessage(sample.id)?.content, sample.content);
    const changed = store.revise(
      sample.id,
      { content: "【测试】更正为晚上散步。" },
      "模拟用户纠错",
    );
    assert.equal(changed.version, 2);
    assert.deepEqual(
      store.versions(sample.id).map((message) => message.content),
      [sample.content, changed.content],
    );
    assert.equal(
      store.revise(sample.id, { content: changed.content }, "重复纠错").version,
      2,
    );
    assert.throws(() =>
      store.revise(sample.id, { source: "test:other" }, "不可变来源"),
    );
    assert.throws(() =>
      store.revise(sample.id, { subjectId: "new-subject" }, ""),
    );
    assert.equal(
      store.revise(sample.id, { subjectId: "correct-subject" }, "修正所属主体")
        .subjectId,
      "correct-subject",
    );
  } finally {
    store.close();
  }
});

test("only valid, explicitly isolated test messages are accepted", () => {
  const store = new EvidenceStore(":memory:");
  try {
    for (const patch of [
      { isTest: false },
      { scope: "production" },
      { source: "real:chat" },
      { content: " " },
      { role: "system" },
      { eventAt: "2025-02-30" },
      { recordedAt: "2025-01-01" },
      { eventAt: "2025-02-01T11:22:33+08:00" },
    ])
      assert.throws(() =>
        store.ingest({ ...sample, ...patch } as EvidenceInput),
      );
    for (const role of [
      "user",
      "ai",
      "participant",
      "quote",
      "summary",
    ] as const) {
      const input = { ...sample, id: `role-${role}`, role };
      assert.equal(store.ingest(input).message.role, role);
    }
  } finally {
    store.close();
  }
});

test("nested transactions roll back partial evidence, derived records and metadata", () => {
  const store = new EvidenceStore(":memory:");
  try {
    assert.throws(() =>
      store.transaction(() => {
        store.ingest(sample);
        store.putRecord("memories", "derived", { text: "partial state" });
        store.setMeta("revision", "1");
        throw new Error("simulated extraction failure");
      }),
    );
    assert.equal(store.getMessage(sample.id), undefined);
    assert.deepEqual(store.listRecords("memories"), []);
    assert.equal(store.getMeta("revision"), undefined);
    assert.deepEqual(store.audits(), []);
    store.transaction(() => {
      store.ingest(sample);
      assert.throws(() =>
        store.transaction(() => {
          store.putRecord("memories", "bad", {});
          throw new Error("nested failure");
        }),
      );
      store.putRecord("memories", "good", { active: true });
    });
    assert.equal(store.listMessages().length, 1);
    assert.equal(store.getRecord("memories", "bad"), undefined);
    assert.deepEqual(store.getRecord("memories", "good"), { active: true });
  } finally {
    store.close();
  }
});

test("delete hides ordinary access and versions, clears matching raw FTS and supports explicit restore", () => {
  const store = new EvidenceStore(":memory:");
  try {
    store.ingest(sample);
    store.revise(sample.id, { content: "【测试】晚间散步" }, "纠错");
    store.db
      .prepare("INSERT INTO search(id,text) VALUES (?,?)")
      .run(sample.id, "晚间 散步");
    store.deleteMessage(sample.id, "2025-03-01T00:00:00Z");
    assert.equal(store.getMessage(sample.id), undefined);
    assert.deepEqual(store.listMessages(), []);
    assert.deepEqual(store.versions(sample.id), []);
    assert.equal(
      store.getMessage(sample.id, { includeDeleted: true })?.deletedAt,
      "2025-03-01T00:00:00Z",
    );
    assert.equal(
      store.db.prepare("SELECT count(*) AS count FROM search").get()?.count,
      0,
    );
    assert.throws(
      () => store.ingest({ ...sample, content: "【测试】晚间散步" }),
      { status: 409 },
    );
    assert.throws(
      () => store.revise(sample.id, { content: "已删除数据" }, "不能普通更改"),
      { status: 404 },
    );
    assert.equal(store.restoreMessage(sample.id).deletedAt, null);
    assert.equal(store.versions(sample.id).length, 2);
    const deletedAudit = store
      .audits()
      .find((entry) => entry.action === "message_deleted");
    assert.deepEqual(deletedAudit?.data, {
      id: sample.id,
      at: "2025-03-01T00:00:00Z",
    });
  } finally {
    store.close();
  }
});

test("evidence survives database closure and reopening in the isolated development tree", () => {
  const directory = fileURLToPath(
    new URL(`../dev-data/store-tests-${randomUUID()}/`, import.meta.url),
  );
  const path = join(directory, "test.sqlite");
  let store: EvidenceStore | undefined;
  try {
    store = new EvidenceStore(path);
    store.ingest(sample);
    store.putRecord("growth", "g1", { version: 1 });
    store.setMeta("generation", "1");
    store.close();
    store = new EvidenceStore(path);
    assert.equal(store.getMessage(sample.id)?.content, sample.content);
    assert.equal(store.versions(sample.id).length, 1);
    assert.deepEqual(store.getRecord("growth", "g1"), { version: 1 });
    assert.equal(store.getMeta("generation"), "1");
    assert.equal(
      readFileSync(path).subarray(0, 15).toString(),
      "SQLite format 3",
    );
    store.deleteRecord("growth", "g1");
    store.putRecord("growth", "g2", {});
    store.clearRecords("growth");
    assert.deepEqual(store.listRecords("growth"), []);
  } finally {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("database paths reject external locations and symbolic link escapes", (context) => {
  assert.throws(() => resolvePath("../outside.sqlite"), { status: 403 });
  assert.throws(
    () =>
      resolvePath(
        fileURLToPath(new URL("../src/fake.sqlite", import.meta.url)),
      ),
    { status: 403 },
  );
  assert.throws(
    () =>
      resolvePath(
        fileURLToPath(new URL("../dev-data/../fake.sqlite", import.meta.url)),
      ),
    { status: 403 },
  );
  const directory = fileURLToPath(
    new URL(`../dev-data/store-path-tests-${randomUUID()}/`, import.meta.url),
  );
  mkdirSync(directory, { recursive: true });
  const link = join(directory, "escape");
  const target = fileURLToPath(new URL("../src/", import.meta.url));
  try {
    try {
      symlinkSync(target, link, "junction");
    } catch (error) {
      if (
        ["EPERM", "EACCES"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      ) {
        context.skip("Host lacks junction creation privileges");
        return;
      }
      throw error;
    }
    assert.throws(() => resolvePath(join(link, "do-not-create.sqlite")), {
      status: 403,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
