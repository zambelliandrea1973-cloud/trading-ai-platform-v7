import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import { useGetMt5ReadVerification, useVerifyMt5Reads } from '@workspace/api-client-react';
import { RefreshCw } from 'lucide-react';
import { Badge, Notice } from '@/components/common';
import { useI18n } from '@/lib/i18n';
import { isBridgeEvidenceFresh, nativeReadEvidence } from '@/lib/bridge-evidence';
import { NativeReadVerificationCard } from './native-read-verification-card';

export function Mt5ReadVerification({ selectedDeviceId, terminal, compact = false }: {
  selectedDeviceId?: string | null;
  terminal?: { status: string; checkedAt?: string | null };
  compact?: boolean;
}) {
  const { user } = useUser();
  const { t } = useI18n();
  const client = useQueryClient();
  const owner = useRef(user?.id);
  owner.current = user?.id;
  const queryKey = ['mt5-native-read-verification', user?.id, selectedDeviceId ?? 'unselected'];
  const query = useGetMt5ReadVerification({
    query: { queryKey, enabled: !!user?.id, staleTime: 0, refetchInterval: 10_000, retry: false },
  });
  const mutation = useVerifyMt5Reads();
  const [error, setError] = useState('');
  const [checkCompleted, setCheckCompleted] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { setError(''); setCheckCompleted(false); mutation.reset(); }, [user?.id]);
  useEffect(() => {
    if (!checkCompleted) return;
    const timer = window.setTimeout(() => setCheckCompleted(false), 5_000);
    return () => window.clearTimeout(timer);
  }, [checkCompleted]);

  async function verify() {
    const requestedOwner = user?.id;
    setError('');
    setCheckCompleted(false);
    try {
      const result = await mutation.mutateAsync();
      await client.cancelQueries({ queryKey });
      if (owner.current === requestedOwner) {
        client.setQueryData(queryKey, result);
        void client.invalidateQueries({ queryKey: ['/api/broker/status'] });
        setCheckCompleted(true);
      }
    } catch (caught) {
      if (owner.current === requestedOwner) {
        const status = (caught as { status?: number })?.status;
        setError(t(status === 429 ? 'mt5Read.busy' : 'mt5Read.error'));
      }
    } finally { if (owner.current === requestedOwner) mutation.reset(); }
  }

  const report = query.isError ? null : query.data?.report;
  const formatTime = (value: string) => new Date(value).toLocaleString(
    undefined, { timeZone: 'Europe/Rome' },
  );
  // These offset-bearing values are formatted by the server using event-date DST rules.
  const formatBrokerTime = (value: string) => value.slice(0, 19).replace('T', ' ')
    + ` (UTC${value.slice(-6)})`;
  const evidence = nativeReadEvidence(report, selectedDeviceId, now, terminal);
  const candlesVerified = evidence.candles;
  if (compact) {
    const queryError = query.isError;
    const statusTone = (verified: boolean) => verified ? 'positive' : 'amber';
    const detailContent = report && <>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.quoteAt')}: {report.quoteAt ? formatTime(report.quoteAt) : '—'}</p>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.source')}: {report.quoteSource ?? '—'} · US500 · {report.brokerSymbol ?? '—'}</p>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.mt5Historical')}</p>
      {candlesVerified && <p className="mono text-xs text-foreground">{t('mt5Read.count')}: {report.candleCount}<br />{t('mt5Read.close')}: {report.latestClose?.toLocaleString() ?? '—'}</p>}
      <p className="text-xs text-muted-foreground">{t('mt5Read.clockPolicy')}</p>
      <Notice>{t('mt5Read.historical')}</Notice>
    </>;
    return <NativeReadVerificationCard
      testId="mt5-read-verification"
      buttonTestId="verify-mt5-native-reads"
      detailsTestId="mt5-read-details"
      title={t('mt5Read.title')}
      actionLabel={t('mt5Read.run')}
      actionPendingLabel={t('mt5Read.running')}
      actionPending={mutation.isPending}
      actionDisabled={!user?.id || query.isLoading || query.isError || mutation.isPending}
      onVerify={() => void verify()}
      loading={query.isLoading}
      loadingMessage={t('mt5Read.loading')}
      error={queryError || !!error}
      errorMessage={queryError ? t('mt5Read.unavailable') : error}
      resultAvailable={!!report}
      emptyMessage={t('mt5Read.empty')}
      statuses={[
        { label: t('mt5Read.account'), value: t(evidence.account ? 'mt5Read.passed' : 'mt5Read.notVerified'), tone: statusTone(evidence.account) },
        { label: t('mt5Read.candles'), value: t(candlesVerified ? 'mt5Read.passed' : 'mt5Read.notVerified'), tone: statusTone(candlesVerified) },
      ]}
      latestLabel={t('mt5Read.latestRome')}
      latestValue={candlesVerified && report?.latestCandleRomeAt ? formatBrokerTime(report.latestCandleRomeAt) : '—'}
      checkedLabel={t('mt5Read.checkedAt')}
      checkedValue={report ? formatTime(report.checkedAt) : '—'}
      expiredMessage={report && !evidence.current ? t('bridgeEvidence.expired') : undefined}
      completionMessage={checkCompleted && evidence.current ? t('mt4conn.checkComplete') : undefined}
      completionTestId="text-mt5-check-complete"
      detailsLabel={t('mt5Read.details')}
      details={detailContent}
    />;
  }
  return <div className="mt-4 rounded-md border border-border p-4" data-testid="mt5-read-verification">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm font-semibold text-foreground">{t('mt5Read.title')}</p>
      <button type="button" onClick={verify} disabled={!user?.id || query.isLoading || query.isError || mutation.isPending}
        className="inline-flex items-center gap-2 rounded-md border border-primary/40 px-3 py-2 text-xs font-semibold text-primary disabled:opacity-50"
        data-testid="verify-mt5-native-reads">
        <RefreshCw size={14} className={mutation.isPending ? 'animate-spin' : ''} />
        {t(mutation.isPending ? 'mt5Read.running' : 'mt5Read.run')}
      </button>
    </div>
    {!compact && <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t('mt5Read.description')}</p>}
    {query.isLoading && <p className="mt-3 text-xs text-muted-foreground">{t('mt5Read.loading')}</p>}
    {query.isError && <p role="alert" className="mt-3 text-xs text-muted-foreground">{t('mt5Read.unavailable')}</p>}
    {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
    {!query.isLoading && !query.isError && !report && <p className="mt-3 text-xs text-muted-foreground">{t('mt5Read.empty')}</p>}
    {report && !compact && <div className="mt-4 space-y-3" data-testid="mt5-native-read-report">
      <p className="text-xs text-muted-foreground">{t('mt5Read.checkedAt')}: {formatTime(report.checkedAt)}</p>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span>{t('mt5Read.account')}</span>
        <Badge tone={evidence.account ? 'positive' : 'amber'}>{t(evidence.account ? 'mt5Read.passed' : 'mt5Read.notVerified')}</Badge>
      </div>
      <div className="flex items-center justify-between gap-3 text-xs">
        <span>{t('mt5Read.candles')}</span>
        <Badge tone={candlesVerified ? 'positive' : 'amber'}>{t(candlesVerified ? 'mt5Read.passed' : 'mt5Read.notVerified')}</Badge>
      </div>
      {evidence.current && <p className="text-xs text-muted-foreground">{t(`mt5Read.reason.${report.reason}`)}</p>}
      {!evidence.current && <p role="status" className="text-xs text-amber-400">{t('bridgeEvidence.expired')}</p>}
      <div className="flex items-center justify-between gap-3 text-xs" data-testid="mt5-current-quote">
        <span>{t('bridgeEvidence.mt5Quote')}</span>
        <Badge tone={evidence.current && isBridgeEvidenceFresh(report.quoteAt, now, 10_000) ? 'positive' : 'amber'}>
          {t(evidence.current && isBridgeEvidenceFresh(report.quoteAt, now, 10_000)
            ? 'bridgeEvidence.market.VERIFIED' : 'bridgeEvidence.market.NOT_CHECKED')}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.quoteAt')}: {report.quoteAt ? formatTime(report.quoteAt) : '—'}</p>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.source')}: {report.quoteSource ?? '—'} · US500 · {report.brokerSymbol ?? '—'}</p>
      <p className="text-xs text-muted-foreground">{t('bridgeEvidence.mt5Historical')}</p>
      {!report.clockAligned && report.candlesVerified && <p className="text-xs text-amber-400">{t('mt5Read.clockRecheck')}</p>}
      {report.candlesVerified && report.clockAligned && <p className="mono text-xs text-foreground">
        {t('mt5Read.count')}: {report.candleCount}<br />
        {t('mt5Read.latestAxi')}: {report.latestCandleAxiAt ? formatBrokerTime(report.latestCandleAxiAt) : '—'}<br />
        {t('mt5Read.latestRome')}: {report.latestCandleRomeAt ? formatBrokerTime(report.latestCandleRomeAt) : '—'}<br />
        {t('mt5Read.close')}: {report.latestClose?.toLocaleString() ?? '—'}
      </p>}
      <p className="text-xs text-muted-foreground">{t('mt5Read.clockPolicy')}</p>
      <Notice>{t('mt5Read.historical')}</Notice>
    </div>}
  </div>;
}
