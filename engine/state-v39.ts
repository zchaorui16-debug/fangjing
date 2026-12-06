import type { MemoryEngine } from "./service.ts";
import type {
  Claim38,
  Evidence38,
  StateBundle38,
} from "./architecture-contract.ts";
import { claimGroup38 } from "./architecture-contract.ts";
import {
  readBundle38,
  resolveCurrent38,
  validateBundle38,
  StateStore38,
  type StateOptions38,
} from "./state-v38.ts";
import { PrivacyController } from "./privacy.ts";
import { allowedSource39 } from "./evidence-v39.ts";

export type EventLifecycle39 =
  | "planned"
  | "cancelled"
  | "completed"
  | "uncertain";
export interface PropertyClaim39 extends Claim38 {
  /** Explicit, source-reviewed metadata; never guessed from chronology or a topic label. */
  lifecycle?: EventLifecycle39;
}
export interface StateBundle39 extends StateBundle38 {
  claims: PropertyClaim39[];
}
export type Coverage39 =
  | "valid"
  | "inactive"
  | "not-extracted"
  | "unknown"
  | "conflict"
  | "raw-only";
export const EVENT_PROPERTIES39 = [
  "event.subject",
  "event.participants",
  "event.time",
  "event.location",
  "event.status",
  "event.content",
] as const;
export interface PropertyState39 {
  property: string;
  coverage: Coverage39;
  claims: PropertyClaim39[];
  /** Inactive versions are retained in storage, not presented as current assertions. */
  retiredIds: string[];
}

export function validateBundle39(
  engine: MemoryEngine,
  bundle: StateBundle39,
  options: StateOptions38 = {},
) {
  const result = validateBundle38(engine, bundle, options);
  for (const claim of bundle.claims) {
    if (
      claim.lifecycle &&
      (claim.property !== "event.status" ||
        !["planned", "cancelled", "completed", "uncertain"].includes(
          claim.lifecycle,
        ))
    )
      result.errors.push({
        id: claim.id,
        reason:
          "[v39] Lifecycle metadata requires an explicit event.status claim",
      });
    if (claim.property === "event.status" && !claim.lifecycle)
      result.errors.push({
        id: claim.id,
        reason:
          "[v39] event.status requires source-reviewed lifecycle metadata",
      });
  }
  for (const edge of bundle.revisions) {
    const source = bundle.claims.find(
      (claim) => claim.id === edge.sourceClaimId,
    );
    const target = bundle.claims.find(
      (claim) => claim.id === edge.targetClaimId,
    );
    if (
      source &&
      target &&
      Date.parse(source.recordedAt) < Date.parse(target.recordedAt)
    )
      result.errors.push({
        id: edge.id,
        reason: "[v39] An older assertion cannot revise later known state",
      });
  }
  result.valid = result.errors.length === 0;
  return result;
}

