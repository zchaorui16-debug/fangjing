import test from "node:test";
import assert from "node:assert/strict";
import { EvidenceStore } from "./store.ts";
import { mockMessage } from "./fixtures.ts";
import { historicalMessages } from "./history.ts";

test("historical revisions use knowledge effective time while event and record axes remain distinct", () => {
  const store = new EvidenceStore(":memory:");
  try {
    store.ingest(
      mockMessage("history", "我长期喜欢茶。", {
        eventAt: "2025-01-01T10:00:00Z",
        recordedAt: "2025-02-01T10:00:00Z",
      }),
    );
    store.revise("history", { content: "我长期喜欢咖啡。" }, "corrected");
    store.putRecord("evidence-version-times", "history@2", {
      effectiveAt: "2025-03-01T10:00:00Z",
    });
    assert.equal(
      historicalMessages(store, "2025-01-15", "date")[0].content,
      "我长期喜欢茶。",
    );
    assert.equal(
      historicalMessages(store, "2025-01-15", "knownDate").length,
      0,
    );
    assert.equal(
      historicalMessages(store, "2025-02-15", "knownDate")[0].version,
      1,
    );
    assert.equal(
      historicalMessages(store, "2025-03-02", "knownDate")[0].version,
      2,
    );
    store.deleteMessage("history");
    assert.equal(historicalMessages(store, "2025-02-15", "date").length, 0);
  } finally {
    store.close();
  }
});

test("legacy revision audit timestamps prevent backdating a corrected version", () => {
  const store = new EvidenceStore(":memory:");
  try {
    store.ingest(mockMessage("legacy", "我是一名设计师。"));
    store.revise("legacy", { content: "我是一名作家。" }, "correction");
    assert.equal(
      historicalMessages(store, "2025-01-02", "knownDate")[0].version,
      1,
    );
  } finally {
    store.close();
  }
});
