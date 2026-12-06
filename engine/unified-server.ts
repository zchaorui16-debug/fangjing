import { createServer, type IncomingMessage } from "node:http";
import { createApi } from "./http.ts";
import { authenticate, requireAdmin } from "./auth.ts";
import { PrivacyController } from "./privacy.ts";
import { UnifiedRuntime } from "./unified-runtime.ts";
export function unifiedServer(runtime: UnifiedRuntime) {
  const memoryApi = createApi(runtime.engine, {
    requireIdentity: true,
    origins: ["http://127.0.0.1:6181", "http://localhost:6181"],
  });
  return createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (!url.pathname.startsWith("/api/chat/v1/")) {
      try {
        requireAdmin(authenticate(req.headers.authorization));
        if (url.pathname.startsWith("/api/v1/context/")) {
          res.writeHead(404);
          res.end();
          return;
        }
        memoryApi.emit("request", req, res);
      } catch {
        res.writeHead(401);
        res.end();
      }
      return;
    }
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(body));
    };
    try {
      if (
        req.headers.origin &&
        !["http://127.0.0.1:6181", "http://localhost:6181"].includes(
          req.headers.origin,
        )
      )
        return send(403, { error: "ORIGIN_DENIED" });
      if (url.pathname === "/api/chat/v1/health")
        return send(200, {
          status: "ok",
          mode: "isolated",
          paidEnabled: false,
        });
      const principal = authenticate(req.headers.authorization);
      requireAdmin(principal);
      const owner = principal.ownerId;
      const body = async () => {
        let text = "";
        for await (const chunk of req) {
          text += chunk.toString();
          if (Buffer.byteLength(text) > 16384)
            throw new Error("BODY_TOO_LARGE");
        }
        return text ? JSON.parse(text) : {};
      };
      if (url.pathname === "/api/chat/v1/models")
        return send(200, {
          model: runtime.transport.id,
          paidEnabled: false,
          persona: runtime.persona.kind,
        });
      if (url.pathname === "/api/chat/v1/sessions" && req.method === "POST") {
        const b = await body();
        if (typeof b.id !== "string" || !/^[-a-zA-Z0-9_]{1,80}$/.test(b.id))
          return send(400, { error: "INVALID_SESSION" });
        return send(200, runtime.createSession(b.id, owner));
      }
      const session = url.pathname.match(
        /^\/api\/chat\/v1\/sessions\/([-a-zA-Z0-9_]+)\/(messages|history)$/,
      );
      if (session) {
        const current = runtime.manager.getSession(session[1], owner);
        if (req.method === "GET") {
          const excluded = new PrivacyController(runtime.engine).excludedIds(
            "context",
          );
          return send(200, {
            messages: current.entries
              .map((entry) => runtime.engine.store.getMessage(entry.id))
              .filter((message) => message && !excluded.has(message.id)),
          });
        }
        if (req.method === "POST" && session[2] === "messages") {
          const b = await body();
          if (
            typeof b.id !== "string" ||
            !/^[-a-zA-Z0-9_]{1,100}$/.test(b.id) ||
            typeof b.content !== "string" ||
            !b.content.trim() ||
            b.content.length > 5000
          )
            return send(400, { error: "INVALID_MESSAGE" });
          const accepted=runtime.submit(b.id, session[1], owner, b.content);
          return send(202,{id:accepted.id,state:accepted.state});
        }
      }
      const job = url.pathname.match(
        /^\/api\/chat\/v1\/messages\/([-a-zA-Z0-9_]+)(?:\/(events|cancel))?$/,
      );
      if (job) {
        if (job[2] === "cancel" && req.method === "POST")
          return send(200, runtime.cancel(job[1], owner));
        const state = runtime.read(job[1], owner);
        if (job[2] === "events") {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
          });
          // Buffered delivery after source revalidation; poll/reconnect by stable message ID.
          res.write(
            `event: status\ndata: ${JSON.stringify({ id: state.id, state: state.state })}\n\n`,
          );
          if (state.state === "completed")
            res.write(
              `event: message\ndata: ${JSON.stringify({ id: state.id, text: state.result?.response })}\n\n`,
            );
          res.end();
          return;
        }
        return send(200, {
          ...state,
          result: state.result ? { ...state.result, messages: [] } : undefined,
        });
      }
      send(404, { error: "NOT_FOUND" });
    } catch (error) {
      send((error as { status?: number }).status || 400, {
        error: error instanceof Error ? error.message : "REQUEST_FAILED",
      });
    }
  });
}
