/** Companion contract. Raw messages and legacy graph contracts remain authoritative. */
export interface Entity38 {
  id: string;
  kind: "user" | "ai" | "person" | "object" | "topic";
  name: string;
}
export interface Evidence38 {
  messageId: string;
  version: number;
  start: number;
  end: number;
}
export interface Event38 {
  id: string;
  participants: string[];
  occurredAt: string | null;
  evidence: Evidence38[];
}
export interface Claim38 {
  id: string;
  subjectId: string;
  eventId: string | null;
  property: string;
  value: string;
  senderId: string;
  providerId: string;
  quotedPersonId: string | null;
  participants: string[];
  occurredAt: string | null;
  recordedAt: string;
  validFrom: string | null;
  validTo: string | null;
  assertion: "self-report" | "ai-view" | "reported" | "inference";
  status: "candidate" | "supported";
  evidence: Evidence38[];
}
export interface Revision38 {
  id: string;
  type: "supersedes" | "corrects" | "contradicts" | "cancels";
  sourceClaimId: string;
  targetClaimId: string;
  evidence: Evidence38[];
}
export interface Relation38 {
  id: string;
  source: string;
  target: string;
  type: string;
  evidence: Evidence38[];
  inferred: boolean;
}
export interface StateBundle38 {
  entities: Entity38[];
  events: Event38[];
  claims: Claim38[];
  revisions: Revision38[];
  relations: Relation38[];
}
export function claimGroup38(
  claim: Pick<Claim38, "subjectId" | "eventId" | "property">,
) {
  return JSON.stringify([
    claim.subjectId,
    claim.eventId,
    claim.property.normalize("NFKC"),
  ]);
}
