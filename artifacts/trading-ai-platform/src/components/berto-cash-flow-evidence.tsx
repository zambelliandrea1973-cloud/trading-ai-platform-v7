import type { BertoComparisonPeriod } from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";

export function BertoCashFlowEvidence({ period: p }: { period: BertoComparisonPeriod }) {
  const { t, locale } = useI18n();
  const flows = p.cashFlows, evidence = flows?.evidence;
  const number = (v: number | null | undefined) => v == null ? "—" :
    v.toLocaleString(locale === "en" ? "en-GB" : "it-IT", { maximumFractionDigits: 8 });
  return <details className="mt-2 text-[11px]" data-testid="berto-cash-flow-evidence">
    <summary className="cursor-pointer">{t("bcf.title")} · {t(flows?.verified ? "bcf.verified" : "bcf.unverified")}</summary>
    <p className="mt-2">{t("bcf.method")}</p>
    {flows && <p className="mt-2">
      {t("bcf.DEPOSIT")}: {number(flows.deposits)} · {t("bcf.WITHDRAWAL")}: {number(flows.withdrawals)} ·
      {" "}{t("bcf.CREDIT")}: {number(flows.credits)} · {t("bcf.other")}: {number(flows.otherBalanceEffects)} ·
      {" "}{t("bcf.net")}: {number(flows.netBalanceEffects)} {p.currency}
      <span className="block">{t("bcf.residual")}: {number(flows.unexplainedBalanceChange)} {p.currency}</span>
    </p>}
    {!evidence ? <p>{t("bcf.missing")}</p> : <>
      <p className="mt-2">{evidence.source} · {evidence.accountId} · {evidence.currency} · {evidence.clock} · read-only</p>
      <p>{t("bcf.windows")}</p>
      <ul className="break-all mono">{evidence.windows.map((w, i) => <li key={i}>
        {w.from} → {w.through} · {t(w.complete ? "bcf.verified" : "bcf.unverified")} · {w.reason} ·
        {" "}{t("bcf.count")}: {number(w.returnedCount)}/{number(w.totalCount)} · {t("bcf.observed")}: {w.observedAt}
      </li>)}</ul>
      <div className="max-w-full overflow-x-auto">
        <table className="mt-2 w-full min-w-[52rem] text-left">
          <thead><tr>{(["ticket", "kind", "utc", "amount", "balance", "costs", "scope"] as const).map(c =>
            <th className="p-1" key={c}>{t(`bcf.${c}`)}</th>)}</tr></thead>
          <tbody>{evidence.movements.map(m => <tr key={m.ticket} className="border-t border-border">
            <td className="p-1 mono">{m.ticket} / {m.nativeType}</td>
            <td className="p-1">{t(`bcf.${m.kind}`)}</td>
            <td className="p-1 mono">{m.at}<span className="block">{m.nativeTimeMsc}</span></td>
            <td className="p-1 mono">{number(m.amount)} {m.currency}</td>
            <td className="p-1 mono">{number(m.balanceEffect)}</td>
            <td className="p-1 mono">{number(m.profit)} / {number(m.commission)} / {number(m.swap)} / {number(m.fee)}</td>
            <td className="p-1">{t(Date.parse(m.at) > Date.parse(p.startedAt) && p.endedAt &&
              Date.parse(m.at) <= Date.parse(p.endedAt) && m.currency === p.currency ? "bcf.included" : "bcf.excluded")}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {!evidence.movements.length && <p>{t("bcf.none")}</p>}
      <p className="mt-2 break-all">{t("bcf.trades")}: {evidence.excludedTradeTickets.join(", ") || "—"}</p>
      <p className="break-all">{t("bcf.exclusions")}: {evidence.exclusions.join(", ") || "—"}</p>
    </>}
  </details>;
}