/** Attribute-local resolution: no event merging, last-write-wins or inferred occurrence time. */
export function resolveProperties39(
  engine: MemoryEngine,
  input: StateBundle39,
  options: StateOptions38 = {},
) {
  const checked = validateBundle39(engine, input, options);
  const metadataRejected = new Set(
    checked.errors
      .filter((issue) => issue.reason.startsWith("[v39]"))
      .map((issue) => issue.id),
  );
  const live = readBundle38(engine, input, options).bundle as StateBundle39;
  live.claims = live.claims.filter((claim) => !metadataRejected.has(claim.id));
  // Resolve against the ORIGINAL revision graph. Missing revision evidence is a barrier,
  // so deletion/correction cannot silently revive the superseded old assertion.
  const resolution = resolveCurrent38(
    engine,
    {
      ...input,
      claims: input.claims.filter((claim) => !metadataRejected.has(claim.id)),
      revisions: input.revisions.map((edge) =>
        metadataRejected.has(edge.id) ? { ...edge, evidence: [] } : edge,
      ),
    },
    options,
  );
  const eligibleIds = new Set(resolution.claims.map((claim) => claim.id));
  live.claims = live.claims.filter((claim) => eligibleIds.has(claim.id));
  const groups = new Map(resolution.groups.map((group) => [group.key, group]));
  const events = live.events
    .map((event) => {
      const subjects = [
        ...new Set(
          live.claims
            .filter((claim) => claim.eventId === event.id)
            .map((claim) => claim.subjectId),
        ),
      ];
      return subjects.map((subjectId) => {
        const properties = new Set<string>([
          ...EVENT_PROPERTIES39,
          ...live.claims
            .filter(
              (claim) =>
                claim.eventId === event.id && claim.subjectId === subjectId,
            )
            .map((claim) => claim.property),
        ]);
        const attributes: PropertyState39[] = [...properties].map(
          (property) => {
            const key = claimGroup38({
              subjectId,
              eventId: event.id,
              property,
            });
            const group = groups.get(key);
            const everRecorded = input.claims.some(
              (claim) => claimGroup38(claim) === key,
            );
            const coverage: Coverage39 = !group
              ? everRecorded
                ? "unknown"
                : "not-extracted"
              : group.status === "resolved"
                ? "valid"
                : group.status === "conflict"
                  ? "conflict"
                  : group.status === "cancelled"
                    ? "inactive"
                    : "unknown";
            return {
              property,
              coverage,
              claims:
                coverage === "valid"
                  ? (group!.active as PropertyClaim39[])
                  : [],
              retiredIds: group?.retired.map((claim) => claim.id) || [],
            };
          },
        );
        const status = attributes.find(
          (attribute) => attribute.property === "event.status",
        )!;
        if (new Set(status.claims.map((claim) => claim.lifecycle)).size > 1) {
          status.coverage = "conflict";
          status.claims = [];
        }
        const lifecycle =
          status.coverage === "valid"
            ? status.claims[0]?.lifecycle || "uncertain"
            : "uncertain";
        // Cancellation closes the booking, not the underlying historical evidence.
        // A new date alone cannot reopen it: explicit status supersession is required.
        if (lifecycle === "cancelled")
          for (const attribute of attributes) {
            if (
              attribute.property !== "event.status" &&
              attribute.coverage === "valid"
            ) {
              attribute.coverage = "inactive";
              attribute.retiredIds.push(
                ...attribute.claims.map((claim) => claim.id),
              );
              attribute.claims = [];
            }
          }
        return {
          eventId: event.id,
          subjectId,
          participants: event.participants,
          occurredAt: event.occurredAt,
          lifecycle,
          attributes,
        };
      });
    })
    .flat();
  return {
    events,
    live,
    resolution,
    coveragePolicy: "partial-index-not-exhaustive" as const,
  };
}

/** Only valid, explicitly supplied references can label a missing structured field raw-only. */
export function withRawCoverage39(
  state: PropertyState39,
  references: Evidence38[],
  engine: MemoryEngine,
  allowedSubjects: string[],
): PropertyState39 {
  if (state.coverage !== "not-extracted") return state;
  const excluded = new PrivacyController(engine).excludedIds("recall");
  const sources = references.filter((ref) => {
    const message = engine.store.getMessage(ref.messageId);
    return (
      allowedSource39(message, allowedSubjects, excluded) &&
      message.version === ref.version &&
      Number.isInteger(ref.start) &&
      Number.isInteger(ref.end) &&
      ref.start >= 0 &&
      ref.end > ref.start &&
      ref.end <= message.content.length
    );
  });
  return sources.length ? { ...state, coverage: "raw-only" } : state;
}

/** Reuses immutable append-only companion snapshots; no legacy database migration. */
export class StateStore39 extends StateStore38 {
  importProperties(id: string, bundle: StateBundle39) {
    const checked = validateBundle39(this.engine, bundle);
    if (!checked.valid) throw new Error(JSON.stringify(checked.errors));
    const result = this.engine.store.transaction(() => {
      const previous = this.engine.store.getRecord("phase38-state", id);
      const imported = this.importBundle(id, bundle);
      if (!previous) {
        this.engine.store.setMeta("revision", String(this.engine.revision + 1));
        this.engine.store.setMeta(
          "consistency-revision",
          String(this.engine.consistencyRevision + 1),
        );
      }
      return { ...imported, sourceRevision: this.engine.revision };
    });
    this.engine.invalidateEvidenceCache();
    return result;
  }
  resolveProperties(id: string, options: StateOptions38 = {}) {
    const bundle = this.engine.store.getRecord<StateBundle39>(
      "phase38-state",
      id,
    );
    if (!bundle) throw new Error("Property snapshot not found");
    return resolveProperties39(this.engine, bundle, options);
  }
}
