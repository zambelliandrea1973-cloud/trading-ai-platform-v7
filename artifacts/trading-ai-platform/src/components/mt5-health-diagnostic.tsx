import { InfoButton } from "./info-button";
import { useI18n } from "@/lib/i18n";

/** Unknown server codes never become text or translation keys. */
export function mt5HealthDiagnosticKey(value: unknown) {
  switch (value) {
    case "READ_TIMEOUT": return "bde.health.READ_TIMEOUT";
    case "CLOCK_SKEW": return "bde.health.CLOCK_SKEW";
    case "HEARTBEAT_STALE": return "bde.health.HEARTBEAT_STALE";
    case "PROTOCOL_INVALID": return "bde.health.PROTOCOL_INVALID";
    case "HEALTH_UNAVAILABLE": return "bde.health.HEALTH_UNAVAILABLE";
    default: return null;
  }
}

export function Mt5HealthDiagnostic({ code }: { code: unknown }) {
  const { t } = useI18n();
  const key = mt5HealthDiagnosticKey(code);
  if (!key) return null;
  return <div className="mt-2 flex flex-wrap items-center gap-2 text-xs" data-testid="status-mt5-health-diagnostic">
    <span>{t(key)}</span>
    <InfoButton title={t(key)} testId="button-info-mt5-health"><p>{t(`${key}.info`)}</p></InfoButton>
  </div>;
}
