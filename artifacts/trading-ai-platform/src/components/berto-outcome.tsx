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
  // A stored attempt is historical evidence, not proof of a current fault.
  // Only the separate live-status diagnostic can request intervention.
  return order.status === "REJECTED" || order.status === "UNCERTAIN" ||
    order.outcomeKind === "TECHNICAL_ERROR" ? "amber" as const : "neutral" as const;
}

/** Request time is not the reconciliation/update time, nor a known fill time. */
export function BertoOrderReason({ order }: { order: BertoDemoOrder }) {
  const { t, locale } = useI18n();
  const formatTime = (value: string | undefined) => {
    if (!value || !Number.isFinite(Date.parse(value))) return null;
    return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "it-IT", {
      timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
      timeZoneName: "short",
    }).format(new Date(value));
  };
  const requestedAt = formatTime(order.createdAt);
  const updatedAt = formatTime(order.updatedAt);
  const permissionBlocked = order.error?.includes("Terminal/account automated trading permission is disabled.");
  return <div className="mt-1 space-y-1">
    <p className="text-[11px] text-muted-foreground" data-testid={`order-request-time-${order.id}`}>
      <span>{t("outcome.requestedAt")}: </span>
      {requestedAt ? <time dateTime={order.createdAt} className="mono">{requestedAt}</time> : <span>{t("outcome.timeUnavailable")}</span>}
    </p>
    {order.error && <div className="flex items-center gap-2 text-xs text-amber">
      <span>{t("outcome.recorded")}: {t(permissionBlocked ? "outcome.permissionAtRequest" : bertoOutcomeKey(order))}</span>
      <InfoButton title={t("outcome.details")} testId={`order-reason-${order.id}`}>
        <p>{t("outcome.historicalHelp")}</p>
        {order.outcomeKind === "RISK_BLOCK" && <p>{t("outcome.riskHelp")}</p>}
        <p className="mono break-words">{order.error}</p>
        {updatedAt && <p><span>{t("outcome.recordUpdatedAt")}: </span><time dateTime={order.updatedAt}>{updatedAt}</time></p>}
      </InfoButton>
    </div>}
  </div>;
}
