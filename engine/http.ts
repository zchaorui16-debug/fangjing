import {
  createServer,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { MemoryEngine, type RetrieveOptions } from "./service.ts";
import { fixtureMessages } from "./fixtures.ts";
import type { EvidenceInput, MemoryKind } from "./types.ts";
import { authenticate, requireAdmin, type IdentityAdapter } from "./auth.ts";
import { createV1Router } from "./v1-api.ts";
import { UNDERSTANDING_VERSION } from "./understanding.ts";
import type { EvidenceUnderstanding } from "./evidence-verifier.ts";
import type { ContextManager } from "./context.ts";

const permittedOrigins = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4177",
  "http://127.0.0.1:4177",
]);
const kinds = new Set([
  "fact",
  "relationship",
  "experience",
  "event",
  "plan",
  "view",
  "emotion",
  "growth",
]);
const maxBodyBytes = 64 * 1024;
const defaultDatabasePath = fileURLToPath(
  new URL("../dev-data/memory-test.sqlite", import.meta.url),
);

function failure(message: string, status = 400): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw failure("Request body must be a JSON object");
  return value as Record<string, unknown>;
}

function validDate(value: string): boolean {
  const date = new Date(value);
  return (
    /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value.slice(0, 10)
  );
}

function retrievalOptions(input: Record<string, unknown>): RetrieveOptions {
  const result: RetrieveOptions = {};
  const allowed = new Set([
    "query",
    "subjectId",
    "kind",
    "from",
    "to",
    "knownBefore",
    "limit",
    "tokenBudget",
    "includeCandidates",
    "includeInvalid",
    "relatedTo",
    "semantic",
  ]);
  for (const key of Object.keys(input))
    if (!allowed.has(key)) throw failure(`Unknown retrieval field ${key}`);
  for (const key of [
    "query",
    "subjectId",
    "relatedTo",
    "from",
    "to",
    "knownBefore",
  ] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "string")
      throw failure(`${key} must be a string`);
    if (
      ["from", "to", "knownBefore"].includes(key) &&
      !validDate(input[key] as string)
    )
      throw failure(`Invalid query date ${key}`);
    result[key] = input[key] as string;
  }
  if (input.kind !== undefined) {
    if (typeof input.kind !== "string" || !kinds.has(input.kind))
      throw failure("Unsupported memory kind");
    result.kind = input.kind as MemoryKind;
  }
  for (const key of ["limit", "tokenBudget"] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "number" || !Number.isInteger(input[key]))
      throw failure(`${key} must be an integer`);
    result[key] = input[key] as number;
  }
  for (const key of [
    "includeCandidates",
    "includeInvalid",
    "semantic",
  ] as const) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== "boolean")
      throw failure(`${key} must be boolean`);
    result[key] = input[key] as boolean;
  }
  return result;
}

function queryOptions(params: URLSearchParams): RetrieveOptions {
  const values: Record<string, unknown> = {};
  for (const [name, value] of params) {
    const key = name === "q" ? "query" : name;
    if (Object.hasOwn(values, key))
      throw failure(`Duplicate query parameter ${key}`);
    if (["limit", "tokenBudget"].includes(key)) {
      if (!/^\d+$/.test(value)) throw failure(`${key} must be an integer`);
      values[key] = Number(value);
    } else if (
      ["includeCandidates", "includeInvalid", "semantic"].includes(key)
    ) {
      if (!["true", "false"].includes(value))
        throw failure(`${key} must be true or false`);
      values[key] = value === "true";
    } else values[key] = value;
  }
  return retrievalOptions(values);
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (Number(request.headers["content-length"] || 0) > maxBodyBytes) {
    request.resume();
    return Promise.reject(failure("Request exceeds 64 KiB", 413));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let oversized = false;
    request.on("data", (chunk) => {
      if (oversized) return;
      size += chunk.length;
      if (size > maxBodyBytes) {
        oversized = true;
        chunks.length = 0;
        reject(failure("Request exceeds 64 KiB", 413));
      } else chunks.push(Buffer.from(chunk));
    });
    request.on("end", () => {
      if (oversized) return;
      try {
        resolve(object(JSON.parse(Buffer.concat(chunks).toString("utf8"))));
      } catch (error) {
        reject(
          error instanceof SyntaxError ? failure("Malformed JSON body") : error,
        );
      }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(failure("Request was interrupted")));
  });
}

