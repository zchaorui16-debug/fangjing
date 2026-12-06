import type { MemoryEngine } from "./service.ts";
import { isDeepStrictEqual } from "node:util";
import { PrivacyController } from "./privacy.ts";
import { classifyBehavior } from "./understanding.ts";
import {
  claimGroup38,
  type Claim38,
  type Evidence38,
  type StateBundle38,
} from "./architecture-contract.ts";

const namespace = "phase38-state";
const emptyBundle = (): StateBundle38 => ({
  entities: [],
  events: [],
  claims: [],
  revisions: [],
  relations: [],
});
export interface StateOptions38 {
  allowedSubjects?: string[];
  at?: string;
}
export interface StateIssue38 {
  id: string;
  reason: string;
}
export interface StateGroup38 {
  key: string;
  status: "resolved" | "conflict" | "cancelled" | "candidate" | "undetermined";
  active: Claim38[];
  retired: Claim38[];
  candidates: Claim38[];
  unknownValidity: boolean;
}
const dateValid = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const nullableDate = (value: unknown) => value === null || dateValid(value);
const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function evidenceCheck(
  engine: MemoryEngine,
  references: Evidence38[],
  excluded: Set<string>,
  options: StateOptions38,
): string | undefined {
  if (!Array.isArray(references) || !references.length)
    return "Evidence references are required";
  for (const reference of references) {
    const source = engine.store.getMessage(reference.messageId);
    if (
      !source ||
      excluded.has(reference.messageId) ||
      (options.allowedSubjects &&
        !options.allowedSubjects.includes(source.subjectId))
    )
      return "Evidence is unavailable in the current source scope";
    if (
      source.version !== reference.version ||
      !Number.isInteger(reference.start) ||
      !Number.isInteger(reference.end) ||
      reference.start < 0 ||
      reference.end <= reference.start ||
      reference.end > source.content.length
    )
      return "Evidence version or UTF16 span is invalid";
    if (
      !source.isTest ||
      source.scope !== "test-private" ||
      !/^(mock|test):/.test(source.source) ||
      source.role === "summary" ||
      source.parentIds?.length
    )
      return "Derived or untrusted source cannot establish state";
  }
}

