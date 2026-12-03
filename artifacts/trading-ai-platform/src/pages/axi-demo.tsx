import { useUser } from '@clerk/react';
import { useState } from 'react';
import { Link } from 'wouter';
import { AlertCircle, CheckCircle2, FlaskConical, LockKeyhole, RefreshCw } from 'lucide-react';
import { useGetMt5OutboundDeviceStatus } from '@workspace/api-client-react';
import { BertoDemoExecutionPanel } from '@/components/berto-demo-execution-panel';
import { BotOperationsPanel } from '@/components/bot-operations-panel';
import { BertoSessionReviewPanel } from '@/components/berto-session-review-panel';
import { BertoMt4ConnectionPanel } from '@/components/berto-mt4-connection-panel';
import { BertoOperationalPanel } from '@/components/berto-operational-panel';
import { BertoVariantsPanel } from '@/components/berto-variants-panel';
import { Andrea10DemoControls } from '@/components/andrea10-demo-controls';
import { Badge, PageHeader, SectionLabel } from '@/components/common';
import { InfoButton } from '@/components/info-button';
import { Mt5ExecutionSelector, isDeviceOnline, useDeviceLabel } from '@/components/mt5-execution-selector';
import { Mt5ReadVerification } from '@/components/mt5-read-verification';
import { useObservationClock } from '@/hooks/use-observation-clock';
import { useI18n } from '@/lib/i18n';

type Tone = 'positive' | 'amber' | 'negative' | 'neutral';

function useMasterStatus() {
  const { user } = useUser();
  return useGetMt5OutboundDeviceStatus({
    query: { queryKey: ['mt5-outbound-device-status', user?.id], enabled: !!user?.id, refetchInterval: 5_000, staleTime: 0, retry: false },
  });
}

function Step({ n, title, children }: { n: string; title: string; children?: React.ReactNode }) {
  return <div className="flex items-center gap-3">
    <span className="mono flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary/50 text-[11px] text-primary" aria-hidden="true">{n}</span>
    <h2 className="display text-base font-semibold text-foreground">{title}</h2>
    {children && <span className="ml-auto flex items-center gap-2">{children}</span>}
  </div>;
}

