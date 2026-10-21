import type { BertoVariantsStatus, BertoVariantMetrics } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";
import { InfoButton } from "@/components/info-button";
import { BertoCashFlowEvidence } from "@/components/berto-cash-flow-evidence";
const ISSUE_CODES = ["CASH_FLOWS_UNVERIFIED", "COVERAGE_UNKNOWN", "CAPITAL_UNKNOWN", "CURRENCY_UNKNOWN",
  "INCOMPLETE_FILLS", "DUPLICATE_FILLS", "BALANCE_ADJUSTMENT", "CAPITAL_CHANGE", "LEGACY_UNKNOWN", "ACCOUNT_MOVEMENTS_PRESENT"] as const;

export function BertoHistoryComparison({ status }: { status: BertoVariantsStatus }) {
  const { locale, t } = useI18n();
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const number = (n: number | null | undefined, pct = false) =>
    n == null ? "—" : `${n.toLocaleString(loc, { maximumFractionDigits: 2 })}${pct ? "%" : ""}`;
  const date = (s: string | null) => s ? new Date(s).toLocaleString(loc, { timeZone: "UTC" }) : "—";
  const profiles = [status.main, ...status.variants];
  const cols = ["period", "capital", "risk", "closed", "net", "ret", "dd", "costs", "adjustment"] as const;
  const cells = (m: BertoVariantMetrics) => [m.closedTrades, number(m.netProfit), number(m.netReturnPct, true),
    number(m.maxDrawdownPct, true), number(m.totalCosts)];
  return <section className="min-w-0 space-y-3" data-testid="panel-berto-history">
    <div className="flex items-center gap-2">
      <h3 className="eyebrow">{t("bvh.title")}</h3>
      <InfoButton title={t("bvh.title")} testId="button-info-berto-history">
        <p>{t("bvh.method")}</p><p className="mt-2">{t("bvh.limits")}</p>
      </InfoButton>
    </div>
    <p className="text-[11px] text-muted-foreground">{t("bvh.method")}</p>
    {profiles.map(profile => <div key={profile.strategyId} className="min-w-0 rounded-md border border-border p-3">
      <h4 className="mb-2 text-xs font-semibold">{profile.label}</h4>
      {!profile.history?.periods.length ? <p className="text-[11px] text-muted-foreground">{t("bvh.empty")}</p> : <>
        <div className="max-w-full overflow-x-auto">
          <table className="w-full min-w-[62rem] text-left text-[11px]" data-testid={`table-berto-periods-${profile.strategyId}`}>
            <thead className="bg-secondary/40 text-muted-foreground"><tr>{cols.map(c =>
              <th key={c} className="p-2 font-semibold">{t(`bvh.${c}`)}</th>)}</tr></thead>
            <tbody>{profile.history.periods.map(p => <tr key={p.id} className="border-t border-border align-top">
              <td className="p-2">
                <span className="block">{date(p.startedAt)} → {date(p.endedAt)} UTC</span>
                <span className="text-muted-foreground">{t("bvh.account")}: {p.accountId} · {p.currency ?? t("bvh.unknownCurrency")}</span>
                <details className="mt-1 text-muted-foreground"><summary className="cursor-pointer">{t("bvh.evidence")}</summary>
                  <p className="break-all mono">{p.settingsHash ?? "—"}</p>
                  <p className="break-all mono">{t("bvh.orderIds")}: {p.nativeOrderIds?.join(", ") || "—"}</p>
                  <p className="break-all mono">{t("bvh.dealIds")}: {p.nativeDealTickets?.join(", ") || "—"}</p>
                  <ul>{p.issues.map(issue => {
                    const code = ISSUE_CODES.find(code => code === issue);
                    return <li key={issue}>{code ? t(`bvh.issue.${code}`) : t("bvh.issue.UNKNOWN")}</li>;
                  })}</ul>
                </details>
                <BertoCashFlowEvidence period={p} />
              </td>
              <td className="p-2 mono">{number(p.initialCapital)}</td>
              <td className="p-2 mono">{number(p.riskPercent, true)}</td>
              {cells(p.metrics).map((value, i) => <td key={i} className="p-2 mono">{value}</td>)}
              <td className="p-2 mono">{number(p.balanceAdjustment)}
                {p.capitalChange != null && Math.abs(p.capitalChange) > .01 &&
                  <span className="block text-amber-400">{t("bvh.between")}: {number(p.capitalChange)}</span>}
              </td>
            </tr>)}</tbody>
          </table>
        </div>
        <div className="mt-3 space-y-2" data-testid={`totals-berto-${profile.strategyId}`}>
          {profile.history.totals.map(total => <div key={total.currency ?? "unknown"} className="rounded bg-secondary/30 p-2 text-[11px]">
            <strong>{t("bvh.total")} · {total.currency ?? t("bvh.unknownCurrency")}</strong>
            <span className="ml-2">{t("bvh.periods")}: {total.periodCount} · {t("bvh.closed")}: {total.metrics.closedTrades} · {t("bvh.net")}: {number(total.metrics.netProfit)} · {t("bvh.costs")}: {number(total.metrics.totalCosts)}</span>
            <p className="mt-1 text-muted-foreground">{t("bvh.worst")}: {number(total.worstPeriodDrawdownPct, true)} · {t("bvh.streak")}: {number(total.metrics.maxConsecutiveLosses)} · PF: {number(total.metrics.profitFactor)}</p>
            <p className="mt-1">{t("bvh.reference")}: {number(total.referenceCapital)} → {t("bvh.tradeCapital")}: {number(total.capitalFromClosedTrades)}</p>
          </div>)}
        </div>
      </>}
    </div>)}
    <h4 className="eyebrow">{t("bvh.common")}</h4>
    {(status.commonComparisons ?? []).map(comparison => <div key={comparison.strategyId} className="min-w-0 rounded-md border border-border p-3">
      <p className="mb-2 text-[11px]">{status.variants.find(v => v.strategyId === comparison.strategyId)?.label} · {t(`bvh.state.${comparison.state}`)}</p>
      {comparison.days.length > 0 && <div className="max-w-full overflow-x-auto">
        <table className="w-full min-w-[48rem] text-left text-[11px]" data-testid="table-berto-common-days">
          <thead className="bg-secondary/40 text-muted-foreground"><tr>
            <th className="p-2">UTC</th><th className="p-2">{t("bvh.methodLabel")}</th>
            {(["capital", "closed", "net", "ret", "dd", "costs"] as const).map(c => <th className="p-2" key={c}>{t(`bvh.${c}`)}</th>)}
          </tr></thead>
          <tbody>{comparison.days.flatMap(day => [
            { label: status.main.label, m: day.main }, { label: status.variants.find(v => v.strategyId === comparison.strategyId)?.label, m: day.variant },
          ].map((row, i) => <tr key={`${day.date}-${i}`} className="border-t border-border">
            <td className="p-2 mono">{day.date}</td><td className="p-2">{row.label}</td><td className="p-2 mono">{number(row.m.initialCapital)}</td>
            {cells(row.m).map((value, k) => <td className="p-2 mono" key={k}>{value}</td>)}
          </tr>))}</tbody>
        </table>
      </div>}
    </div>)}
    <p className="text-[11px] text-muted-foreground">{t("bvh.limits")}</p>
    <p className="text-[11px] text-muted-foreground">{t("bvh.capitalMethod")}</p>
  </section>;
}