/** Structural/source validation. Semantic annotation correctness requires separate evaluation. */
export function validateBundle38(
  engine: MemoryEngine,
  bundle: StateBundle38,
  options: StateOptions38 = {},
) {
  const errors: StateIssue38[] = [];
  if (
    !bundle ||
    ![
      bundle.entities,
      bundle.events,
      bundle.claims,
      bundle.revisions,
      bundle.relations,
    ].every(Array.isArray)
  )
    return {
      valid: false,
      errors: [{ id: "bundle", reason: "All contract arrays are required" }],
    };
  const entities = new Map(
    bundle.entities.map((entity) => [entity.id, entity]),
  );
  const events = new Map(bundle.events.map((event) => [event.id, event]));
  const claims = new Map(bundle.claims.map((claim) => [claim.id, claim]));
  const excluded = new PrivacyController(engine).excludedIds("recall");
  const seen = new Set<string>();
  const error = (id: string, reason: string) => errors.push({ id, reason });
  for (const item of [
    ...bundle.entities,
    ...bundle.events,
    ...bundle.claims,
    ...bundle.revisions,
    ...bundle.relations,
  ]) {
    if (!nonempty(item.id) || seen.has(item.id))
      error(String(item.id), "IDs must be nonempty and globally unique");
    seen.add(item.id);
  }
  for (const entity of bundle.entities)
    if (
      !nonempty(entity.name) ||
      !["user", "ai", "person", "object", "topic"].includes(entity.kind)
    )
      error(entity.id, "Invalid entity metadata");
  for (const event of bundle.events) {
    const problem = evidenceCheck(engine, event.evidence, excluded, options);
    if (problem) error(event.id, problem);
    if (
      !nullableDate(event.occurredAt) ||
      !Array.isArray(event.participants) ||
      event.participants.some((id) => !entities.has(id))
    )
      error(event.id, "Event time or registered participant is invalid");
    if (event.occurredAt && Array.isArray(event.evidence)) {
      const knownTimes = event.evidence.flatMap((reference) => {
        const source = engine.store.getMessage(reference.messageId);
        return source ? [Date.parse(source.recordedAt)] : [];
      });
      if (
        knownTimes.length &&
        Date.parse(event.occurredAt) > Math.max(...knownTimes)
      )
        error(
          event.id,
          "A future plan is not an occurred event; preserve occurrence as null",
        );
    }
  }
  for (const claim of bundle.claims) {
    if (!Array.isArray(claim.evidence) || !Array.isArray(claim.participants)) {
      error(claim.id, "Claim evidence and participants must be arrays");
      continue;
    }
    const problem = evidenceCheck(engine, claim.evidence, excluded, options);
    if (problem) error(claim.id, problem);
    const identifiers = [
      claim.subjectId,
      claim.senderId,
      claim.providerId,
      ...(claim.participants || []),
      ...(claim.quotedPersonId ? [claim.quotedPersonId] : []),
    ];
    if (
      identifiers.some((id) => !entities.has(id)) ||
      (claim.eventId !== null && !events.has(claim.eventId))
    )
      error(claim.id, "Claim has an unknown entity or event ID");
    if (
      !nonempty(claim.property) ||
      !nonempty(claim.value) ||
      !["candidate", "supported"].includes(claim.status) ||
      !["self-report", "ai-view", "reported", "inference"].includes(
        claim.assertion,
      )
    )
      error(claim.id, "Invalid claim property, value or assertion metadata");
    if (/core|核心|人格|system|identity|身份|principle/i.test(claim.property))
      error(claim.id, "Core personality properties are outside this contract");
    if (
      !dateValid(claim.recordedAt) ||
      ![claim.occurredAt, claim.validFrom, claim.validTo].every(nullableDate) ||
      (claim.validFrom &&
        claim.validTo &&
        Date.parse(claim.validTo) < Date.parse(claim.validFrom))
    )
      error(claim.id, "Claim times must be valid or explicitly null");
    if (
      claim.occurredAt &&
      dateValid(claim.recordedAt) &&
      Date.parse(claim.occurredAt) > Date.parse(claim.recordedAt)
    )
      error(
        claim.id,
        "Occurrence cannot follow its knowledge time; planned dates belong in explicit attributes",
      );
    const sources = (claim.evidence || []).map((reference) =>
      engine.store.getMessage(reference.messageId),
    );
    if (sources[0] && claim.senderId !== sources[0].subjectId)
      error(claim.id, "Sender must match the primary original message owner");
    if (
      sources.some(
        (source) =>
          source &&
          Date.parse(claim.recordedAt) < Date.parse(source.recordedAt),
      )
    )
      error(claim.id, "Knowledge time cannot precede supporting records");
    if (claim.status !== "supported") continue;
    if (claim.assertion === "inference")
      error(claim.id, "Inference must remain a candidate");
    if (claim.assertion === "self-report" && claim.subjectId !== claim.senderId)
      error(claim.id, "A third-party claim is not a speaker self-report");
    if (
      claim.assertion === "ai-view" &&
      (entities.get(claim.subjectId)?.kind !== "ai" ||
        claim.subjectId !== claim.senderId)
    )
      error(claim.id, "AI views require that AI's own direct statement");
    if (
      !sources.some(
        (source, index) =>
          source &&
          source.content
            .slice(claim.evidence[index].start, claim.evidence[index].end)
            .includes(claim.value),
      )
    )
      error(claim.id, "Supported value must occur literally in a cited span");
    if (
      sources.some(
        (source) =>
          source &&
          [
            "question",
            "hypothesis",
            "roleplay",
            "dream",
            "joke",
            "ai_inference",
          ].includes(classifyBehavior(source)),
      )
    )
      error(claim.id, "Nonfactual speech cannot establish supported state");
    if (
      sources.some((source) => source?.role === "quote") &&
      (claim.assertion !== "reported" || !claim.quotedPersonId)
    )
      error(claim.id, "Quoted material requires an explicit reported speaker");
  }
  const adjacency = new Map<string, string[]>();
  for (const revision of bundle.revisions) {
    const problem = evidenceCheck(engine, revision.evidence, excluded, options);
    if (problem) error(revision.id, problem);
    const source = claims.get(revision.sourceClaimId),
      target = claims.get(revision.targetClaimId);
    if (
      !source ||
      !target ||
      !nonempty(source.property) ||
      !nonempty(target.property) ||
      source.id === target.id ||
      claimGroup38(source) !== claimGroup38(target)
    )
      error(
        revision.id,
        "Revision must link distinct claims in the same subject/event/property group",
      );
    if (
      !["supersedes", "corrects", "contradicts", "cancels"].includes(
        revision.type,
      )
    )
      error(revision.id, "Unknown revision semantics");
    if (
      source &&
      Array.isArray(revision.evidence) &&
      revision.evidence.some(
        (reference) =>
          !source.evidence?.some(
            (claimReference) =>
              claimReference.messageId === reference.messageId &&
              claimReference.version === reference.version,
          ),
      )
    )
      error(revision.id, "Revision evidence must be bound to its source claim");
    if (
      Array.isArray(revision.evidence) &&
      revision.evidence.some((reference) => {
        const message = engine.store.getMessage(reference.messageId);
        return (
          message &&
          [
            "question",
            "hypothesis",
            "roleplay",
            "dream",
            "joke",
            "ai_inference",
          ].includes(classifyBehavior(message))
        );
      })
    )
      error(revision.id, "Nonfactual source cannot revise supported state");
    adjacency.set(revision.sourceClaimId, [
      ...(adjacency.get(revision.sourceClaimId) || []),
      revision.targetClaimId,
    ]);
  }
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (id: string): boolean => {
    if (visiting.has(id)) return false;
    if (visited.has(id)) return true;
    visiting.add(id);
    for (const next of adjacency.get(id) || []) if (!visit(next)) return false;
    visiting.delete(id);
    visited.add(id);
    return true;
  };
  for (const id of adjacency.keys())
    if (!visit(id)) {
      error(id, "Revision graph contains a cycle");
      break;
    }
  for (const relation of bundle.relations) {
    const problem = evidenceCheck(engine, relation.evidence, excluded, options);
    if (problem) error(relation.id, problem);
    if (
      !seen.has(relation.source) ||
      !seen.has(relation.target) ||
      !nonempty(relation.type) ||
      typeof relation.inferred !== "boolean"
    )
      error(relation.id, "Relation endpoints or inference marker are invalid");
  }
  return { valid: errors.length === 0, errors };
}