function MasterAndVerification() {
  const { t, locale } = useI18n();
  const labelOf = useDeviceLabel();
  const now = useObservationClock();
  const status = useMasterStatus();
  const [presenceFeedback, setPresenceFeedback] = useState<
    { kind: 'checking' } | { kind: 'success' | 'warning'; checkedAt: number; lastSeenAt?: string | null; pcName?: string } | { kind: 'error' }
  >();
  const failed = status.isError;
  const data = failed ? undefined : status.data;
  const list = data?.devices ?? [];
  const selected = list.find((d) => d.deviceId === (data?.selectedDeviceId ?? null));
  const loading = status.isLoading;
  const online = !!selected && isDeviceOnline(selected, now);
  const seenMs = selected?.lastSeenAt ? Date.parse(selected.lastSeenAt) : NaN;
  const loc = locale === 'en' ? 'en-GB' : 'it-IT';
  const ago = Number.isFinite(seenMs) ? Math.max(0, Math.round((now - seenMs) / 1000)) : null;
  const verifyPresence = async () => {
    setPresenceFeedback({ kind: 'checking' });
    try {
      const result = await status.refetch();
      if (result.isError) throw result.error;
      const freshList = result.data?.devices ?? [];
      const freshSelected = freshList.find((device) => device.deviceId === result.data?.selectedDeviceId);
      const freshOnline = !!freshSelected && isDeviceOnline(freshSelected, Date.now());
      setPresenceFeedback({
        kind: freshOnline ? 'success' : 'warning',
        checkedAt: Date.now(),
        lastSeenAt: freshSelected?.lastSeenAt,
        pcName: freshSelected?.displayName?.trim() || undefined,
      });
    } catch {
      setPresenceFeedback({ kind: 'error' });
    }
  };

  let label = t('axiConsole.masterLoading'); let tone: Tone = 'neutral';
  if (failed) { label = t('axiConsole.masterError'); tone = 'negative'; }
  else if (!loading) {
    if (list.length === 0) { label = t('axiConsole.masterNoDevice'); tone = 'amber'; }
    else if (!selected) { label = t('axiConsole.masterNone'); tone = 'amber'; }
    else if (!online) { label = t('axiConsole.masterOffline'); tone = 'amber'; }
    else { label = t('axiConsole.masterOnline'); tone = 'positive'; }
  }

  return <>
    <section className="panel my-5 p-4 md:p-5" aria-labelledby="axi-master-title" data-testid="panel-axi-master">
      <Step n="1" title={t('axiConsole.masterTitle')}>
        <InfoButton title={t('axiConsole.masterTitle')} testId="button-info-axi-master"><p>{t('axiConsole.masterInfo')}</p><p>{t('axiConsole.masterScope')}</p></InfoButton>
      </Step>
      <span id="axi-master-title" className="sr-only">{t('axiConsole.masterTitle')}</span>
      {loading && <div className="skeleton mt-4 h-14" aria-busy="true" />}
      {failed && <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3" role="alert" data-testid="status-axi-master-error">
        <p className="text-xs text-foreground">{t('axiConsole.masterError')}</p>
        <button type="button" onClick={() => void status.refetch()} className="min-h-11 rounded-md border border-border px-4 text-xs font-semibold" data-testid="button-axi-master-retry">{t('axiConsole.retry')}</button>
      </div>}
      {!loading && !failed && <div className="mt-4 grid gap-3 rounded-md border border-border bg-secondary/25 p-3 sm:grid-cols-[1fr_auto]" aria-live="polite" data-testid="status-axi-master">
        <div className="min-w-0">
          <p className="eyebrow">{t('axiConsole.masterCurrent')}</p>
          <p className="mono mt-1 truncate text-sm text-foreground" data-testid="text-axi-master-pc">{selected ? labelOf(selected) : '—'}</p>
          <p className="mt-1 text-[11px] text-muted-foreground" data-testid="text-axi-master-seen">
            {t('axiConsole.lastSeen')}: {Number.isFinite(seenMs) ? `${new Intl.DateTimeFormat(loc, { timeStyle: 'medium' }).format(new Date(seenMs))} (${ago}s)` : '—'}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2 sm:justify-end">
          <Badge tone={tone}>{label}</Badge>
        </div>
        {list.length === 0 && <p className="text-xs text-muted-foreground sm:col-span-2">{t('axiConsole.noDeviceHelp')}</p>}
      </div>}
      {data && list.length > 0 && <details className="mt-3 rounded-md border border-border p-3" data-testid="details-axi-master-change">
        <summary className="min-h-11 cursor-pointer content-center text-xs font-semibold text-foreground">{t('axiConsole.masterChange')}</summary>
        <div className="mt-3">
          <Mt5ExecutionSelector devices={list} selectedDeviceId={data.selectedDeviceId ?? null} onSaved={() => { void status.refetch(); }} />
        </div>
      </details>}
      <p className="mt-3 text-[11px] text-muted-foreground">{t('axiConsole.masterScopeShort')}</p>
    </section>

    <section className="panel my-5 p-4 md:p-5" aria-labelledby="axi-verify-title" data-testid="section-axi-verification">
      <Step n="2" title={t('axiConsole.verifyTitle')}>
        <InfoButton title={t('axiConsole.verifyTitle')} testId="button-info-axi-verify"><p>{t('axiConsole.verifyInfo')}</p><p>{t('axiConsole.heartbeatNotPrice')}</p></InfoButton>
      </Step>
      <span id="axi-verify-title" className="sr-only">{t('axiConsole.verifyTitle')}</span>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" disabled={status.isFetching} aria-busy={status.isFetching} onClick={() => void verifyPresence()}
          className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-4 text-xs font-semibold text-foreground disabled:opacity-40" data-testid="button-axi-check-connection">
          <RefreshCw size={13} className={status.isFetching ? 'animate-spin' : ''} aria-hidden="true" />
          {presenceFeedback?.kind === 'checking' || status.isFetching ? t('axiConsole.presenceChecking') : t('axiConsole.checkPresence')}
        </button>
        <span className="text-[11px] text-muted-foreground">{t('axiConsole.checkPresenceHint')}</span>
      </div>
      {presenceFeedback && presenceFeedback.kind !== 'checking' && <div
        className={`mt-3 flex items-start gap-2 rounded-md border p-3 text-xs ${
          presenceFeedback.kind === 'success' ? 'border-emerald-500/40 bg-emerald-500/10 text-foreground'
            : presenceFeedback.kind === 'warning' ? 'border-amber-500/40 bg-amber-500/10 text-foreground'
              : 'border-destructive/40 bg-destructive/10 text-foreground'
        }`}
        role={presenceFeedback.kind === 'error' ? 'alert' : 'status'}
        aria-live="polite"
        data-testid="status-axi-presence-feedback"
      >
        {presenceFeedback.kind === 'success' ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-500" aria-hidden="true" />
          : presenceFeedback.kind === 'warning' ? <AlertCircle size={16} className="mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />
            : <AlertCircle size={16} className="mt-0.5 shrink-0 text-destructive" aria-hidden="true" />}
        <div>
          <p className="font-semibold">
            {presenceFeedback.kind === 'success' ? t('axiConsole.presenceVerified')
              : presenceFeedback.kind === 'warning' ? t('axiConsole.presenceNotVerified')
                : t('axiConsole.presenceFailed')}
          </p>
          {presenceFeedback.kind !== 'error' && <p className="mt-1 text-muted-foreground">
            {presenceFeedback.pcName ? `${presenceFeedback.pcName} · ` : ''}
            {presenceFeedback.lastSeenAt
              ? `${t('axiConsole.lastSeen')}: ${new Intl.DateTimeFormat(loc, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(presenceFeedback.lastSeenAt))}`
              : `${t('axiConsole.presenceCheckedAt')} ${new Intl.DateTimeFormat(loc, { timeStyle: 'medium' }).format(new Date(presenceFeedback.checkedAt))}`}
          </p>}
          <p className="mt-1 text-muted-foreground">{t('axiConsole.checkPresenceHint')}</p>
        </div>
      </div>}
      <div className="mt-3 grid min-w-0 items-start gap-4 xl:grid-cols-2" data-testid="axi-unified-terminal-checks">
        <div className="min-w-0" data-testid="axi-terminal-mt5">
          <p className="mono text-xs font-semibold text-foreground">AXI DEMO · MT5</p>
          <Mt5ReadVerification key={selected?.deviceId ?? 'unselected'} selectedDeviceId={failed ? null : selected?.deviceId} terminal={failed ? undefined : selected?.terminal} compact />
        </div>
        <div id="axi-mt4-verification" className="min-w-0 scroll-mt-6" data-testid="axi-terminal-mt4">
          <p className="mono text-xs font-semibold text-foreground">AXI DEMO · MT4</p>
          <BertoMt4ConnectionPanel nativeOnly />
        </div>
      </div>
    </section>
  </>;
}