function send(
  response: ServerResponse,
  status: number,
  payload: unknown,
): void {
  if (response.writableEnded) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload));
}

/** No listener is opened by importing this module. */
export function createApi(
  engine: MemoryEngine,
  security: {
    requireIdentity?: boolean;
    identity?: IdentityAdapter;
    understanding?: EvidenceUnderstanding;
    contextManager?: ContextManager;
    origins?: string[];
  } = {},
): Server {
  const v1 = createV1Router(engine, security.identity, security.understanding, security.contextManager);
  const allowedOrigins=new Set([...permittedOrigins,...(security.origins||[])]);
  const server = createServer(async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const origin = request.headers.origin;
      if (origin && !allowedOrigins.has(origin))
        throw failure(
          "Origin is outside the local development application",
          403,
        );
      if (origin) {
        response.setHeader("Access-Control-Allow-Origin", origin);
        response.setHeader("Vary", "Origin");
      }
      if (request.method === "OPTIONS") {
        response.setHeader(
          "Access-Control-Allow-Methods",
          "GET, POST, PATCH, DELETE, OPTIONS",
        );
        response.setHeader(
          "Access-Control-Allow-Headers",
          "Content-Type, Authorization",
        );
        response.writeHead(204);
        response.end();
        return;
      }
      const url = new URL(request.url || "/", "http://127.0.0.1");
      const path = url.pathname;
      const method = request.method || "GET";
      if (path.startsWith("/api/v1/")) {
        send(response, 200, await v1(request, url, () => readBody(request)));
        return;
      }
      if (security.requireIdentity !== false && path !== "/api/health")
        requireAdmin(
          authenticate(request.headers.authorization, security.identity),
        );
      if (path === "/api/personality/core") {
        if (method !== "GET") throw failure("Core personality is locked", 403);
        send(response, 200, engine.core());
        return;
      }
      if (path === "/api/health" && method === "GET") {
        send(response, 200, {
          status: "ok",
          isTest: true,
          revision: engine.revision,
          database: "isolated-development",
          extraction: "deterministic-rules",
        });
        return;
      }
      if (path === "/api/graph" && method === "GET") {
        const at = url.searchParams.get("at") ?? undefined;
        const basis = url.searchParams.get("basis") ?? "date";
        if (at && !validDate(at)) throw failure("Invalid graph date");
        if (!["date", "knownDate"].includes(basis))
          throw failure("Unsupported time basis");
        const graph = engine.graph.bind(engine) as (options: {
          at?: string;
          basis: "date" | "knownDate";
        }) => unknown;
        send(
          response,
          200,
          graph({ at, basis: basis as "date" | "knownDate" }),
        );
        return;
      }
      if (path === "/api/messages" && method === "GET") {
        const deleted = url.searchParams.get("deleted");
        if (deleted && deleted !== "1")
          throw failure("deleted must be 1 when supplied");
        const filters: Record<string, unknown> = {};
        for (const key of [
          "sessionId",
          "subjectId",
          "from",
          "to",
          "knownBefore",
        ]) {
          const value = url.searchParams.get(key);
          if (value === null) continue;
          if (["from", "to", "knownBefore"].includes(key) && !validDate(value))
            throw failure(`Invalid query date ${key}`);
          filters[key] = value;
        }
        const limit = url.searchParams.get("limit");
        if (limit !== null) {
          if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 200)
            throw failure("Evidence limit must be 1..200");
          filters.limit = Number(limit);
        }
        const searchEvidence = (
          engine as unknown as {
            evidenceSearch(
              query: string,
              filters: Record<string, unknown>,
            ): unknown;
          }
        ).evidenceSearch.bind(engine);
        const messages =
          deleted === "1"
            ? engine.store
                .listMessages({ includeDeleted: true })
                .filter((message) => !!message.deletedAt)
                .map((message) => ({
                  id: message.id,
                  sender: message.sender,
                  eventAt: message.eventAt,
                  deletedAt: message.deletedAt,
                  version: message.version,
                }))
            : searchEvidence(url.searchParams.get("q") || "", filters);
        send(response, 200, { messages, revision: engine.revision });
        return;
      }
      if (path === "/api/messages" && method === "POST") {
        const result = engine.ingest(
          (await readBody(request)) as unknown as EvidenceInput,
        );
        send(response, result.duplicate ? 200 : 201, result);
        return;
      }
      const messageMatch = path.match(
        /^\/api\/messages\/([^/]+)(?:\/(restore|versions))?$/,
      );
      if (messageMatch) {
        let id: string;
        try {
          id = decodeURIComponent(messageMatch[1]);
        } catch {
          throw failure("Malformed message ID");
        }
        const operation = messageMatch[2];
        if (operation === "restore" && method === "POST") {
          send(response, 200, engine.restore(id));
          return;
        }
        if (operation === "versions" && method === "GET") {
          if (!engine.store.getMessage(id))
            throw failure("Active evidence not found", 404);
          send(response, 200, { versions: engine.store.versions(id) });
          return;
        }
        if (!operation && method === "GET") {
          const message = engine.store.getMessage(id);
          if (!message) throw failure("Active evidence not found", 404);
          send(response, 200, message);
          return;
        }
        if (!operation && method === "PATCH") {
          const body = await readBody(request);
          if (typeof body.reason !== "string")
            throw failure("A revision reason is required");
          send(
            response,
            200,
            engine.revise(
              id,
              object(body.patch) as Partial<EvidenceInput>,
              body.reason,
            ),
          );
          return;
        }
        if (!operation && method === "DELETE") {
          send(response, 200, engine.remove(id));
          return;
        }
      }
      if (path === "/api/search" && method === "GET") {
        send(response, 200, engine.retrieve(queryOptions(url.searchParams)));
        return;
      }
      if (path === "/api/retrieve" && method === "POST") {
        send(
          response,
          200,
          engine.retrieve(retrievalOptions(await readBody(request))),
        );
        return;
      }
      if (path === "/api/growth" && method === "GET") {
        send(response, 200, { versions: engine.growth(), core: engine.core() });
        return;
      }
      const growthMatch = path.match(/^\/api\/growth\/([^/]+)\/rollback$/);
      if (growthMatch && method === "POST") {
        let id: string;
        try {
          id = decodeURIComponent(growthMatch[1]);
        } catch {
          throw failure("Malformed growth ID");
        }
        send(response, 200, engine.rollback(id));
        return;
      }
      if (path === "/api/reindex" && method === "POST") {
        send(response, 200, engine.rebuild());
        return;
      }
      if (path === "/api/status" && method === "GET") {
        send(response, 200, {
          isTest: true,
          revision: engine.revision,
          counts: {
            messages: engine.store.listMessages().length,
            memories: engine.memories().length,
            relations: engine.relations().length,
            growth: engine.growth().length,
          },
          extractor: engine.store.getMeta("extractor"),
          rejected: JSON.parse(engine.store.getMeta("rejected") || "[]"),
          boundaries: {
            source: "explicit-test-evidence-only",
            semanticVectors: false,
            extraction: "versioned-deterministic-rules",
            productionConnection: false,
            deletion: "soft-delete-with-recoverable-copies",
          },
        });
        return;
      }
      throw failure("API route not found", 404);
    } catch (error) {
      const status =
        typeof (error as { status?: unknown })?.status === "number"
          ? (error as { status: number }).status
          : 500;
      send(response, status >= 400 && status <= 599 ? status : 500, {
        error:
          status < 500
            ? (error as Error).message
            : "Independent memory service failed",
        status: status >= 400 && status <= 599 ? status : 500,
      });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return server;
}

export async function startServer(
  databasePath = defaultDatabasePath,
  port = 4177,
  options: { understanding?: EvidenceUnderstanding } = {},
) {
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw failure("Invalid development port");
  const engine = new MemoryEngine(databasePath);
  let server: Server | undefined;
  try {
    engine.initialize(fixtureMessages);
    if (!engine.store.getMeta("extractor")?.includes(UNDERSTANDING_VERSION))
      engine.rebuild();
    server = createApi(engine, {
      requireIdentity: true,
      understanding: options.understanding,
    });
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject);
      server!.listen(port, "127.0.0.1", () => {
        server!.off("error", reject);
        resolve();
      });
    });
    return {
      engine,
      server,
      close: () =>
        new Promise<void>((resolve, reject) =>
          server!.close((error) => {
            engine.close();
            error ? reject(error) : resolve();
          }),
        ),
    };
  } catch (error) {
    server?.close();
    engine.close();
    throw error;
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  startServer()
    .then((service) => {
      console.log(
        "Independent test memory API running at http://127.0.0.1:4177",
      );
      const shutdown = () => {
        service.close().catch((error) => {
          console.error(error.message);
          process.exitCode = 1;
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
