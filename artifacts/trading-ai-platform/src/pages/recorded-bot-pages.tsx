import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetBertoSimulationsQueryKey, useGetBertoSimulations, useControlBertoSimulation } from "@workspace/api-client-react";
import { Badge, Notice, PageButton, PageHeader, StateMessage } from "@/components/common";
import { useI18n } from "@/lib/i18n";
import { recordedBotPhaseKey } from "@/lib/recorded-bot-status";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function useBotPhaseLabel() {
  const { t } = useI18n();
  return (phase?: string | null) => {
    const key = recordedBotPhaseKey(phase);
    return key ? t(key) : phase;
  };
}

function useRecordedBots() {
  const { user } = useUser();
  return useGetBertoSimulations({
    query: {
      queryKey: [...getGetBertoSimulationsQueryKey(), user?.id],
      enabled: !!user?.id,
      refetchInterval: 10_000,
      retry: false,
      select: (data) => {
        // Never silently reuse a DEMO/PAPER response as a LIVE portfolio.
        if (data.executionMode !== "INTERNAL_SIMULATION" || data.liveEnabled !== false ||
          data.native.liveEnabled !== false) throw new Error("Unsupported data environment");
        return data;
      },
    },
  });
}

function useFormats() {
  const { locale } = useI18n();
  const language = locale === "it" ? "it-IT" : "en-GB";
  return {
    number: (value: unknown, suffix = "") => typeof value === "number" && Number.isFinite(value)
      ? `${value.toLocaleString(language, { maximumFractionDigits: 2 })}${suffix}` : "—",
    money: (value: unknown, currency: unknown) => typeof value === "number" && Number.isFinite(value) &&
      typeof currency === "string" && currency
      ? `${value.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}` : "—",
    date: (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value))
      ? new Date(value).toLocaleString(language, { timeZone: "Europe/Rome" }) : "—",
  };
}

export function FiveBrainsRecord() {
  const query = useRecordedBots();
  const control = useControlBertoSimulation();
  const cache = useQueryClient();
  const { user } = useUser();
  const { t } = useI18n();
  const f = useFormats();
  const phaseLabel = useBotPhaseLabel();
  const paper = query.isError ? undefined : query.data?.fiveBrains;
  const runtime = record(paper?.runtime) ? paper.runtime : undefined;
  const proposal = record(runtime?.proposal) ? runtime.proposal : undefined;
  const change = () => control.mutate({ strategyId: "FIVE_BRAINS_PAPER",
    data: { action: paper?.enabled ? "pause" : "start" } }, {
    onSuccess: data => {
      cache.setQueryData([...getGetBertoSimulationsQueryKey(), user?.id], data);
      void cache.invalidateQueries({ queryKey: getGetBertoSimulationsQueryKey() });
    },
  });
  return <section className="panel mt-5 p-5" data-testid="recorded-five-brains">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-bold">Five Brains</h2>
      <div className="flex items-center gap-2">
        <Badge tone="amber">PAPER · LIVE {t("system.disabled")}</Badge>
        <button type="button" onClick={change} disabled={query.isPending || query.isError || control.isPending}
          className="rounded border border-border px-3 py-2 text-xs disabled:opacity-50" data-testid="control-shared-five-brains">
          {paper?.enabled ? t("bsp.pause") : t("bsp.start")}
        </button>
      </div>
    </div>
    <p className="mt-3 text-xs text-muted-foreground">{t("botData.sharedFiveBrains")}</p>
    {runtime?.newsPolicy === "PAPER_SINGLE_SOURCE" &&
      <p className="mt-2 text-xs text-amber-400">{t("botData.paperSingleNews")}</p>}
    {control.isError && <p role="alert" className="mt-2 text-sm text-destructive">{control.error.message}</p>}
    {query.isPending ? <p className="mt-3 text-sm" aria-busy="true">{t("markets.loading")}</p>
      : query.isError ? <StateMessage kind="error" title={t("botData.unavailable")} body={t("botData.noFallback")} onRetry={() => void query.refetch()} />
      : <>
        <p className="mt-3 text-sm">{t("botData.schedule")}: {paper?.enabled === true ? t("bsp.enabled") : t("system.disabled")}</p>
        <p className="mt-2 text-sm">{t("bsp.state")}: <span>{phaseLabel(paper?.phase)}</span></p>
        <p className="mt-2 text-xs text-muted-foreground">{typeof runtime?.reason === "string" ? runtime.reason : paper?.reason ?? t("botData.noCycleBody")}</p>
        <p className="mt-2 text-xs text-muted-foreground">{t("botData.recordedAt")}: {f.date(paper?.lastCycleAt)}</p>
        {proposal && <p className="mt-2 mono text-sm">{t("botData.decision")}: {typeof proposal.decision === "string" ? proposal.decision : "—"}</p>}
        {paper && <dl className="mt-4 grid gap-3 sm:grid-cols-3">
          {[
            [t("bsp.state"), phaseLabel(paper.phase)],
            [t("portfolio.paperEquity"), f.money(paper.equity, paper.currency)],
            [t("portfolio.unrealizedPnl"), f.money(paper.openPnl, paper.currency)],
            [t("history.result"), f.money(paper.netProfit, paper.currency)],
            [t("dashboard.bertoClosedTrades"), f.number(paper.closedTrades)],
            [t("risk.drawdown"), f.number(paper.maxDrawdownPct, "%")],
            [t("botData.riskAtStop"), f.money(paper.riskAtStop, paper.currency)],
          ].map(([label, value]) => <div key={label}><dt className="eyebrow">{label}</dt><dd className="mono mt-1 text-sm">{value}</dd></div>)}
          <p className="col-span-full text-xs text-muted-foreground">{typeof paper.reason === "string" ? paper.reason : ""}</p>
        </dl>}
      </>}
  </section>;
}