function BotGroup({ name, broker, children, testId }: { name: string; broker: string; children: React.ReactNode; testId: string }) {
  return <div className="border-t border-border pt-4" data-testid={testId}>
    <div className="mb-2 flex flex-wrap items-center gap-2">
      <span className="mono text-xs font-semibold text-foreground">{name}</span>
      <Badge tone="teal">DEMO</Badge>
      <Badge tone="neutral">{broker}</Badge>
    </div>
    {children}
  </div>;
}

const NATIVE_BOT_TABS = [
  { id: 'berto1', label: 'BERTO 1 · MT5' },
  { id: 'variants', label: 'BERTO 2 / 3 · MT5' },
  { id: 'andrea10', label: 'ANDREA10 · MT5' },
  { id: 'berto10', label: 'BERTO 10 · MT4' },
  { id: 'berto11', label: 'BERTO 11 · MT4' },
] as const;

function NativeBotCommands() {
  const { t } = useI18n();
  const { user } = useUser();
  const [tab, setTab] = useState<typeof NATIVE_BOT_TABS[number]['id']>('berto1');
  return <>
    <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5" role="group" aria-label={t('axiConsole.chooseBot')}>
      {NATIVE_BOT_TABS.map(item => <button type="button" key={item.id} aria-pressed={item.id === tab}
        aria-controls="axi-native-command-panel" onClick={() => setTab(item.id)}
        className={`min-h-11 rounded-md border px-3 py-2 text-xs font-semibold transition-colors ${item.id === tab ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:border-primary/50'}`}
        data-testid={`button-axi-bot-${item.id}`}>{item.label}</button>)}
    </div>
    <div id="axi-native-command-panel" key={`${user?.id}:${tab}`}>
      {tab === 'berto1' && <BotGroup name="BERTO 1" broker="MT5" testId="group-axi-berto1"><BertoDemoExecutionPanel /></BotGroup>}
      {tab === 'variants' && <BotGroup name="BERTO 2 · BERTO 3" broker="MT5" testId="group-axi-berto-variants"><BertoVariantsPanel commandsOnly /></BotGroup>}
      {tab === 'andrea10' && <BotGroup name="ANDREA10" broker="MT5" testId="group-axi-andrea10"><Andrea10DemoControls /></BotGroup>}
      {tab === 'berto10' && <BotGroup name="BERTO 10" broker="MT4" testId="group-axi-berto10">
        <p className="mb-2 rounded-md border border-primary/40 bg-primary/10 p-3 text-xs text-foreground" data-testid="text-axi-berto10-mt4-note">{t('axiConsole.berto10Mt4')}</p>
        <a href="#axi-mt4-verification" className="inline-flex min-h-11 items-center rounded-md border border-border px-4 py-2 text-xs font-semibold no-underline">{t('axiConsole.toMt4Check')}</a>
      </BotGroup>}
      {tab === 'berto11' && <BotGroup name="BERTO 11" broker="MT4" testId="group-axi-berto11">
        <p className="mb-2 rounded-md border border-primary/40 bg-primary/10 p-3 text-xs text-foreground">{t('axiConsole.berto11Mt4')}</p>
        <p role="status" className="mb-3 text-xs text-muted-foreground" data-testid="status-axi-berto11-native">{t('axiConsole.berto11Unverified')}</p>
        <a href="#axi-mt4-verification" className="inline-flex min-h-11 items-center rounded-md border border-border px-4 py-2 text-xs font-semibold no-underline">{t('axiConsole.toMt4Check')}</a>
      </BotGroup>}
    </div>
  </>;
}

