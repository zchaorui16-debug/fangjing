import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MemoryEngine } from "../engine/service.ts";
import { createApi } from "../engine/http.ts";
import { buildGateway } from "./mobile/gateway/server.mjs";
import { MobileMemoryAdapter } from "./mobile-memory.mjs";
export async function openMobileFusion({
  directory = resolve("dev-data/mobile-integration/runtime"),
  port = 6280,
  memoryPort = 6281,
  transport,
  listen = true,
  enabled = true,
  publicOrigin,
  dailyPrivate = false,
  adapterFactory,
  memoryOrigins = ["http://127.0.0.1:6181"],
} = {}) {
  mkdirSync(directory, { recursive: true });
  const secretFile = directory + "/pairing-token";
  if (!existsSync(secretFile))
    writeFileSync(secretFile, randomBytes(32).toString("hex"), { mode: 0o600 });
  const token = readFileSync(secretFile, "utf8").trim();
  const memoryToken = randomBytes(32).toString("hex");
  const engine = new MemoryEngine(directory + "/memory.sqlite");
  if (engine.store.getMeta("initialized") !== "true") engine.initialize([]);
  if (dailyPrivate) {
    engine.store.setMeta(
      "archive-classification",
      "personal-daily-private; legacy test-private envelope is technical isolation, not synthetic content",
    );
    engine.store.setMeta("character-display-name", "角色");
    if (!engine.store.getMeta("archive-created-at"))
      engine.store.setMeta("archive-created-at", new Date().toISOString());
  }
  const adapter = adapterFactory ? await adapterFactory(engine) : new MobileMemoryAdapter(engine, {
    transport,
    enabled,
    dailyPrivate,
    ...(transport?.id?.startsWith("deepseek:") ? { capacity: 32768 } : {}),
  });
  const { app } = await buildGateway({
    token,
    port,
    publicOrigin,
    storagePath: directory + "/mobile.sqlite",
    adapter,
    generationTimeoutMs: transport?.id?.startsWith("deepseek:") ? 90000 : 30000,
    publicRoot: resolve("clients/web/dist"),
    memory: {
      recall: async (query) => {
        const found = await engine.retrieveEvidence({
          query,
          allowedSubjects: ["user:linyu", "ai:echo"],
          limit: 5,
        });
        return {
          results: found.results.map((hit) => ({
            kind: "evidence",
            text: hit.message.content,
            primaryEvidence: { text: hit.message.content },
            source: { id: hit.message.id },
          })),
        };
      },
    },
    memoryToModel: enabled,
    mediaOptions: { filesRoot: directory + "/attachments" },
  });
  const memoryServer = createApi(engine, {
    requireIdentity: true,
    origins: memoryOrigins,
    identity: {
      verify(value) {
        return value === memoryToken
          ? {
              ownerId: "mobile-integration",
              subjects: ["user:linyu", "ai:echo"],
              admin: true,
            }
          : undefined;
      },
    },
  });
  try {
    await app.ready();
    if (listen) {
      await app.listen({ host: "127.0.0.1", port });
      await new Promise((resolve, reject) => {
        memoryServer.once("error", reject);
        memoryServer.listen(memoryPort, "127.0.0.1", resolve);
      });
    }
  } catch (error) {
    try {
      await app.close();
    } catch {}
    if (memoryServer.listening) {
      memoryServer.closeAllConnections();
      await new Promise((resolve) => memoryServer.close(resolve));
    }
    engine.close();
    transport?.close?.();
    throw error;
  }
  return {
    app,
    engine,
    adapter,
    token,
    memoryToken,
    memoryServer,
    async close() {
      await app.close();
      if (memoryServer.listening) {
        memoryServer.closeAllConnections();
        await new Promise((resolve) => memoryServer.close(resolve));
      }
      engine.close();
      transport?.close?.();
    },
  };
}
