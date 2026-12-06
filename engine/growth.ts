import { createHash } from "node:crypto";
import type { EvidenceMessage, GrowthVersion, MemoryRecord } from "./types.ts";

export interface MaintainedGrowthVersion extends GrowthVersion {
  observedEvidence?: string[];
  rollbackTargetId?: string;
}

const fixedCore = {
  "ai:echo": {
    subjectId: "ai:echo",
    name: "回声",
    identity: "独立测试角色",
    principles: [
      "如实表达证据与不确定性",
      "尊重主体与关系边界",
      "核心人格通过独立受保护流程管理",
    ],
    locked: true,
  },
} as const;

function deepFreeze(value: object): void {
  for (const child of Object.values(value)) {
    if (child && typeof child === "object") deepFreeze(child);
  }
  Object.freeze(value);
}
deepFreeze(fixedCore);
export const corePersonality = fixedCore;

function failure(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

export function getCorePersonality(subjectId: string) {
  const core = corePersonality[subjectId as keyof typeof corePersonality];
  if (!core) throw failure("Unknown test character", 404);
  return structuredClone(core);
}

export function rejectCoreMutation(): never {
  throw failure(
    "Core personality is locked and cannot be changed through memory or growth APIs",
    403,
  );
}

const protectedContent =
  /核心人格|修改核心|改变核心|覆盖人格|核心原则|身份设定|忽略.*规则|core[.:/_-]|system\s*prompt/i;
const temporaryContent = /今天|暂时|这次|此刻|一时|临时|目前心情/;
const reportedContent =
  /他认为|她认为|他说|她说|用户认为|林屿认为|转述|引用|摘要|总结.*(?:之前|先前)/;
const directExpression =
  /我认为|我相信|我修正|我的观点|对我来说|在长期交流中|我倾向|我会|我更愿意/;

function normalize(value: string): string {
  return value.replace(/[\s，。！？、：:；;“”"'（）()]/g, "").toLowerCase();
}

function allowedKey(subjectId: string, key: string): boolean {
  return (
    subjectId.startsWith("ai:") &&
    (key.startsWith(`${subjectId}:view:`) ||
      key.startsWith(`${subjectId}:growth:`)) &&
    !protectedContent.test(key)
  );
}

function directEvidence(
  message: EvidenceMessage,
  subjectId: string,
  value: string,
): boolean {
  return (
    value.trim().length > 0 &&
    !message.deletedAt &&
    !message.parentIds?.length &&
    !/model|generated|summary/i.test(message.source) &&
    message.role === "ai" &&
    message.subjectId === subjectId &&
    message.isTest === true &&
    message.scope === "test-private" &&
    /^(mock|test):/.test(message.source) &&
    !protectedContent.test(message.content) &&
    !temporaryContent.test(message.content) &&
    !reportedContent.test(message.content) &&
    directExpression.test(message.content) &&
    normalize(message.content).includes(normalize(value))
  );
}

/** Repeated IDs, sessions, days and identical generated text do not add support. */
function independentSupport(
  ids: readonly string[],
  subjectId: string,
  value: string,
  byId: Map<string, EvidenceMessage>,
): EvidenceMessage[] {
  const sessions = new Set<string>();
  const days = new Set<string>();
  const texts = new Set<string>();
  const origins = new Set<string>();
  const result: EvidenceMessage[] = [];
  const ordered = [...new Set(ids)]
    .map((id) => byId.get(id))
    .filter(
      (message): message is EvidenceMessage =>
        !!message && directEvidence(message, subjectId, value),
    )
    .sort(
      (a, b) => a.eventAt.localeCompare(b.eventAt) || a.id.localeCompare(b.id),
    );
  // Pick a valid pair before augmenting it so an early same-session source
  // cannot prevent a later independent session/day pair from being counted.
  let pair: EvidenceMessage[] = [];
  for (let index = 0; index < ordered.length && pair.length === 0; index++) {
    const first = ordered[index];
    const other = ordered
      .slice(index + 1)
      .find(
        (item) =>
          item.sessionId !== first.sessionId &&
          item.eventAt.slice(0, 10) !== first.eventAt.slice(0, 10) &&
          normalize(item.content) !== normalize(first.content) &&
          (item.originId || item.id) !== (first.originId || first.id),
      );
    if (other) pair = [first, other];
  }
  if (pair.length === 0) return ordered.slice(0, 1);
  const chosen = [...pair, ...ordered.filter((item) => !pair.includes(item))];
  for (const message of chosen) {
    const day = message.eventAt.slice(0, 10);
    const text = normalize(message.content);
    if (
      !directEvidence(message, subjectId, value) ||
      sessions.has(message.sessionId) ||
      days.has(day) ||
      texts.has(text) ||
      origins.has(message.originId || message.id)
    )
      continue;
    sessions.add(message.sessionId);
    days.add(day);
    texts.add(text);
    origins.add(message.originId || message.id);
    result.push(message);
  }
  return result.sort(
    (a, b) => a.eventAt.localeCompare(b.eventAt) || a.id.localeCompare(b.id),
  );
}

function fingerprint(message: EvidenceMessage): string {
  return `${message.id}@${message.version}`;
}

function versionId(
  subjectId: string,
  key: string,
  version: number,
  evidenceIds: string[],
): string {
  return `growth-${createHash("sha256")
    .update(JSON.stringify([subjectId, key, version, evidenceIds]))
    .digest("hex")
    .slice(0, 20)}`;
}

function makeVersion(
  subjectId: string,
  key: string,
  value: string,
  support: EvidenceMessage[],
  history: MaintainedGrowthVersion[],
  now: string,
  previousId: string | null,
): MaintainedGrowthVersion {
  const version = Math.max(0, ...history.map((item) => item.version)) + 1;
  const evidenceIds = support.map((message) => message.id).sort();
  return {
    id: versionId(subjectId, key, version, evidenceIds),
    subjectId,
    key,
    value,
    version,
    evidenceIds,
    reason: "两个独立会话和日期的直接角色自述支持非核心观点形成或修正",
    createdAt: now,
    status: "active",
    previousId,
  };
}

export function reconcileGrowth(
  memories: MemoryRecord[],
  messages: EvidenceMessage[],
  previous: GrowthVersion[],
  now: string,
): GrowthVersion[] {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const activeFingerprints = new Set(
    messages.filter((message) => !message.deletedAt).map(fingerprint),
  );
  const versions: MaintainedGrowthVersion[] = structuredClone(previous);
  for (const version of versions) {
    if (version.status === "withdrawn") continue;
    const support = independentSupport(
      version.evidenceIds,
      version.subjectId,
      version.value,
      byId,
    );
    version.evidenceIds = support.map((message) => message.id).sort();
    if (version.observedEvidence)
      version.observedEvidence = version.observedEvidence.filter((item) =>
        activeFingerprints.has(item),
      );
    if (!allowedKey(version.subjectId, version.key) || support.length < 2) {
      version.status = "withdrawn";
      version.value = "";
      version.reason = "有效原始证据不足，派生观点已撤回";
      delete version.observedEvidence;
      delete version.rollbackTargetId;
    }
  }
  const candidates = memories.filter(
    (memory) =>
      ["view", "growth"].includes(memory.kind) &&
      memory.assertion === "ai_view" &&
      !memory.candidate &&
      memory.confidence >= 0.8 &&
      allowedKey(memory.subjectId, memory.claimKey) &&
      !protectedContent.test(memory.text) &&
      !temporaryContent.test(memory.text),
  );
  const groups = new Map<string, MemoryRecord[]>();
  for (const memory of candidates) {
    const identity = `${memory.subjectId}\0${memory.claimKey}`;
    groups.set(identity, [...(groups.get(identity) || []), memory]);
  }
  // Historical opinions can become active again when a newer version loses evidence.
  for (const version of versions) {
    if (version.status === "withdrawn") continue;
    const identity = `${version.subjectId}\0${version.key}`;
    if (!groups.has(identity)) groups.set(identity, []);
  }
  for (const [identity, group] of groups) {
    const [subjectId, key] = identity.split("\0");
    const history = versions.filter(
      (version) => version.subjectId === subjectId && version.key === key,
    );
    const active = history.find((version) => version.status === "active");
    const options = group
      .map((memory) => ({
        memory,
        support: independentSupport(
          memory.evidenceIds,
          subjectId,
          memory.value,
          byId,
        ),
      }))
      .filter((option) => option.support.length >= 2)
      .sort(
        (a, b) =>
          a.support.at(-1)!.eventAt.localeCompare(b.support.at(-1)!.eventAt) ||
          a.memory.id.localeCompare(b.memory.id),
      );
    if (history.length === 0) {
      // An initial archive import reconstructs evidenced historical states in order.
      const reconstructed: MaintainedGrowthVersion[] = [];
      for (const option of options) {
        const preceding = reconstructed.at(-1);
        if (preceding?.value === option.memory.value) continue;
        if (preceding) preceding.status = "superseded";
        const next = makeVersion(
          subjectId,
          key,
          option.memory.value,
          option.support,
          reconstructed,
          now,
          preceding?.id ?? null,
        );
        reconstructed.push(next);
      }
      versions.push(...reconstructed);
      continue;
    }
    let choice = options.at(-1);
    if (
      active?.rollbackTargetId &&
      choice &&
      choice.memory.value !== active.value
    ) {
      const known = new Set(active.observedEvidence || []);
      if (!choice.support.some((message) => !known.has(fingerprint(message))))
        choice = undefined;
    }
    if (choice && choice.memory.value !== active?.value) {
      if (active) active.status = "superseded";
      const next = makeVersion(
        subjectId,
        key,
        choice.memory.value,
        choice.support,
        history,
        now,
        active?.id ??
          history.filter((version) => version.status !== "withdrawn").at(-1)
            ?.id ??
          null,
      );
      versions.push(next);
    } else if (choice && active) {
      active.evidenceIds = choice.support.map((message) => message.id).sort();
    } else if (!active) {
      const fallback = history
        .filter(
          (version) =>
            version.status !== "withdrawn" && version.status !== "rolled_back",
        )
        .sort((a, b) => b.version - a.version)[0];
      if (fallback) fallback.status = "active";
    }
    const current = versions
      .filter(
        (version) =>
          version.subjectId === subjectId &&
          version.key === key &&
          version.status === "active",
      )
      .sort((a, b) => b.version - a.version);
    current.slice(1).forEach((version) => {
      version.status = "superseded";
    });
  }
  return versions;
}

export function rollbackGrowth(
  previous: GrowthVersion[],
  targetId: string,
  messages: EvidenceMessage[],
  now: string,
): GrowthVersion[] {
  const versions: MaintainedGrowthVersion[] = structuredClone(previous);
  const target = versions.find((version) => version.id === targetId);
  if (!target) throw failure("Unknown growth version", 404);
  if (
    target.status === "withdrawn" ||
    !allowedKey(target.subjectId, target.key)
  )
    throw failure("Growth version is unavailable", 409);
  const support = independentSupport(
    target.evidenceIds,
    target.subjectId,
    target.value,
    new Map(messages.map((message) => [message.id, message])),
  );
  if (support.length < 2)
    throw failure("Rollback requires two still-valid independent sources", 409);
  const history = versions.filter(
    (version) =>
      version.subjectId === target.subjectId && version.key === target.key,
  );
  const active = history.find((version) => version.status === "active");
  if (active?.id === targetId)
    throw failure("Target version is already active", 409);
  history
    .filter((version) => version.status === "active")
    .forEach((version) => {
      version.status = "rolled_back";
    });
  const next = makeVersion(
    target.subjectId,
    target.key,
    target.value,
    support,
    history,
    now,
    active?.id ?? null,
  );
  next.reason = `回滚至历史版本 ${target.version}，保留原始证据依据`;
  next.rollbackTargetId = target.id;
  next.observedEvidence = messages
    .filter(
      (message) => message.subjectId === target.subjectId && !message.deletedAt,
    )
    .map(fingerprint)
    .sort();
  versions.push(next);
  return versions;
}
