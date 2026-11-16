import { useUser } from '@clerk/react';
import { Link } from 'wouter';
import { FlaskConical, LockKeyhole, RefreshCw } from 'lucide-react';
import { getGetBertoDemoExecutionQueryKey, useGetBertoDemoExecution, useGetMt5OutboundDeviceStatus } from '@workspace/api-client-react';
import { BertoDemoExecutionPanel } from '@/components/berto-demo-execution-panel';
import { BertoSessionReviewPanel } from '@/components/berto-session-review-panel';
import { BertoMt4ConnectionPanel } from '@/components/berto-mt4-connection-panel';
import { BertoOperationalPanel } from '@/components/berto-operational-panel';
import { Badge, PageHeader, SectionLabel } from '@/components/common';
import { InfoButton } from '@/components/info-button';
import { Mt5ExecutionSelector, isDeviceOnline, useDeviceLabel } from '@/components/mt5-execution-selector';
import { useI18n } from '@/lib/i18n';

type Tone = 'positive' | 'amber' | 'negative' | 'neutral';
const FRESH_MS = 120_000;

function NativeStatusPanel() {
  const { t, locale } = useI18n();
  const { user } = useUser();
  const labelOf = useDeviceLabel();
  const devices = useGetMt5OutboundDeviceStatus({
    query: { queryKey: ['mt5-outbound-device-status', user?.id], enabled: !!user?.id, refetchInterval: 5_000, staleTime: 0 },
  });
  const exec = useGetBertoDemoExecution({ query: { queryKey: [...getGetBertoDemoExecutionQueryKey(), user?.id], enabled: !!user?.id, refetchInterval: 5000, retry: false } });
  const list = devices.data?.devices ?? [];
  const selected = list.find((d) => d.deviceId === (devices.data?.selectedDeviceId ?? null));
  const s = exec.data;
  const loading = devices.isLoading || exec.isLoading;
  const failed = devices.isError || exec.isError;
  const lastMs = s?.lastCycleAt ? Date.parse(s.lastCycleAt) : NaN;
  const hasSync = Number.isFinite(lastMs);
  const fresh = hasSync && Date.now() - lastMs < FRESH_MS;
  const phase = (s?.phase ?? '').toUpperCase();

  let label = t('axi.sLoading'); let tone: Tone = 'neutral';
  if (failed) { label = t('axi.statusError'); tone = 'negative'; }
  else if (!loading) {
    if (list.length === 0) { label = t('axi.sNoDevice'); tone = 'amber'; }
    else if (!selected) { label = t('axi.sNoSel'); tone = 'amber'; }
    else if (!isDeviceOnline(selected)) { label = t('axi.sOffline'); tone = 'amber'; }
    else if (s) {
      const idle = phase === 'NOT_STARTED' || phase === 'PAUSED';
      if (s.error || phase.includes('ERROR') || phase.includes('UNCERTAIN')) { label = t('axi.sError'); tone = 'negative'; }
      else if (phase.includes('PAUSING')) { label = t('axi.sPausing'); tone = 'amber'; }
      else if (phase.includes('RECONCIL')) { label = t('axi.sReconciling'); tone = 'amber'; }
      else if (idle && !s.enabled) { label = t('axi.sIdle'); tone = 'neutral'; }
      else if (!s.enabled) { label = t('axi.sDisabled'); tone = 'neutral'; }
      else if (phase.includes('WAIT')) { label = t('axi.sWaiting'); tone = 'amber'; }
      else if (phase === 'MONITORING') { label = fresh ? t('axi.sActive') : t('axi.sStale'); tone = fresh ? 'positive' : 'amber'; }
      else { label = t('axi.sUnknown'); tone = 'amber'; }
    }
  }
  const loc = locale === 'en' ? 'en-GB' : 'it-IT';
  const syncText = hasSync ? new Intl.DateTimeFormat(loc, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(lastMs)) : '—';

  return <section className="my-5 panel p-5 md:p-6" aria-labelledby="axi-status-title" data-testid="panel-axi-native-status">
     <SectionLabel aside={<span className="flex items-center gap-2"><Badge tone="teal">{t("cmp.native")}</Badge><Badge tone="neutral">BERTO 1 · MT5</Badge><InfoButton title={t('axi.infoTitle')} testId="button-info-axi-status"><p>{t('axi.info')}</p><p>{t('axi.pcInfo')}</p></InfoButton></span>}><span id="axi-status-title">{t('axi.statusTitle')}</span></SectionLabel>
    {loading && <div className="skeleton mt-4 h-16" aria-busy="true" />}
    {failed && <div className="mt-4 rounded-md border border-destructive/40 bg-destructive/10 p-3" role="alert" data-testid="status-axi-error">
      <p className="text-xs text-foreground">{t('axi.statusError')}</p>
    </div>}
    {!loading && !failed && <div className="mt-4 rounded-md border border-border bg-secondary/25 p-3" aria-live="polite" data-testid="status-axi-native">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge tone={tone}>{label}</Badge>
        {s && <Badge tone={fresh ? 'positive' : 'neutral'}>{hasSync ? t(fresh ? 'axi.fresh' : 'axi.stale') : t('axi.noSync')}</Badge>}
      </div>
      <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
        <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t('axi.pc')}</dt><dd className="mono text-right text-foreground" data-testid="text-axi-pc">{selected ? labelOf(selected) : '—'}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{t('axi.sync')}</dt><dd className="mono text-foreground" data-testid="text-axi-sync">{syncText}</dd></div>
      </dl>
      {list.length === 0 && <div className="mt-2"><InfoButton title={t('axi.sNoDevice')} testId="button-info-axi-no-device"><p>{t('axi.noDeviceHelp')}</p></InfoButton></div>}
    </div>}
    <button type="button" disabled={loading}
      onClick={() => { void devices.refetch(); void exec.refetch(); }}
      aria-busy={loading}
      className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-4 text-xs font-semibold text-foreground disabled:opacity-40"
      data-testid="button-axi-check-connection">
      <RefreshCw size={13} className={loading ? "animate-spin" : ""} aria-hidden="true" />
      {loading ? t('axi.checking') : t('axi.check')}
    </button>
    {devices.data && list.length > 0 && <div className="mt-5 border-t border-border pt-5">
      <Mt5ExecutionSelector devices={list} selectedDeviceId={devices.data.selectedDeviceId ?? null} onSaved={() => { void devices.refetch(); void exec.refetch(); }} />
    </div>}
  </section>;
}

