import type { BertoDemoOrder, BertoDemoStatus } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";
import { InfoButton } from "./info-button";

function requiresActionText(message: string | null | undefined) {
  return !!message && /automated trading permission is disabled|Only the bound DEMO account|not verified as Axi|explicit US500 mapping|not configured|non è più autorizzato|Associazione del dispositivo non valida|non è verificato come MT5 DEMO/.test(message);
}

export function bertoNeedsIntervention(status: Pick<BertoDemoStatus, "error" | "healthDiagnostic">) {
  return !!status.error && (status.healthDiagnostic === "CLOCK_SKEW" ||
    status.healthDiagnostic === "PROTOCOL_INVALID" || requiresActionText(status.error));
}

/** The scheduler retries technical checks too. Red is reserved for an
 * identified configuration/authorization problem, not every failed attempt. */
export function isBertoReadRecovering(status: Pick<BertoDemoStatus, "failureKind" | "error" | "healthDiagnostic">) {
  return !!status.error && !bertoNeedsIntervention(status);
}

export function bertoRequestNeedsIntervention(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return status === 401 || status === 403;
}

type MessageKey = Parameters<ReturnType<typeof useI18n>["t"]>[0];
const STATUS_KEYS: Record<string, MessageKey> = {
  OPEN: "botDetail.status.OPEN", PENDING: "botDetail.status.PENDING",
  CLOSED: "botDetail.status.CLOSED", UNCERTAIN: "botDetail.status.UNCERTAIN",
  SUBMITTING: "botDetail.status.SUBMITTING", REJECTED: "botDetail.status.REJECTED",
  CANCELLED: "botDetail.status.CANCELLED", EXPIRED: "botDetail.status.EXPIRED",
  FILLED: "botDetail.status.FILLED", PARTIALLY_FILLED: "botDetail.status.PARTIALLY_FILLED",
};

export function bertoOutcomeKey(order: Pick<BertoDemoOrder, "status" | "outcomeKind">): MessageKey {
  const kind = order.outcomeKind ?? (order.status === "REJECTED" ? "BROKER_REJECTION" : "NORMAL");
  return kind === "NORMAL" ? STATUS_KEYS[order.status] ?? "outcome.NORMAL" : `outcome.${kind}`;
}

export function bertoOutcomeTone(order: Pick<BertoDemoOrder, "status" | "outcomeKind" | "error">) {
  if (requiresActionText(order.error)) return "negative" as const;
  return order.status === "REJECTED" || order.status === "UNCERTAIN" ||
    order.outcomeKind === "TECHNICAL_ERROR" ? "amber" as const : "neutral" as const;
}

/** Expected refusals stay amber; technical evidence remains available on request. */
export function BertoOrderReason({ order }: { order: BertoDemoOrder }) {
  const { t } = useI18n();
  if (!order.error) return null;
  const negative = bertoOutcomeTone(order) === "negative";
  return <div className={`mt-1 flex items-center gap-2 text-xs ${negative ? "text-destructive" : "text-amber"}`}>
    <span>{negative ? `${t("outcome.intervention")}: ` : ""}{t(bertoOutcomeKey(order))}</span>
    <InfoButton title={t("outcome.details")} testId={`order-reason-${order.id}`}>
      {order.outcomeKind === "RISK_BLOCK" && <p>{t("outcome.riskHelp")}</p>}
      <p className="mono break-words">{order.error}</p>
    </InfoButton>
  </div>;
}
