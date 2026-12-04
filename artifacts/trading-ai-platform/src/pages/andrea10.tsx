import React, { useState } from 'react';
import { useUser } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import { getGetAndrea10QueryKey, useControlAndrea10, useGetAndrea10 } from '@workspace/api-client-react';
import type { Andrea10Control, Andrea10Report } from '@workspace/api-client-react';
import { Link } from 'wouter';
import { useI18n } from '@/lib/i18n';
import { apiErrorReason } from '@/components/andrea10-comparison-card';
import { ANDREA10_INITIAL_COSTS, buildAndrea10Control, readAndrea10Costs } from '@/lib/andrea10-control';
import { useObservationClock } from '@/hooks/use-observation-clock';
import { andrea10DemoView } from '@/lib/andrea10-reporting-view';
import { isSourceCurrent } from '@/lib/metric-retention';
import { Andrea10DemoEvidence } from '@/components/andrea10-demo-evidence';
import { InfoButton } from '@/components/info-button';

type Mode = Andrea10Control['mode'];
type TFn = ReturnType<typeof useI18n>['t'];

function fmtNum(v: number | null | undefined, digits = 2) {
  return v === null || v === undefined ? null : v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}
function fmtTime(v: string | null | undefined, locale: string) {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString(locale === 'it' ? 'it-IT' : 'en-GB', { dateStyle: 'short', timeStyle: 'medium' });
}

function modeTone(mode: string) {
  if (mode === 'DEMO') return 'border-primary/50 bg-primary/10 text-primary';
  if (mode === 'SIMULATION') return 'border-accent/50 bg-accent/10 text-accent';
  return 'border-border bg-secondary/60 text-muted-foreground';
}

function Na({ t }: { t: TFn }) {
  return <span className="text-muted-foreground">{t('a10.unavailable')}</span>;
}

function Metric({ label, value, tone, testId }: { label: string; value: React.ReactNode; tone?: string; testId: string }) {
  return <div className="rounded-md border border-border bg-background/40 p-3">
    <p className="eyebrow">{label}</p>
    <p className={`mt-1.5 mono text-xl font-medium tabular-nums ${tone ?? 'text-foreground'}`} data-testid={testId}>{value}</p>
  </div>;
}

function Skeleton() {
  return <div className="space-y-4">
    <div className="skeleton h-24 w-full" />
    <div className="grid gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-20" />)}</div>
    <div className="skeleton h-64 w-full" />
  </div>;
}