export function RecordedBotPage({ view }: { view: "portfolio" | "history" | "simulator" | "risk" }) {
  const { t } = useI18n();
  const query = useRecordedBots();
  const f = useFormats();
  const phaseLabel = useBotPhaseLabel();
  const data = query.isError ? undefined : query.data;
  const prefix = view === "portfolio" ? "portfolio" : view === "history" ? "history" : view === "risk" ? "risk" : "simulator";
  const headings = {
    portfolio: [t("portfolio.eyebrow"), t("portfolio.title")],
    history: [t("history.eyebrow"), t("history.title")],
    risk: [t("risk.eyebrow"), t("risk.title")],
    simulator: [t("simulator.eyebrow"), t("simulator.title")],
  }[prefix];
  const simulations = data?.simulations ?? [];
  const trades = simulations.flatMap(item => item.trades.map(trade => ({ ...trade, bot: item.label, currency: item.currency, symbol: item.brokerSymbol ?? item.symbol })))
    .sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt));
  return <div className="content-wrap" data-testid={`recorded-bot-${view}`}>
    <PageHeader eyebrow={headings[0]} title={headings[1]} subtitle={t("botData.intro")}
      action={<PageButton href="/laboratory">{t("botData.openBots")}</PageButton>} />
    <Notice tone="amber"><span>{t("botData.sourcePolicy")}</span></Notice>
    {view === "simulator" && <div className="mt-5"><Notice><span>{t("botData.simulatorNotice")}</span></Notice></div>}
    {view === "risk" && <div className="mt-5"><Notice><span>{t("botData.riskNotice")}</span></Notice></div>}
    {query.isPending ? <div className="mt-5"><StateMessage kind="loading" title={t("markets.loading")} body="" /></div>
      : query.isError ? <div className="mt-5"><StateMessage kind="error" title={t("botData.unavailable")} body={t("botData.noFallback")} onRetry={() => void query.refetch()} /></div>
      : data && <>
        <section className="panel mt-5 p-5" data-testid="recorded-native-demo">
          <h2 className="text-sm font-bold">BERTO 1 · Axi DEMO</h2>
          <p className="mt-2 text-xs">{t("bsp.state")}: <span>{phaseLabel(data.native.phase)}</span> · {t("botData.recordedAt")}: {f.date(data.native.lastCycleAt)}</p>
          <p className="mt-2 text-xs text-muted-foreground">{data.native.message}</p>
          {view === "history" ? <div className="mt-3 max-h-96 overflow-auto">
            {data.native.orders.length === 0 ? <p className="text-sm">{t("botData.empty")}</p>
              : data.native.orders.map(order => <div className="border-t border-border py-3 text-xs" key={order.id}>
                <p className="mono break-all">{order.brokerOrderId ?? order.id} · {order.status}</p>
                <p className="mt-1">{f.date(order.updatedAt)} · {f.money(order.netProfit, data.native.currency)}</p>
              </div>)}
          </div> : view === "risk" ? <p className="mt-3 text-sm">{t("botData.riskAtStop")}: —</p>
            : <p className="mono mt-3 text-sm">{t("dashboard.bertoNativePnl")}: {f.money(data.nativeMetrics.netProfit, data.native.currency)}</p>}
          {view === "portfolio" && data.nativeAccount && <div className="mt-3 border-t border-border pt-3">
            <p className="text-xs">{t("botData.accountScope")} · {data.nativeAccount.status} · {f.date(data.nativeAccount.observedAt)}</p>
            <p className="mt-2 mono text-sm">Balance: {f.money(data.nativeAccount.balance, data.nativeAccount.currency)} · Equity: {f.money(data.nativeAccount.equity, data.nativeAccount.currency)}</p>
          </div>}
        </section>
        <section className="panel mt-5 p-5" data-testid="recorded-berto3-demo">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">BERTO 3 · DAX · Axi DEMO (MT5)</h2>
            <Badge tone={data.berto3Demo.report.enabled ? "positive" : "neutral"}>
              {data.berto3Demo.report.enabled ? t("bsp.enabled") : t("system.disabled")}
            </Badge>
          </div>
          <p className="mt-2 text-xs">{t("bsp.state")}: <span>{phaseLabel(data.berto3Demo.report.phase)}</span> · {t("botData.recordedAt")}: {f.date(data.berto3Demo.report.lastCycleAt)}</p>
          <p className="mt-2 text-xs text-muted-foreground">{data.berto3Demo.report.message}</p>
          {view === "history" ? <div className="mt-3 max-h-96 overflow-auto">
            {data.berto3Demo.report.orders.length === 0 ? <p className="text-sm">{t("botData.empty")}</p>
              : data.berto3Demo.report.orders.map(order => <div className="border-t border-border py-3 text-xs" key={order.id}>
                <p className="mono break-all">{order.brokerOrderId ?? order.id} · {order.status}</p>
                <p className="mt-1">{f.date(order.updatedAt)} · {f.money(order.netProfit, data.berto3Demo.report.currency)}</p>
              </div>)}
          </div> : <dl className="mt-4 grid gap-3 sm:grid-cols-3">
            <div><dt className="eyebrow">{t("history.result")}</dt><dd className="mono mt-1 text-sm">{f.money(data.berto3Demo.metrics.netProfit, data.berto3Demo.report.currency)}</dd></div>
            <div><dt className="eyebrow">{t("dashboard.bertoClosedTrades")}</dt><dd className="mono mt-1 text-sm">{f.number(data.berto3Demo.metrics.closedTrades)}</dd></div>
            <div><dt className="eyebrow">{t("portfolio.unrealizedPnl")}</dt><dd className="mono mt-1 text-sm">{f.money(data.berto3Demo.report.positionMetrics?.openPnl, data.berto3Demo.report.positionMetrics?.currency ?? data.berto3Demo.report.currency)}</dd></div>
          </dl>}
        </section>
        <section className="panel mt-5 overflow-x-auto p-5" data-testid="recorded-paper-bots">
          <h2 className="mb-3 text-sm font-bold">BERTO 2–10 · PAPER</h2>
          {view === "history" ? <>
            <p className="mb-3 text-xs text-muted-foreground">{t("botData.historyLimit")}</p>
            {trades.length === 0 ? <p className="text-sm">{t("botData.empty")}</p>
              : <table className="w-full min-w-[40rem] text-left text-xs">
                <thead><tr>{[t("botData.bot"), t("history.instrument"), t("history.side"), t("history.date"), t("history.result")].map(label => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
                <tbody>{trades.map(trade => <tr className="border-t border-border" key={`${trade.bot}-${trade.id}`}>
                  <td className="p-2">{trade.bot}</td><td className="p-2">{trade.symbol}</td><td className="p-2">{trade.side}</td>
                  <td className="p-2">{f.date(trade.closedAt)}</td><td className="mono p-2">{f.money(trade.netProfit, trade.currency)}</td>
                </tr>)}</tbody>
              </table>}
          </> : <table className="w-full min-w-[42rem] text-left text-xs">
            <thead><tr>{[t("botData.bot"), t("bsp.state"), ...(view === "risk"
              ? [t("risk.drawdown"), t("botData.riskAtStop")]
              : [t("portfolio.paperEquity"), t("portfolio.unrealizedPnl")]), t("botData.recordedAt")]
              .map(label => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
            <tbody>{simulations.map(item => {
              const open = item.positions.filter(position => position.status === "OPEN");
              const risk = item.startedAt && open.every(position => typeof position.riskAmount === "number")
                ? open.reduce((sum, position) => sum + position.riskAmount!, 0) : null;
              return <tr className="border-t border-border align-top" key={item.strategyId}>
                <td className="p-2">{item.label}<p className="mt-1 text-muted-foreground">{item.brokerSymbol ?? item.symbol}</p></td>
                <td className="p-2"><span>{phaseLabel(item.phase)}</span><p className="mt-1 max-w-xs text-muted-foreground">{item.reason}</p></td>
                <td className="mono p-2">{view === "risk" ? f.number(item.maxDrawdownPct, "%") : f.money(item.equity, item.currency)}</td>
                <td className="mono p-2">{view === "risk" ? f.money(risk, item.currency)
                  : f.money(item.equity != null && item.balance != null ? item.equity - item.balance : null, item.currency)}</td>
                <td className="p-2">{f.date(item.lastCycleAt)}</td>
              </tr>;
            })}</tbody>
          </table>}
        </section>
      </>}
    <FiveBrainsRecord />
  </div>;
}

export const PortfolioPage = () => <RecordedBotPage view="portfolio" />;
export const SimulatorPage = () => <RecordedBotPage view="simulator" />;
export const HistoryPage = () => <RecordedBotPage view="history" />;
export const RiskPage = () => <RecordedBotPage view="risk" />;

export function RecordedOpportunitiesPage() {
  const { t } = useI18n();
  return <div className="content-wrap">
    <PageHeader eyebrow={t("opps.eyebrow")} title={t("opps.title")} subtitle={t("botData.intro")} />
    <Notice tone="amber"><span>{t("botData.opportunityNotice")}</span></Notice>
    <FiveBrainsRecord />
    <div className="mt-4"><PageButton href="/laboratory">{t("botData.openBots")}</PageButton></div>
  </div>;
}
