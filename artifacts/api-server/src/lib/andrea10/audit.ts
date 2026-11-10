import { randomUUID } from "node:crypto";
import { digest } from "./engine";

type Scope = { userId: string; accountId: string; mode: string };
export type AuditKind = "CONTROL" | "SIGNAL" | "RISK_ASSESSMENT" | "CYCLE_STATE" |
  "ENTRY_INTENT" | "PAPER_EXIT" | "NATIVE_RECONCILIATION" | "ORDER_RECEIPT" |
  "ORDER_NOT_SENT" | "TRANSPORT_UNCERTAIN" | "PROTECTION_INTENT" | "ANOMALY";

/** A stable key is used only for identical evidence, never for different outcomes.
 * Callers must insert in the state transaction or before any order dispatch.
 */
export function auditEvent(scope: Scope, kind: AuditKind, detail: unknown,
  correlationId?: string, stableEvidence?: string, observedAt = new Date()) {
  return {
    userId: scope.userId, accountId: scope.accountId, mode: scope.mode,
    kind, detail, correlationId: correlationId ?? null, observedAt,
    id: stableEvidence ? digest([scope.userId, scope.accountId, scope.mode, kind, stableEvidence]) : randomUUID(),
  };
}