export function Andrea10Page({ embedded = false }: { embedded?: boolean } = {}) {
  const { t, locale } = useI18n();
  const { user } = useUser();
  const qc = useQueryClient();
  const now = useObservationClock();
  const queryKey = [...getGetAndrea10QueryKey(), user?.id];
  const query = useGetAndrea10({ query: { queryKey, enabled: !!user?.id, refetchInterval: 10_000 } });
  const control = useControlAndrea10({
    mutation: {
      onSettled: () => { void qc.invalidateQueries({ queryKey: [...getGetAndrea10QueryKey(), user?.id] }); },
    },
  });
  const [pending, setPending] = useState<Mode | null>(null);
  const [ack, setAck] = useState(false);
  const [commission, setCommission] = useState(String(ANDREA10_INITIAL_COSTS.commissionPerLot));
  const [slippage, setSlippage] = useState(String(ANDREA10_INITIAL_COSTS.slippagePoints));
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  const report = query.data;
  const demoView = andrea10DemoView(report, now, query.isError);

  if (query.isLoading) return <div className={embedded ? "space-y-4" : "content-wrap"}><Skeleton /></div>;
  if (!report) {
    return <div className={embedded ? "space-y-4" : "content-wrap"}>
      <section className="panel border-primary/40 p-5" role="alert">
        <p className="text-sm font-semibold text-foreground" data-testid="text-a10-load-error">{t('a10.loadError')}</p>
        {apiErrorReason(query.error) && <p className="mt-1 text-xs text-muted-foreground">{apiErrorReason(query.error)}</p>}
        <button type="button" onClick={() => void query.refetch()} className="mt-3 rounded bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground" data-testid="button-a10-retry">{t('a10.retry')}</button>
      </section>
    </div>;
  }

  const costs = readAndrea10Costs(commission, slippage);
  const c = costs.commission;
  const costsValid = costs.valid;

  const openConfirm = (m: Mode) => {
    if (m !== 'OFF' && !costsValid) {
      setFeedback({ ok: false, msg: t('a10.costsRequired') });
      document.getElementById(`a10-${costs.invalidField}`)?.focus();
      return;
    }
    setPending(m); setAck(false); setFeedback(null);
  };
  const submit = () => {
    if (!pending || !ack || (pending !== 'OFF' && query.isError)) return;
    let data: Andrea10Control;
    try { data = buildAndrea10Control(pending, ack, report.demoAllowed, commission, slippage); }
    catch { return; }
    control.mutate({ data }, {
      onSuccess: (next) => { qc.setQueryData(queryKey, next); setFeedback({ ok: true, msg: t('a10.success') }); setPending(null); },
      onError: (e) => { setFeedback({ ok: false, msg: apiErrorReason(e) ?? t('a10.mutError') }); },
    });
  };

  return <div className={embedded ? "space-y-4" : "content-wrap space-y-5"}>
    {!embedded && <Header report={report} t={t} locale={locale} now={now} refreshError={query.isError} fetching={query.isFetching} />}
    {!embedded && <section className="panel flex flex-wrap items-center justify-between gap-3 p-4 text-xs fade-up" data-testid="text-a10-parallel">
      <p className="max-w-3xl leading-relaxed text-muted-foreground">{t('a10.parallel')}</p>
      <Link href="/laboratory" className="rounded border border-accent/40 px-3 py-1.5 font-semibold text-accent no-underline" data-testid="link-a10-lab">{t('a10.toLab')}</Link>
    </section>}
    {query.isError
      ? <section className="panel border-primary/40 p-4 text-xs text-primary" role="alert" data-testid="text-a10-stats-hidden">{t('a10.statsHidden')}</section>
      : !embedded && <Stats report={report} t={t} />}
    <DemoStats report={report} t={t} locale={locale} now={now} readFailed={query.isError} />
    {embedded && <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="axi-andrea10-state">
      <span className="mono font-semibold">ANDREA10 · MT5</span>
      <span className={`rounded border px-2 py-0.5 ${modeTone(report.mode)}`}>{t(`a10.mode.${report.mode}`)}</span>
      <span className="break-words text-muted-foreground">{
        demoView.labelKey ? t(demoView.labelKey)
          : demoView.current ? demoView.reason : t("a10.demo.notCurrent")}</span>
      <Link href="/andrea10" className="ml-auto min-h-9 rounded border border-border px-3 py-2 font-semibold no-underline">{t('bde.details')}</Link>
    </div>}
    <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
      <ControlPanel
        report={report} t={t} commission={commission} slippage={slippage}
        setCommission={setCommission} setSlippage={setSlippage} costsValid={costsValid}
        onSelect={openConfirm} busy={control.isPending} feedback={feedback}
        startBlocked={query.isError}
        roundTrip={Number.isFinite(c) ? c * 2 : null}
      />
      <Blockers report={report} t={t} />
    </div>
    {!embedded && <Scanner report={report} t={t} locale={locale} />}
    {!embedded && <Trades report={report} t={t} locale={locale} now={now} readFailed={query.isError} />}

    {pending && <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4" role="dialog" aria-modal="true" aria-labelledby="a10-confirm-title">
      <div className="panel w-full max-w-md p-5 fade-up">
        <h2 id="a10-confirm-title" className="display text-lg font-bold text-foreground">{t('a10.confirmTitle')}</h2>
        <div className="mt-3 flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t('a10.confirmTo')}:</span>
          <span className={`rounded border px-2 py-0.5 mono text-xs ${modeTone(pending)}`} data-testid="text-a10-confirm-mode">{t(`a10.mode.${pending}`)}</span>
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {pending === 'OFF' ? t('a10.demoOffHelp') : t('a10.demoHelp')}
        </p>
        {pending !== 'OFF' && <dl className="mt-3 grid grid-cols-2 gap-2 mono text-xs">
          <div className="rounded bg-secondary/60 p-2"><dt className="eyebrow">{t('a10.commission')}</dt><dd className="mt-1">{commission}</dd></div>
          <div className="rounded bg-secondary/60 p-2"><dt className="eyebrow">{t('a10.slippage')}</dt><dd className="mt-1">{slippage}</dd></div>
        </dl>}
        <label className="mt-4 flex items-start gap-2 text-xs text-foreground">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5 accent-[hsl(var(--primary))]" data-testid="checkbox-a10-ack" />
          {t('a10.confirmCheck')}
        </label>
        {feedback && !feedback.ok && <p className="mt-3 rounded border border-primary/40 bg-primary/10 p-2 text-xs text-primary" role="alert">{feedback.msg}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setPending(null)} className="rounded border border-border px-3 py-1.5 text-xs font-semibold text-foreground" data-testid="button-a10-cancel">{t('a10.cancel')}</button>
          <button type="button" onClick={submit} disabled={!ack || control.isPending || (pending !== 'OFF' && query.isError)} className="rounded bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground disabled:opacity-40" data-testid="button-a10-confirm">
            {control.isPending ? t('a10.sending') : t('a10.confirm')}
          </button>
        </div>
      </div>
    </div>}
  </div>;
}

