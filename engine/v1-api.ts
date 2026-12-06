import type { IncomingMessage } from "node:http";
import type { MemoryEngine } from "./service.ts";
import { ContextManager, type ModelProfile } from "./context.ts";
import { PrivacyController } from "./privacy.ts";
import type { EvidenceUnderstanding } from "./evidence-verifier.ts";
import {
  authenticate,
  requireAdmin,
  requireSubject,
  type IdentityAdapter,
} from "./auth.ts";

export function createV1Router(
  engine: MemoryEngine,
  identity?: IdentityAdapter,
  understanding?: EvidenceUnderstanding,
  contextManager?: ContextManager,
) {
  const manager = contextManager || new ContextManager(engine);
  manager.evidenceUnderstanding = understanding;
  const privacy = new PrivacyController(engine);
  const fail = (message: string, status = 400): never => {
    throw Object.assign(new Error(message), { status });
  };
  return async (
    request: IncomingMessage,
    url: URL,
    readBody: () => Promise<Record<string, unknown>>,
  ): Promise<unknown> => {
    const principal = authenticate(request.headers.authorization, identity);
    const method = request.method || "GET",
      path = url.pathname;
    if (path === "/api/v1/phase4/status" && method === "GET" && contextManager?.model.id === "phase4-local-generated") {
      requireAdmin(principal);
      const excluded = privacy.excludedIds("context");
      return {mode:"phase4-local-only", candidates:engine.store.listRecords<{inputId:string;sourceIds:string[]}>("phase4-growth-candidates").filter(candidate=>![candidate.inputId,...candidate.sourceIds].some(id=>excluded.has(id)||!engine.store.getMessage(id))), growth:engine.growth(), messageCount:engine.store.listMessages().length};
    }
    if (path === "/api/v1/context/sessions" && method === "POST") {
      const body = await readBody();
      if (
        typeof body.id !== "string" ||
        !Array.isArray(body.subjectIds) ||
        !body.subjectIds.every((subject) => typeof subject === "string")
      )
        fail("Session ID and subjectIds are required");
      const subjects = body.subjectIds as string[];
      subjects.forEach((subject) => requireSubject(principal, subject));
      return manager.createSession({
        id: body.id as string,
        ownerId: principal.ownerId,
        subjectIds: subjects,
        profile: body.profile as ModelProfile | undefined,
      });
    }
    const sessionMatch = path.match(
      /^\/api\/v1\/context\/sessions\/([^/]+)(?:\/(messages|status|history))?$/,
    );
    if (sessionMatch) {
      const id = decodeURIComponent(sessionMatch[1]);
      const session = manager.getSession(id, principal.ownerId);
      session.subjectIds.forEach((subject) =>
        requireSubject(principal, subject),
      );
      if (method === "GET") {
        if (sessionMatch[2] === "history") {
          const excluded = privacy.excludedIds("context");
          return {
            sessionId: id,
            messages: session.entries
              .map((entry) => engine.store.getMessage(entry.id))
              .filter(
                (message) =>
                  message &&
                  !excluded.has(message.id) &&
                  session.subjectIds.includes(message.subjectId),
              ),
          };
        }
        return session;
      }
      if (method === "POST" && sessionMatch[2] === "messages") {
        const body = await readBody();
        if (
          typeof body.messageId !== "string" ||
          typeof body.content !== "string"
        )
          fail("messageId and content are required");
        if (body.role && body.role !== "user" && !principal.admin)
          fail("Only the model adapter may produce AI/tool messages", 403);
        const subject =
          typeof body.subjectId === "string"
            ? body.subjectId
            : session.subjectIds.find((value) => value.startsWith("user:"));
        if (!subject) return fail("A user subject is required");
        requireSubject(principal, subject);
        const result = await manager.submit({
          sessionId: id,
          ownerId: principal.ownerId,
          messageId: body.messageId as string,
          content: body.content as string,
          subjectId: subject,
          role: body.role as "user" | "ai" | "tool" | undefined,
          profile: body.profile as ModelProfile | undefined,
        });
        engine.store.putRecord("context-diagnostics", principal.ownerId, {
          ownerId: principal.ownerId,
          sessionId: id,
          status: result.status,
          usage: result.usage,
          retrieval: result.retrieval,
          compression: result.compression,
          warnings: result.warnings,
        });
        return result;
      }
    }
    if (path === "/api/v1/context/status" && method === "GET")
      return (
        engine.store.getRecord("context-diagnostics", principal.ownerId) || {
          status: "ready",
          model: "local-mock",
          externalCalls: 0,
        }
      );
    if (path === "/api/v1/retrieve" && method === "POST") {
      const body = await readBody();
      if (body.subjectId) requireSubject(principal, String(body.subjectId));
      return engine.retrieve({
        query: typeof body.query === "string" ? body.query : "",
        subjectId: body.subjectId as string | undefined,
        allowedSubjects: principal.subjects,
        semantic: body.semantic !== false,
        limit: typeof body.limit === "number" ? body.limit : 5,
        tokenBudget:
          typeof body.tokenBudget === "number" ? body.tokenBudget : 10000,
      });
    }
    if (path === "/api/v1/evidence/search" && method === "POST") {
      const body = await readBody();
      if (body.subjectId) requireSubject(principal, String(body.subjectId));
      if (body.aboutSubjectId)
        requireSubject(principal, String(body.aboutSubjectId));
      return engine.retrieveEvidence({
        query: typeof body.query === "string" ? body.query : "",
        subjectId: body.subjectId as string | undefined,
        aboutSubjectId: body.aboutSubjectId as string | undefined,
        allowedSubjects: principal.subjects,
        semantic: body.semantic !== false,
        limit: typeof body.limit === "number" ? body.limit : 5,
        from: typeof body.from === "string" ? body.from : undefined,
        to: typeof body.to === "string" ? body.to : undefined,
        knownBefore:
          typeof body.knownBefore === "string" ? body.knownBefore : undefined,
      });
    }
    requireAdmin(principal);
    const evidenceMatch = path.match(
      /^\/api\/v1\/evidence\/([^/]+)\/(visibility|purge)$/,
    );
    if (evidenceMatch && method === "POST") {
      const id = decodeURIComponent(evidenceMatch[1]);
      const body = await readBody();
      if (evidenceMatch[2] === "visibility")
        return privacy.setVisibility(
          id,
          body.mode as "hidden" | "no-recall" | "normal",
        );
      if (body.confirm !== id)
        fail("Purge requires exact evidence ID confirmation");
      return privacy.purge(id);
    }
    const backupMatch = path.match(
      /^\/api\/v1\/backups\/([^/]+)(?:\/(restore))?$/,
    );
    if (backupMatch && method === "POST")
      return backupMatch[2]
        ? privacy.restoreBackup(decodeURIComponent(backupMatch[1]))
        : privacy.createBackup(decodeURIComponent(backupMatch[1]));
    fail("Versioned API route not found", 404);
  };
}
