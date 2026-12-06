import type { EvidenceStore } from "./store.ts";
import type { EvidenceMessage } from "./types.ts";

/** Knowledge time selects the revision, then the requested axis filters events. */
export function historicalMessages(
  store: EvidenceStore,
  at: string,
  basis: "date" | "knownDate",
): EvidenceMessage[] {
  const parsed = new Date(at.length === 10 ? `${at}T23:59:59.999Z` : at);
  if (
    !Number.isFinite(parsed.getTime()) ||
    !["date", "knownDate"].includes(basis)
  )
    throw Object.assign(new Error("Invalid historical boundary"), {
      status: 400,
    });
  const cutoff = parsed.toISOString();
  const output: EvidenceMessage[] = [];
  const audits = store.audits();
  for (const current of store.listMessages()) {
    const versions = store.versions(current.id);
    const eligible = versions
      .filter((version) => {
        const timing = store.getRecord<{ effectiveAt: string }>(
          "evidence-version-times",
          `${version.id}@${version.version}`,
        );
        const revisionAudit = audits.find(
          (audit) =>
            audit.action === "message_revised" &&
            (audit.data as { id?: string; version?: number })?.id ===
              version.id &&
            (audit.data as { version?: number })?.version === version.version,
        );
        const effectiveAt =
          version.version === 1
            ? basis === "date"
              ? version.eventAt
              : version.recordedAt
            : timing?.effectiveAt || revisionAudit?.time;
        if (!effectiveAt) return false;
        return Date.parse(effectiveAt) <= Date.parse(cutoff);
      })
      .sort((left, right) => right.version - left.version);
    const selected = eligible[0];
    if (!selected) continue;
    const axis = basis === "knownDate" ? selected.recordedAt : selected.eventAt;
    if (Date.parse(axis) <= Date.parse(cutoff))
      output.push({ ...selected, deletedAt: null });
  }
  return output;
}