/** Read-time invalidation handles deletion, revision, no-recall and changing source rights. */
export function readBundle38(
  engine: MemoryEngine,
  bundle: StateBundle38,
  options: StateOptions38 = {},
) {
  const excluded = new PrivacyController(engine).excludedIds("recall");
  const remaining = (references: Evidence38[]) =>
    references.filter(
      (reference) => !evidenceCheck(engine, [reference], excluded, options),
    );
  const current: StateBundle38 = {
    entities: bundle.entities,
    events: bundle.events.map((event) => ({
      ...event,
      evidence: remaining(event.evidence),
    })),
    claims: bundle.claims.map((claim) => ({
      ...claim,
      evidence: remaining(claim.evidence),
    })),
    revisions: bundle.revisions.map((revision) => ({
      ...revision,
      evidence: remaining(revision.evidence),
    })),
    relations: bundle.relations.map((relation) => ({
      ...relation,
      evidence: remaining(relation.evidence),
    })),
  };
  const validation = validateBundle38(engine, current, options);
  const invalid = new Set(validation.errors.map((issue) => issue.id));
  const claims = current.claims.filter(
    (claim) =>
      !invalid.has(claim.id) &&
      (!claim.eventId || !invalid.has(claim.eventId)) &&
      [
        claim.subjectId,
        claim.senderId,
        claim.providerId,
        ...claim.participants,
        ...(claim.quotedPersonId ? [claim.quotedPersonId] : []),
      ].every((id) => !invalid.has(id)),
  );
  const ids = new Set(claims.map((claim) => claim.id));
  const revisions = current.revisions.filter(
    (revision) =>
      !invalid.has(revision.id) &&
      ids.has(revision.sourceClaimId) &&
      ids.has(revision.targetClaimId),
  );
  const eventIds = new Set(
    claims.flatMap((claim) => (claim.eventId ? [claim.eventId] : [])),
  );
  const events = current.events.filter(
    (event) => !invalid.has(event.id) && eventIds.has(event.id),
  );
  const entityIds = new Set(
    claims.flatMap((claim) => [
      claim.subjectId,
      claim.senderId,
      claim.providerId,
      ...claim.participants,
      ...(claim.quotedPersonId ? [claim.quotedPersonId] : []),
    ]),
  );
  events.forEach((event) =>
    event.participants.forEach((id) => entityIds.add(id)),
  );
  const entities = bundle.entities.filter(
    (entity) => entityIds.has(entity.id) && !invalid.has(entity.id),
  );
  const liveIds = new Set(
    [...entities, ...events, ...claims].map((item) => item.id),
  );
  const relations = current.relations.filter(
    (relation) =>
      !invalid.has(relation.id) &&
      liveIds.has(relation.source) &&
      liveIds.has(relation.target),
  );
  // Rejections deliberately expose no foreign values or entity names.
  return {
    bundle: {
      entities,
      events,
      claims,
      revisions,
      relations,
    } satisfies StateBundle38,
    rejected: validation.errors,
  };
}