export function Header({ report, t, locale, refreshError, fetching, now }: {
  report: Andrea10Report; t: TFn; locale: string; refreshError: boolean; fetching: boolean; now: number;
}) {
  const native = andrea10DemoView(report, now, refreshError);
  const phase = native.labelKey ? t(native.labelKey)
    : (native.openPositions ?? 0) > 0 ? t("cmp.stateActivePosition") : report.phase;
  const reason = refreshError ? t("a10.refreshError")
    : native.reason ?? (native.current || report.mode === "OFF" ? report.reason : t("a10.demo.notCurrent"));
  const last = fmtTime(report.lastCycleAt, locale);
  return <section className="panel overflow-hidden fade-up">
    <div className="flex flex-wrap items-start justify-between gap-4 p-5">
      <div className="min-w-0">
        <p className="eyebrow text-primary">{t('a10.eyebrow')}</p>
        <h1 className="display mt-1 text-3xl font-bold tracking-tight text-foreground">{t('a10.title')}</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">{t('a10.sub')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded border border-border px-2 py-1 mono text-[10px] text-muted-foreground" data-testid="text-a10-botid">{t('a10.identity')}: {report.botId}</span>
        <span className="rounded border border-border px-2 py-1 mono text-[10px] text-muted-foreground" data-testid="text-a10-live">{t('a10.liveOff')}</span>
        <span className={`rounded border px-2.5 py-1 mono text-xs font-medium ${modeTone(report.mode)}`} data-testid="status-a10-mode">{t(`a10.mode.${report.mode}`)}</span>
      </div>
    </div>
    <dl className="grid border-t border-border text-xs sm:grid-cols-3">
      <div className="border-b border-border p-4 sm:border-b-0 sm:border-r"><dt className="eyebrow">{t('a10.phase')}</dt><dd className="mt-1 mono text-foreground" data-testid="text-a10-phase">{phase}</dd></div>
      <div className="border-b border-border p-4 sm:border-b-0 sm:border-r"><dt className="eyebrow">{t('a10.reason')}</dt><dd className="mt-1 text-foreground" data-testid="text-a10-reason">{reason}</dd></div>
      <div className="p-4"><dt className="eyebrow">{t('a10.lastCycle')}</dt><dd className="mt-1 mono text-foreground" data-testid="text-a10-lastcycle">{last ?? <span className="text-muted-foreground">{t('a10.never')}</span>}</dd></div>
    </dl>
    <div className="flex flex-wrap items-center gap-3 border-t border-border bg-background/30 px-4 py-2 mono text-[10px] text-muted-foreground">
      <span className="flex items-center gap-1.5"><span className={`h-1.5 w-1.5 rounded-full ${fetching ? 'bg-primary' : 'bg-accent'}`} />{t('a10.poll')}</span>
      {refreshError && <span className="text-primary" role="status">{t('a10.refreshError')}</span>}
    </div>
  </section>;
}

