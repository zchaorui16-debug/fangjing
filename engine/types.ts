export type Role = "user" | "ai" | "participant" | "quote" | "summary";
export interface EvidenceInput {
  id: string;
  sessionId: string;
  sender: string;
  subjectId: string;
  role: Role;
  content: string;
  eventAt: string;
  recordedAt: string;
  source: string;
  scope: "test-private";
  isTest: true;
  parentIds?: string[];
  replyToId?: string;
  originId?: string;
}
export interface EvidenceMessage extends EvidenceInput {
  version: number;
  deletedAt: string | null;
}
export type MemoryKind =
  | "fact"
  | "relationship"
  | "experience"
  | "event"
  | "plan"
  | "view"
  | "emotion"
  | "growth";
export type Assertion =
  | "explicit"
  | "self_report"
  | "ai_view"
  | "inference"
  | "unconfirmed";
export type Lifecycle = "active" | "stable" | "sleeping" | "invalid";
export interface ImportanceFactors {
  impact: number;
  relationship: number;
  uniqueness: number;
  stability: number;
  evidence: number;
}
export interface MemoryRecord {
  id: string;
  kind: MemoryKind;
  title: string;
  text: string;
  subjectId: string;
  participants: string[];
  claimKey: string;
  value: string;
  assertion: Assertion;
  confidence: number;
  factors: ImportanceFactors;
  importance: number;
  lifecycle: Lifecycle;
  candidate: boolean;
  conflictIds: string[];
  evidenceIds: string[];
  contextEvidenceIds?: string[];
  eventAt: string;
  knownAt: string;
  cluster: "growth" | "creation" | "journey" | "connection";
  core: "self" | "shared";
  protected: boolean;
}
export interface ExtractionResult {
  memories: MemoryRecord[];
  rejected: { messageId: string; reason: string }[];
  extractor: string;
}
export interface GrowthVersion {
  id: string;
  subjectId: string;
  key: string;
  value: string;
  version: number;
  evidenceIds: string[];
  reason: string;
  createdAt: string;
  status: "active" | "superseded" | "withdrawn" | "rolled_back";
  previousId: string | null;
}
export interface RelationRecord {
  id: string;
  source: string;
  target: string;
  type:
    | "confirmed"
    | "shared"
    | "growth"
    | "temporal"
    | "semantic"
    | "conflict"
    | "inferred";
  evidenceIds: string[];
  subjects: string[];
  createdAt: string;
  knownAt: string;
  valid: boolean;
  inferred: boolean;
  label: string;
}