export function resolveCurrent38(
  engine: MemoryEngine,
  input: StateBundle38,
  options: StateOptions38 = {},
) {
  const at = options.at || engine.clock();
  if (!dateValid(at)) throw new Error("Invalid state resolution time");
  const read = readBundle38(engine, input, options);
  const eligible = read.bundle.claims.filter(
    (claim) =>
      Date.parse(claim.recordedAt) <= Date.parse(at) &&
      (!claim.validFrom || Date.parse(claim.validFrom) <= Date.parse(at)) &&
      (!claim.validTo || Date.parse(at) < Date.parse(claim.validTo)),
  );
  const eligibleIds = new Set(eligible.map((claim) => claim.id));
  const groups: StateGroup38[] = [];
  for (const [key, claims] of Map.groupBy(eligible, claimGroup38)) {
    const supported = claims.filter((claim) => claim.status === "supported");
    const supportedIds = new Set(supported.map((claim) => claim.id));
    const edges = read.bundle.revisions.filter(
      (revision) =>
        supportedIds.has(revision.sourceClaimId) &&
        supportedIds.has(revision.targetClaimId) &&
        eligibleIds.has(revision.sourceClaimId),
    );
    const retired = new Set(
      edges
        .filter((edge) => edge.type !== "contradicts")
        .map((edge) => edge.targetClaimId),
    );
    const cancellations = new Set(
      edges
        .filter((edge) => edge.type === "cancels")
        .map((edge) => edge.sourceClaimId),
    );
    const active = supported.filter(
      (claim) => !retired.has(claim.id) && !cancellations.has(claim.id),
    );
    const droppedRevision = input.revisions.some(
      (edge) =>
        claims.some(
          (claim) =>
            claim.id === edge.targetClaimId || claim.id === edge.sourceClaimId,
        ) && !read.bundle.revisions.some((live) => live.id === edge.id),
    );
    const conflict = edges.some(
      (edge) =>
        edge.type === "contradicts" &&
        !retired.has(edge.sourceClaimId) &&
        !retired.has(edge.targetClaimId),
    );
    const values = new Set(active.map((claim) => claim.value));
    const status = droppedRevision
      ? "undetermined"
      : conflict || values.size > 1
        ? "conflict"
        : active.length
          ? "resolved"
          : cancellations.size
            ? "cancelled"
            : "candidate";
    groups.push({
      key,
      status,
      active,
      retired: supported.filter(
        (claim) => retired.has(claim.id) || cancellations.has(claim.id),
      ),
      candidates: claims.filter((claim) => claim.status === "candidate"),
      unknownValidity: claims.some((claim) => claim.validFrom === null),
    });
  }
  return {
    groups,
    claims: eligible,
    revisions: read.bundle.revisions,
    rejected: read.rejected,
  };
}

export class StateStore38 {
  readonly engine: MemoryEngine;
  constructor(engine: MemoryEngine) {
    this.engine = engine;
  }
  importBundle(id: string, bundle: StateBundle38) {
    if (!nonempty(id)) throw new Error("Bundle ID is required");
    const checked = validateBundle38(this.engine, bundle);
    if (!checked.valid) throw new Error(JSON.stringify(checked.errors));
    const previous = this.engine.store.getRecord<StateBundle38>(namespace, id);
    if (previous && !isDeepStrictEqual(previous, bundle))
      throw new Error(
        "Bundle IDs are immutable snapshots; append a new snapshot ID with explicit revision relationships",
      );
    this.engine.store.transaction(() =>
      this.engine.store.putRecord(namespace, id, bundle),
    );
    return {
      id,
      claims: bundle.claims.length,
      sourceRevision: this.engine.revision,
    };
  }
  readBundle(id: string, options: StateOptions38 = {}) {
    return readBundle38(
      this.engine,
      this.engine.store.getRecord<StateBundle38>(namespace, id) ||
        emptyBundle(),
      options,
    );
  }
  resolveCurrent(id: string, options: StateOptions38 = {}) {
    return resolveCurrent38(
      this.engine,
      this.engine.store.getRecord<StateBundle38>(namespace, id) ||
        emptyBundle(),
      options,
    );
  }
}