export function DemoStats({ report, t, locale, now, readFailed = false }: {
  report: Andrea10Report; t: TFn; locale: string; now: number; readFailed?: boolean;
}) {
  const view = andrea10DemoView(report, now, readFailed);
  const a = report.nativeAccount;
  const accountCurrent = !readFailed && a?.status === "READY" &&
    isSourceCurrent(a.observedAt, now, { maxAgeMs: 30_000 });
  const money = (v: number | null | undefined, currency?: string | null) =>
    v == null ? <Na t={t} /> : `${fmtNum(v)}${currency ? ` ${currency}` : ""}`;
  return <section className="panel p-4" data-testid="andrea10-demo-summary">
    <h2 className="eyebrow">ANDREA10 · DEMO AXI · MT5</h2>
    <Andrea10DemoEvidence report={report} now={now} readFailed={readFailed} tx={t}
      date={at => fmtTime(at, locale) ?? t("a10.never")} />
    <div className="mt-3 grid gap-3 sm:grid-cols-3">
      <Metric label={t("a10.demo.confirmed")} value={view.openPositions ?? <Na t={t} />} testId="text-a10-native-open" />
      <Metric label={t("cmp.openPnl")} value={money(view.openProfit, view.currency)} testId="text-a10-native-profit" />
      <Metric label={t("cmp.riskAtStop")} value={money(view.stopRisk, view.currency)} testId="text-a10-native-risk" />
    </div>
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      <Metric label={t("cmp.accountBalance")} value={money(accountCurrent ? a.balance : null, a?.currency)} testId="text-a10-account-balance" />
      <Metric label={t("cmp.accountEquity")} value={money(accountCurrent ? a.equity : null, a?.currency)} testId="text-a10-account-equity" />
    </div>
    <InfoButton title={t("cmp.axiReadOnly")} testId="button-a10-detail-account-info">
      <p>{t("a10.accountInfo")}</p>
      <p>{t("capital.asOf")}: {fmtTime(a?.observedAt, locale) ?? t("a10.never")}</p>
    </InfoButton>
  </section>;
}

function Stats({ report, t }: { report: Andrea10Report; t: TFn }) {
  const np = report.netProfit;
  const npTone = np === null ? undefined : np > 0 ? 'text-positive' : np < 0 ? 'text-negative' : undefined;
  return <section className="fade-up delay-1">
    <div className="mb-2 flex items-baseline justify-between gap-3"><h2 className="eyebrow">{t('a10.stats')}</h2><p className="text-[11px] text-muted-foreground">{t('a10.nullNote')}</p></div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Metric label={t('a10.closedTrades')} value={report.closedTrades} testId="text-a10-closed" />
      <Metric label={t('a10.netProfit')} value={np === null ? <Na t={t} /> : fmtNum(np)} tone={npTone} testId="text-a10-netprofit" />
      <Metric label={t('a10.winRate')} value={report.winRate === null ? <Na t={t} /> : `${fmtNum(report.winRate, 1)}%`} testId="text-a10-winrate" />
    </div>
    <div className="mt-3 grid gap-3 md:grid-cols-2">
      <div className="panel p-4"><p className="eyebrow">{t('a10.strategy')}</p><p className="mt-1.5 text-xs leading-relaxed text-foreground" data-testid="text-a10-strategy">{report.strategy}</p></div>
      <div className="panel p-4"><p className="eyebrow">{t('a10.validation')}</p><p className="mt-1.5 text-xs leading-relaxed text-foreground" data-testid="text-a10-validation">{report.validation}</p></div>
      {report.berto11Learning && <div className="panel p-4" data-testid="panel-a10-berto11-learning">
        <p className="eyebrow">{t('a10.berto11Learning')}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-foreground">
          {t(`a10.learnPhase.${report.berto11Learning.phase}`)} · {t('a10.learnedSize')} ×{fmtNum(report.berto11Learning.riskMultiplier, 2)}
          {" · "}{report.berto11Learning.observations} {t('a10.learnedOutcomes')}
          {" · "}{report.berto11Learning.excluded} {t('a10.learnedExcluded')}
        </p>
      </div>}
    </div>
  </section>;
}