function MasterOperations() {
  const labelOf = useDeviceLabel();
  const status = useMasterStatus();
  const data = status.isError ? undefined : status.data;
  const selected = data?.devices.find((d) => d.deviceId === (data.selectedDeviceId ?? null));
  return <BotOperationsPanel channel="DEMO" deviceId={selected?.deviceId ?? null} deviceLabel={selected ? labelOf(selected) : undefined} />;
}

export function AxiDemoPage() {
  const { t } = useI18n();
  return <div className="content-wrap" data-testid="page-axi-demo">
    <PageHeader eyebrow={t('axi.eyebrow')} title={t('axi.title')} subtitle={t('axiConsole.subtitle')}
      action={<Link href="/laboratory" className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground no-underline hover:border-primary/50" data-testid="link-axi-to-laboratory"><FlaskConical size={14} />{t('axiConsole.paperElsewhere')}</Link>} />

    <section className="my-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 p-4" data-testid="panel-axi-account-mode">
      <div className="min-w-0">
        <p className="text-sm font-semibold">{t('axi.modeTitle')}</p>
        <p className="text-[11px] text-muted-foreground">{t('axiConsole.realOrdersOnly')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border border-border p-1" role="group" aria-label={t('axi.modeTitle')}>
          <button type="button" aria-pressed="true" data-testid="button-axi-mode-demo" className="min-h-11 rounded bg-primary px-4 text-xs font-semibold text-primary-foreground">DEMO</button>
          <button type="button" disabled aria-pressed="false" title={t('axi.liveLocked')} aria-label={t('axi.liveLocked')} data-testid="button-axi-mode-live" className="inline-flex min-h-11 items-center gap-2 rounded px-4 text-xs font-semibold text-muted-foreground opacity-60"><LockKeyhole size={14} aria-hidden="true" />LIVE</button>
        </div>
        <InfoButton title={t('axi.modeTitle')} testId="button-info-axi-mode"><p>{t('axi.modeInfo')}</p><p>{t('axi.liveRequirements')}</p><p>{t('axiConsole.paperExcluded')}</p></InfoButton>
      </div>
    </section>

    <MasterAndVerification />

    <section className="panel my-5 p-4 md:p-5" aria-labelledby="axi-bots-title" data-testid="section-axi-native-bots">
      <Step n="3" title={t('axiConsole.botsTitle')}>
        <InfoButton title={t('axiConsole.botsTitle')} testId="button-info-axi-bots"><p>{t('axiConsole.botsInfo')}</p><p>{t('axiConsole.berto11Paper')}</p></InfoButton>
      </Step>
      <span id="axi-bots-title" className="sr-only">{t('axiConsole.botsTitle')}</span>
      <p className="mb-4 mt-2 text-xs text-muted-foreground">{t('axiConsole.botsLead')}</p>
      <MasterOperations />
      <details className="mt-4 rounded-md border border-border p-3" data-testid="details-axi-advanced-bots">
        <summary className="min-h-11 cursor-pointer content-center text-xs font-semibold text-foreground">{t('ops.advanced')}</summary>
        <div className="mt-3"><NativeBotCommands /></div>
      </details>
    </section>

    <details className="panel my-5 p-4 md:p-5" data-testid="details-axi-review">
      <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-foreground">{t('axiConsole.reviewTitle')}</summary>
      <BertoSessionReviewPanel />
    </details>
    <details className="panel my-5 p-4 md:p-5" data-testid="details-axi-settings">
      <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold text-foreground">{t('axiConsole.settingsTitle')}</summary>
      <BertoOperationalPanel />
    </details>
    <SectionLabel><span className="text-[11px] text-muted-foreground">{t('axiConsole.footer')}</span></SectionLabel>
  </div>;
}