export function AxiDemoPage() {
  const { t } = useI18n();
  return <div className="content-wrap" data-testid="page-axi-demo">
    <PageHeader eyebrow={t('axi.eyebrow')} title={t('axi.title')} subtitle={t('axi.sub')}
      action={<Link href="/laboratory" className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground no-underline hover:border-primary/50" data-testid="link-axi-to-laboratory"><FlaskConical size={14} />{t('axi.linkLab')}</Link>} />
    <section className="my-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 p-4" data-testid="panel-axi-account-mode">
      <span className="text-sm font-semibold">{t('axi.modeTitle')}</span>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border border-border p-1" role="group" aria-label={t('axi.modeTitle')}>
          <button type="button" aria-pressed="true" data-testid="button-axi-mode-demo" className="min-h-11 rounded px-4 text-xs font-semibold bg-primary text-primary-foreground">DEMO</button>
          <button type="button" disabled aria-pressed="false" title={t('axi.liveLocked')} aria-label={t('axi.liveLocked')} data-testid="button-axi-mode-live" className="inline-flex min-h-11 items-center gap-2 rounded px-4 text-xs font-semibold text-muted-foreground opacity-60"><LockKeyhole size={14} aria-hidden="true" />LIVE</button>
        </div>
        <InfoButton title={t('axi.modeTitle')} testId="button-info-axi-mode"><p>{t('axi.modeInfo')}</p><p>{t('axi.liveRequirements')}</p></InfoButton>
      </div>
    </section>
    <NativeStatusPanel />
    <BertoMt4ConnectionPanel />
    <BertoDemoExecutionPanel />
    <BertoSessionReviewPanel />
    <BertoOperationalPanel />
  </div>;
}