export function ControlPanel(p: {
  report: Andrea10Report; t: TFn; commission: string; slippage: string; setCommission: (v: string) => void; setSlippage: (v: string) => void;
  costsValid: boolean; onSelect: (m: Mode) => void; busy: boolean; feedback: { ok: boolean; msg: string } | null; roundTrip: number | null;
  startBlocked?: boolean;
}) {
  const { report, t } = p;
  const btn = (m: Mode, disabled: boolean) => {
    const active = report.mode === m;
    return <button type="button" disabled={disabled || active || p.busy || (m !== 'OFF' && p.startBlocked)} onClick={() => p.onSelect(m)}
      className={`rounded px-3 py-1.5 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-40 ${active ? 'border border-border text-muted-foreground' : 'bg-primary text-primary-foreground hover:brightness-110'}`}
      data-testid={`button-a10-mode-${m.toLowerCase()}`}>{active ? t('a10.current') : t(`a10.action.${m}`)}</button>;
  };
  const row = 'flex flex-col gap-3 border-b border-border p-4 last:border-b-0';
  return <section className="panel fade-up delay-2">
    <h2 className="border-b border-border px-4 py-3 eyebrow">{t('a10.control')}</h2>
    <fieldset className={row} aria-describedby="a10-costs-help">
      <legend className="px-4 pt-3 text-xs font-semibold">{t('a10.costsTitle')}</legend>
      <p id="a10-costs-help" className="text-xs leading-relaxed text-primary">{t('a10.initialCosts')}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('a10.sharedCosts')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-xs"><span className="eyebrow">{t('a10.commission')}</span>
          <input id="a10-commission" type="number" inputMode="decimal" min={0} max={100} step="any" required value={p.commission} onChange={(e) => p.setCommission(e.target.value)} className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-sm text-foreground" data-testid="input-a10-commission" />
          <span className="mt-1 block text-[11px] text-muted-foreground">{t('a10.commissionHelp')}</span>
        </label>
        <label className="text-xs"><span className="eyebrow">{t('a10.slippage')}</span>
          <input id="a10-slippage" type="number" inputMode="decimal" min={0} max={100} step="any" required value={p.slippage} onChange={(e) => p.setSlippage(e.target.value)} className="mt-1 w-full rounded border border-input bg-background px-2 py-1.5 mono text-sm text-foreground" data-testid="input-a10-slippage" />
          <span className="mt-1 block text-[11px] text-muted-foreground">{t('a10.slippageHelp')}</span>
        </label>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="text-muted-foreground">{t('a10.roundTrip')}: <span className="mono text-foreground" data-testid="text-a10-roundtrip">{p.roundTrip === null ? t('a10.unavailable') : fmtNum(p.roundTrip, 4)}</span></span>
        {!p.costsValid && <span className="text-primary">{t('a10.costsInvalid')}</span>}
      </div>
    </fieldset>
    <div className={row}>
      <div className="flex items-center justify-between gap-3"><span className="mono text-sm text-foreground">{t('a10.offTitle')}</span>{btn('OFF', false)}</div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('a10.offHelp')}</p>
    </div>
    <div className={row}>
      <div className="flex items-center justify-between gap-3"><span className="mono text-sm text-primary">{t('a10.demoTitle')}</span>{btn('DEMO', !report.demoAllowed)}</div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('a10.demoHelp')}</p>
      {!p.costsValid && report.demoAllowed && <p className="text-xs text-primary">{t('a10.costsRequired')}</p>}
      {!report.demoAllowed && <p className="rounded border border-primary/30 bg-primary/5 p-2 text-[11px] text-primary" data-testid="text-a10-demo-blocked">{t('a10.demoBlocked')}</p>}
    </div>
    {p.feedback && <p role="status" className={`m-4 mt-0 rounded border p-2 text-xs ${p.feedback.ok ? 'border-accent/40 bg-accent/10 text-accent' : 'border-primary/40 bg-primary/10 text-primary'}`} data-testid="text-a10-feedback">{p.feedback.msg}</p>}
  </section>;
}

function Blockers({ report, t }: { report: Andrea10Report; t: TFn }) {
  return <section className="panel fade-up delay-2">
    <h2 className="flex items-center justify-between border-b border-border px-4 py-3 eyebrow">{t('a10.blockers')}<span className="mono">{report.blockers.length}</span></h2>
    {report.blockers.length === 0
      ? <p className="p-4 text-xs text-muted-foreground">{t('a10.noBlockers')}</p>
      : <ol className="divide-y divide-border">{report.blockers.map((b, i) => <li key={i} className="flex gap-3 px-4 py-2.5 text-xs" data-testid={`text-a10-blocker-${i}`}>
          <span className="mono text-primary">{String(i + 1).padStart(2, '0')}</span><span className="text-foreground">{b}</span>
        </li>)}</ol>}
  </section>;
}

const th = 'px-3 py-2 text-left eyebrow font-normal whitespace-nowrap';
const td = 'px-3 py-2 whitespace-nowrap mono tabular-nums';

