import type { BertoDemoOrder, BertoDemoStatus } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";
import { InfoButton } from "./info-button";

export function isBertoReadRecovering(status: Pick<BertoDemoStatus, "failureKind" | "error">) {
  return !!status.error && (status.failureKind === "READ_TIMEOUT" || status.failureKind === "READ_INTERRUPTION");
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

export function bertoOutcomeTone(order: Pick<BertoDemoOrder, "status" | "outcomeKind">) {
  if (order.status === "UNCERTAIN" || order.outcomeKind === "TECHNICAL_ERROR") return "negative" as const;
  return order.status === "REJECTED" ? "amber" as const : "neutral" as const;
}

/** Expected refusals stay amber; technical evidence remains available on request. */
export function BertoOrderReason({ order }: { order: BertoDemoOrder }) {
  const { t } = useI18n();
  if (!order.error) return null;
  const negative = bertoOutcomeTone(order) === "negative";
  return <div className={`mt-1 flex items-center gap-2 text-xs ${negative ? "text-destructive" : "text-amber"}`}>
    <span>{t(bertoOutcomeKey(order))}</span>
    <InfoButton title={t("outcome.details")} testId={`order-reason-${order.id}`}>
      {order.outcomeKind === "RISK_BLOCK" && <p>{t("outcome.riskHelp")}</p>}
      <p className="mono break-words">{order.error}</p>
    </InfoButton>
  </div>;
}