function Scanner({ report, t, locale }: { report: Andrea10Report; t: TFn; locale: string }) {
  const v = (n: number | null | undefined) => fmtNum(n, 5) ?? <Na t={t} />;
  return <section className="panel overflow-hidden fade-up delay-3">
    <h2 className="flex items-center justify-between border-b border-border px-4 py-3 eyebrow">{t('a10.scanner')}<span className="mono">{report.signals.length}</span></h2>
    {report.signals.length === 0 ? <p className="p-4 text-xs text-muted-foreground">{t('a10.noSignals')}</p> :
      <div className="overflow-x-auto"><table className="w-full text-xs">
        <thead className="bg-background/40"><tr>{['symbol', 'status', 'side', 'entry', 'stop', 'target', 'volume', 'at', 'reason'].map((k) => <th key={k} className={th}>{t(`a10.col.${k}` as Parameters<TFn>[0])}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">{report.signals.map((s, i) => <tr key={`${s.symbol}-${i}`} data-testid={`row-a10-signal-${i}`}>
          <td className={`${td} font-medium text-foreground`}>{s.symbol}</td>
          <td className={td}>{s.status}</td>
          <td className={td}>{s.side ?? <Na t={t} />}</td>
          <td className={td}>{v(s.entry)}</td><td className={td}>{v(s.stop)}</td><td className={td}>{v(s.target)}</td><td className={td}>{v(s.volume)}</td>
          <td className={td}>{fmtTime(s.signalAt, locale) ?? <Na t={t} />}</td>
          <td className="min-w-[16rem] px-3 py-2 text-muted-foreground">{s.reason}</td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}

function Trades({ report, t, locale, now, readFailed }: {
  report: Andrea10Report; t: TFn; locale: string; now: number; readFailed: boolean;
}) {
  const view = andrea10DemoView(report, now, readFailed);
  return <section className="panel overflow-hidden fade-up delay-3">
    <h2 className="flex items-center justify-between border-b border-border px-4 py-3 eyebrow">{t('a10.history')}<span className="mono">{report.trades.length}</span></h2>
    {report.trades.length === 0 ? <p className="p-4 text-xs text-muted-foreground">{t('a10.noTrades')}</p> :
      <div className="overflow-x-auto"><table className="w-full text-xs">
        <thead className="bg-background/40"><tr>{['opened', 'closed', 'mode', 'symbol', 'side', 'status', 'entry', 'stop', 'target', 'volume', 'net'].map((k) => <th key={k} className={th}>{t(`a10.col.${k}` as Parameters<TFn>[0])}</th>)}</tr></thead>
        <tbody className="divide-y divide-border">{report.trades.map((tr) => {
          const n = tr.netProfit;
          return <tr key={tr.id} data-testid={`row-a10-trade-${tr.id}`}>
            <td className={td}>{fmtTime(tr.openedAt, locale)}</td>
            <td className={td}>{fmtTime(tr.closedAt, locale) ?? <Na t={t} />}</td>
            <td className={td}><span className={`rounded border px-1.5 py-0.5 text-[10px] ${modeTone(tr.mode)}`}>{tr.mode}</span></td>
            <td className={`${td} font-medium text-foreground`}>{tr.symbol}</td>
            <td className={td}>{tr.side}</td><td className={td} title={tr.status}>{
              tr.mode !== "DEMO" ? tr.status :
                view.positions?.some(p => p.id === tr.id) ? t("a10.demo.confirmedOpen") :
                tr.status === "UNCERTAIN" ? t("a10.demo.uncertain") :
                tr.status === "SUBMITTING" ? t("a10.demo.submitting") :
                tr.status === "OPEN" && !view.positions?.some(p => p.id === tr.id)
                  ? t("a10.demo.recordedOpen") : tr.status}</td>
            <td className={td}>{fmtNum(tr.entry, 5)}</td><td className={td}>{fmtNum(tr.stop, 5)}</td><td className={td}>{fmtNum(tr.target, 5)}</td><td className={td}>{fmtNum(tr.volume, 2)}</td>
            <td className={`${td} ${n === null || n === undefined ? '' : n > 0 ? 'text-positive' : n < 0 ? 'text-negative' : ''}`}>{n === null || n === undefined ? <Na t={t} /> : fmtNum(n)}</td>
          </tr>;
        })}</tbody>
      </table></div>}
  </section>;
}
