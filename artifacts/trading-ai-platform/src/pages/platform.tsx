import { useState } from 'react';
import { useUser } from "@clerk/react";
import { BarChart3, Brain, CheckCircle2, Clock3, ExternalLink, LockKeyhole, Radio, RefreshCw, ShieldAlert, Wifi } from 'lucide-react';
import { Link, useParams } from 'wouter';
import { useGetAssetAnalysis, getGetAssetAnalysisQueryKey, useGetBrokerStatus, getGetBrokerStatusQueryKey, getGetMarketsQueryKey, useGetMarkets, useHealthCheck, useGetNews, getGetNewsQueryKey, type GetNewsParams } from '@workspace/api-client-react';
import { Badge, FilterPill, MarketRow, Notice, PageButton, PageHeader, SectionLabel, StateMessage } from '@/components/common';
import { useI18n } from '@/lib/i18n';
import { Mt5OutboundPanel } from '@/components/mt5-outbound-panel';
import { BertoMt4ConnectionPanel } from '@/components/berto-mt4-connection-panel';
import { Mt4OutboundPanel } from '@/components/mt4-outbound-panel';
import { Mt5ReadVerification } from '@/components/mt5-read-verification';
import { TradingAccountsPanel } from '@/components/trading-accounts-panel';
import { useGetMt5OutboundDeviceStatus } from '@workspace/api-client-react';
import { selectedBrokerContact } from '@/lib/broker-device-contact';

function formatNewsTimestamp(value: string, locale: 'it' | 'en') {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === 'it' ? 'it-IT' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(date) + ' UTC';
}

function verificationTone(status: 'confirmed' | 'contradicted' | 'duplicate' | 'standalone') {
  return status === 'confirmed' ? 'positive' : status === 'contradicted' ? 'negative' : status === 'duplicate' ? 'amber' : 'neutral';
}

export function MarketsPage() {
  const { t } = useI18n();
  const { user } = useUser();
  const query = useGetMarkets({ query: { queryKey: [...getGetMarketsQueryKey(), user?.id, 'axi-owner-feed'],
    enabled: !!user?.id, refetchInterval: 5000, retry: false } }); const [filter, setFilter] = useState(t('markets.all'));
  const valid = !query.isError && query.data?.source === "AXI_MT5" && query.data.environment === "DEMO";
  const markets = valid ? query.data!.markets : []; const classes = [t('markets.all'), ...Array.from(new Set(markets.map((m) => m.assetClass)))];
  const filtered = filter === t('markets.all') ? markets : markets.filter((m) => m.assetClass === filter);
  return <div className="content-wrap"><PageHeader eyebrow={t('markets.eyebrow')} title={t('markets.title')} subtitle={t('markets.botScope')} action={<Badge tone="neutral"><Radio size={11} />{markets.length} {t('common.instrument')}</Badge>} />
    {valid && <p className="mb-4 text-xs text-muted-foreground">Axi MT5 · DEMO · {query.data?.sourceDevice ?? "—"} · {t("markets.refreshPolicy")}</p>}
    {markets.length > 0 && <div className="mb-5 flex flex-wrap gap-2">{classes.map((item) => <FilterPill key={item} active={filter === item} onClick={() => setFilter(item)} testId={`button-filter-${item.toLowerCase()}`}>{item}</FilterPill>)}</div>}
    {query.isLoading ? <StateMessage kind="loading" title={t('markets.loading')} body="" />
      : query.isError ? <StateMessage kind="error" title={t('markets.unavailable')} body={t('markets.unavailableBody')} onRetry={() => query.refetch()} />
      : filtered.length === 0 ? <StateMessage kind="empty" title={t('markets.noVerifiedData')} body={t('markets.noVerifiedDataBody')} />
      : <div className="space-y-2">{filtered.map((market) => <MarketRow market={market} key={`${market.symbol}-${market.brokerSymbol ?? market.name}`} />)}</div>}
    <p className="mt-4 mono text-[10px] text-muted-foreground">{t('markets.quotes')}</p></div>;
}


export function AssetPage() {
  const { t, locale } = useI18n();
  const params = useParams<{ symbol: string }>();
  const symbol = params.symbol || 'SPY';
  const analysisParams = { locale };
  const query = useGetAssetAnalysis(symbol, analysisParams, { query: { queryKey: [...getGetAssetAnalysisQueryKey(symbol, analysisParams), 'verified-data-only-v1'] } });

  // Never display source news, including an older cached server response.
  const asset: typeof query.data = !query.isError && query.data ? { ...query.data, news: [], newsConflicts: [], newsDuplicates: [] } : undefined;
  const brain = asset ? [{ label: t('asset.techBrain'), data: asset.technical, color: 'text-accent' }, { label: t('asset.fundBrain'), data: asset.fundamental, color: 'text-primary' }, { label: t('asset.riskBrain'), data: asset.risk, color: 'text-[hsl(209_78%_65%)]' }] : [];

  return <div className="content-wrap">
    <PageHeader eyebrow={`${t('asset.eyebrow')} / ${symbol}`} title={asset?.name || symbol} subtitle={t('asset.subtitle')} action={<PageButton href="/simulator">{t('asset.openSimulator')}</PageButton>} />
    {query.isLoading ? <StateMessage kind="loading" title={t('markets.loading')} body="" /> : query.isError && !asset ? <StateMessage kind="error" title={t('error.title')} body={t('error.desc')} onRetry={() => query.refetch()} /> : asset ? <>
      <div className="mb-6 grid gap-4 lg:grid-cols-[1.05fr_1fr_1fr]">
        <div className="panel p-5"><p className="eyebrow">{t('asset.lastPrice')}</p><p className="mono mt-3 text-4xl text-foreground">{asset.price.toLocaleString(undefined, { maximumFractionDigits: 2 })}</p><div className="mt-5 flex items-center gap-2"><Badge tone={asset.decision.toLowerCase().includes('buy') ? 'positive' : asset.decision.toLowerCase().includes('sell') ? 'negative' : 'amber'}>{asset.decision}</Badge><span className="text-xs text-muted-foreground">{t('asset.modelConfidence')} {asset.confidence}%</span></div></div>
        <div className="panel p-5 lg:col-span-2"><div className="flex items-start justify-between"><div><p className="eyebrow">{t('asset.composite')}</p><h2 className="display mt-2 text-2xl font-bold text-foreground">{asset.decision === 'BUY' ? t('asset.consideredEntry') : t('asset.wait')}</h2></div><Badge tone={asset.riskLevel.toLowerCase().includes('high') || asset.riskLevel.toLowerCase().includes('alto') ? 'negative' : 'positive'}>{t('asset.riskLevel')} {asset.riskLevel.toLowerCase()}</Badge></div><p className="mt-4 max-w-2xl text-sm leading-relaxed text-muted-foreground">{asset.explanation}</p><div className="mt-4"><Notice tone="teal"><span>{t('news.paperContext')}</span></Notice></div><div className="mt-5 flex items-center gap-4 border-t border-border pt-4"><span className="eyebrow">{t('asset.regime')}</span><span className="mono text-xs text-primary">{asset.regime}</span><span className="ml-auto mono text-xs text-muted-foreground">{t('common.confidence').toLowerCase()} {asset.confidence}%</span></div></div>
      </div>

      <SectionLabel aside={<Badge tone="neutral">{t('asset.directional')}</Badge>}>{t('asset.detail')}</SectionLabel>
      <div className="mb-6 grid gap-3 lg:grid-cols-3">
        {brain.map(({ label, data, color }) => <div className="panel p-5" key={label}><div className="flex items-center justify-between"><span className="eyebrow">{label}</span><Brain size={15} className={color} /></div><div className="mt-5 flex items-end justify-between"><span className={`mono text-3xl ${color}`}>{data.score}</span><Badge tone={data.direction.toLowerCase().includes('bull') || data.direction.toLowerCase().includes('rialz') ? 'positive' : data.direction.toLowerCase().includes('caut') ? 'amber' : 'neutral'}>{data.direction}</Badge></div><div className="mt-4 h-1 rounded-full bg-secondary"><div className={`h-full rounded-full ${color.replace('text-', 'bg-')}`} style={{ width: `${data.score}%` }} /></div><p className="mt-4 text-xs leading-relaxed text-muted-foreground">{data.rationale}</p><p className="mt-3 mono text-[10px] text-muted-foreground">{t('common.confidence').toLowerCase()} {data.confidence}%</p></div>)}
      </div>

      <div className="mb-6 grid gap-5 lg:grid-cols-2">
        <section className="panel p-5">
          <SectionLabel>{t('asset.thesis')}</SectionLabel>
          <div className="space-y-4">
            <div><p className="text-sm font-semibold text-foreground">{t('asset.thesis.summary')}</p><p className="mt-1 text-xs text-muted-foreground">{asset.thesis.summary}</p></div>
            <div className="grid grid-cols-3 gap-3 border-t border-border pt-4">
              <div><span className="eyebrow block mb-1">{t('asset.thesis.short')}</span><p className="text-xs text-muted-foreground">{asset.thesis.short}</p></div>
              <div><span className="eyebrow block mb-1">{t('asset.thesis.medium')}</span><p className="text-xs text-muted-foreground">{asset.thesis.medium}</p></div>
              <div><span className="eyebrow block mb-1">{t('asset.thesis.long')}</span><p className="text-xs text-muted-foreground">{asset.thesis.long}</p></div>
            </div>
          </div>
        </section>

        <section className="panel p-5">
          <SectionLabel>{t('asset.riskLimits')}</SectionLabel>
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-md bg-secondary/30 p-3"><span className="eyebrow">{t('asset.risk.maxLoss')}</span><p className="mono mt-2 text-xl text-destructive">{asset.riskLimits.maxLossPercent}%</p></div>
            <div className="rounded-md bg-secondary/30 p-3"><span className="eyebrow">{t('asset.risk.maxExposure')}</span><p className="mono mt-2 text-xl text-primary">{asset.riskLimits.maxExposurePercent}%</p></div>
          </div>
          <div className="mt-4 border-t border-border pt-4"><span className="eyebrow">{t('asset.risk.sizing')}</span><p className="mt-1 text-xs text-muted-foreground">{asset.riskLimits.positionSizing}</p></div>
          <div className="mt-4 border-t border-border pt-4"><span className="eyebrow block mb-2">{t('asset.risk.limitations')}</span><ul className="space-y-1">{asset.riskLimits.limitations.map((limit, idx) => <li key={idx} className="flex gap-2 text-xs text-muted-foreground"><ShieldAlert size={14} className="shrink-0 text-amber-500" />{limit}</li>)}</ul></div>
        </section>
      </div>

      <SectionLabel>{t('asset.precedents')}</SectionLabel>
      <div className="mb-6 space-y-3">
        {asset.historicalPrecedents.length > 0 ? asset.historicalPrecedents.map((prec, idx) => <div key={idx} className="panel p-5 md:p-6" data-testid={`precedent-${idx}`}><div className="flex flex-wrap items-start justify-between gap-4"><div><div className="flex items-center gap-2 mb-2"><Badge tone="neutral">{t('asset.precedent.match')}: {prec.matchScore}%</Badge><span className="mono text-xs text-muted-foreground">{prec.date}</span></div><h3 className="text-lg font-bold text-foreground">{prec.event}</h3></div><Badge tone="neutral">{t('asset.precedent.trigger')}: {prec.trigger}</Badge></div><div className="mt-4 grid gap-4 md:grid-cols-2"><div className="rounded-md bg-secondary/30 p-4"><span className="eyebrow block mb-1 text-primary">{t('asset.precedent.takeaway')}</span><p className="text-xs text-muted-foreground">{prec.takeaway}</p></div><div className="rounded-md bg-secondary/30 p-4"><span className="eyebrow block mb-1 text-destructive">{t('asset.precedent.caveat')}</span><p className="text-xs text-muted-foreground">{prec.caveat}</p></div></div><div className="mt-5"><span className="eyebrow block mb-3">{t('asset.precedent.outcomes')}</span><div className="grid grid-cols-3 gap-3">{prec.outcomes.map((outcome, oIdx) => <div key={oIdx} className="rounded-md border border-border p-3 flex flex-col justify-between"><span className="eyebrow block mb-2">{outcome.horizon}</span><div className="flex items-end justify-between"><div><span className="text-[10px] text-muted-foreground block">{t('asset.precedent.medianReturn')}</span><span className={`mono text-lg ${outcome.medianReturn >= 0 ? 'text-accent' : 'text-destructive'}`}>{outcome.medianReturn > 0 ? '+' : ''}{outcome.medianReturn}%</span></div><div className="text-right"><span className="text-[10px] text-muted-foreground block">{t('asset.precedent.positiveRate')}</span><span className="mono text-sm text-foreground">{outcome.positiveRate}%</span></div></div></div>)}</div></div></div>) : <Notice><span>{t('asset.noPrecedents')}</span></Notice>}
      </div>

      <SectionLabel aside={<Badge tone={asset.newsSourceStatus === 'live' ? 'positive' : 'amber'}>{t('asset.newsSource')}: {asset.newsSourceStatus === 'live' ? t('news.source.live') : asset.newsSourceStatus === 'partial' ? t('news.source.partial') : asset.newsSourceStatus === 'contextual' ? t('news.source.contextual') : t('news.source.degraded')}</Badge>}>{t('asset.news')}</SectionLabel>
      <p className="mb-3 mono text-[10px] text-muted-foreground">{asset.newsSourceLabel}</p>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge tone={asset.newsSourceCoverage.available === asset.newsSourceCoverage.expected ? 'positive' : 'amber'}>{t('news.sourcesAvailable')}: {asset.newsSourceCoverage.available}/{asset.newsSourceCoverage.expected}</Badge>
        {asset.newsSources.map((source) => <a href={source.homepageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-1 mono text-[9px] uppercase tracking-wider text-muted-foreground hover:border-primary/50 hover:text-primary" key={source.id} data-testid={`asset-news-source-${source.id}`}>{source.label}<ExternalLink size={10} /></a>)}
      </div>
      {asset.newsSourceStatus !== 'live' && <div className="mb-3"><Notice><span>{t('news.reducedAvailability')}</span></Notice></div>}
      {asset.newsConflicts.length > 0 && <div className="mb-3"><Notice tone="negative"><span>{t('news.conflicts')}: {asset.newsConflicts.map((conflict) => conflict.theme).join(', ')}.</span></Notice></div>}
      <div className="mb-6 grid gap-3 md:grid-cols-2">
        {asset.news.length > 0 ? asset.news.map((item) => <article key={item.id} className="panel panel-hover p-4" data-testid={`asset-news-${item.id}`}><div className="flex flex-wrap justify-between items-start gap-2 mb-2"><div><span className="mono text-xs text-muted-foreground">{formatNewsTimestamp(item.publishedAt, locale)}</span><p className="mt-1 text-xs font-semibold text-accent">{item.source}</p></div><div className="flex gap-1"><Badge tone={item.sentiment === 'supportive' ? 'positive' : item.sentiment === 'adverse' ? 'negative' : 'neutral'}>{item.sentiment === 'supportive' ? t('news.sentiment.supportive') : item.sentiment === 'adverse' ? t('news.sentiment.adverse') : t('news.sentiment.mixed')}</Badge><Badge tone={verificationTone(item.verification.status)}>{item.verification.status === 'confirmed' ? t('news.verification.confirmed') : item.verification.status === 'contradicted' ? t('news.verification.contradicted') : item.verification.status === 'duplicate' ? t('news.verification.duplicate') : t('news.verification.standalone')}</Badge></div></div><Link href="/news" className="text-sm font-semibold text-foreground hover:text-primary">{item.title}</Link><p className="mt-1 text-xs text-muted-foreground line-clamp-2">{item.summary}</p><a href={item.canonicalUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" data-testid={`asset-news-citation-${item.id}`}><ExternalLink size={12} />{t('news.openSource')}</a></article>) : <Notice><span>{t('asset.noNews')}</span></Notice>}
      </div>

      <div className="grid gap-5 lg:grid-cols-[1fr_.8fr]">
        <section className="panel p-5"><SectionLabel>{t('asset.snapshot')}</SectionLabel><div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{Object.entries(asset.indicators).map(([key, value]) => <div className="rounded-md bg-secondary/60 p-3" key={key}><p className="eyebrow">{key.replaceAll('_', ' ')}</p><p className="mono mt-2 text-sm text-foreground">{typeof value === 'number' ? value.toFixed(2) : value}</p></div>)}</div></section>
        <Notice tone="negative"><span><strong>{t('asset.invalidation')}:</strong> {asset.invalidation}</span></Notice>
      </div>
    </> : null}
  </div>;
}



export function NewsPage() {
  const { t, locale } = useI18n();
  const [theme, setTheme] = useState<string>('');
  const [horizon, setHorizon] = useState<'' | 'short' | 'medium' | 'long'>('');

  const queryParams: GetNewsParams = {
    locale,
    ...(theme && theme !== t('news.all') ? { theme } : {}),
    ...(horizon ? { horizon } : {}),
  };

  const query = useGetNews(queryParams, { query: { queryKey: getGetNewsQueryKey(queryParams) } });

  const themes = [
    { value: '', label: t('news.all') },
    { value: 'Macro / Tassi', label: t('news.catMacroRates') },
    { value: 'Azionario', label: t('news.catEquities') },
    { value: 'FX / Macro', label: t('news.catFxMacro') },
    { value: 'Crypto', label: t('news.catCrypto') },
    { value: 'Materie prime', label: t('news.catCommodities') },
  ];
  const horizons: Array<{ label: string; value: '' | 'short' | 'medium' | 'long' }> = [{ label: t('news.all'), value: '' }, { label: t('news.horizon.short'), value: 'short' }, { label: t('news.horizon.medium'), value: 'medium' }, { label: t('news.horizon.long'), value: 'long' }];

  const feed: typeof query.data = query.data ? { ...query.data, items: [], conflicts: [], duplicates: [] } : undefined;

  return <div className="content-wrap">
    <PageHeader
      eyebrow={t('news.eyebrow')}
      title={t('news.title')}
      subtitle={t('news.subtitle')}
      action={
        feed && (
          <div className="flex items-center gap-2">
            <Badge tone={feed.sourceStatus === 'live' ? 'positive' : 'amber'}>
              {feed.sourceStatus === 'live' ? <Wifi size={11} className="mr-1 inline" /> : <ShieldAlert size={11} className="mr-1 inline" />}
              {t('news.sourceStatus')}: {feed.sourceStatus === 'live' ? t('news.source.live') : feed.sourceStatus === 'partial' ? t('news.source.partial') : t('news.source.degraded')}
            </Badge>
            <Badge tone="neutral">
              <Clock3 size={11} className="mr-1 inline" />
              {t('news.updated')} {formatNewsTimestamp(feed.updatedAt, locale)}
            </Badge>
          </div>
        )
      }
    />
    {feed && <section className="mb-6 panel p-4 md:p-5" data-testid="news-verification-summary">
      <div className="flex flex-col justify-between gap-3 md:flex-row md:items-start">
        <div><SectionLabel>{t('news.verificationTitle')}</SectionLabel><p className="text-xs leading-relaxed text-muted-foreground">{feed.sourceLabel}</p></div>
        <div className="flex flex-wrap gap-2">
          <Badge tone={feed.sourceCoverage.available === feed.sourceCoverage.expected ? 'positive' : 'amber'}>{t('news.sourcesAvailable')}: {feed.sourceCoverage.available}/{feed.sourceCoverage.expected}</Badge>
          <Badge tone={feed.conflicts.length ? 'negative' : 'neutral'}>{t('news.conflicts')}: {feed.conflicts.length}</Badge>
          <Badge tone={feed.duplicates.length ? 'amber' : 'neutral'}>{t('news.duplicates')}: {feed.duplicates.length}</Badge>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {feed.sources.map((source) => <a key={source.id} href={source.homepageUrl} target="_blank" rel="noreferrer" className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs ${source.status === 'live' ? 'border-accent/30 bg-accent/5 text-accent' : 'border-border bg-secondary/40 text-muted-foreground'}`} data-testid={`news-source-${source.id}`}><span className={`h-1.5 w-1.5 rounded-full ${source.status === 'live' ? 'bg-accent' : 'bg-muted-foreground'}`} />{source.label} · {source.itemCount}<ExternalLink size={12} /></a>)}
      </div>
      {feed.sourceStatus !== 'live' && <div className="mt-4"><Notice><span>{t('news.reducedAvailability')}</span></Notice></div>}
      {feed.conflicts.length > 0 && <div className="mt-3"><Notice tone="negative"><span>{t('news.conflicts')}: {feed.conflicts.map((conflict) => `${conflict.theme} (${conflict.sources.join(' / ')})`).join('; ')}.</span></Notice></div>}
      {feed.duplicates.length > 0 && <p className="mt-3 text-xs text-muted-foreground">{t('news.duplicates')}: {feed.duplicates.length} · {t('news.duplicateNote')}</p>}
    </section>}
    <div hidden className="mb-6 gap-4 lg:grid-cols-2">
      <div>
        <span className="eyebrow block mb-2">{t('news.theme')}</span>
        <div className="flex flex-wrap gap-2">
          {themes.map((item) => (
            <FilterPill
              key={item.value || 'all'}
              active={theme === item.value}
              onClick={() => setTheme(item.value)}
              testId={`button-news-theme-${item.value.toLowerCase().replaceAll(/[^a-z]+/g, '-') || 'all'}`}
            >
              {item.label}
            </FilterPill>
          ))}
        </div>
      </div>
      <div>
        <span className="eyebrow block mb-2">{t('news.horizon')}</span>
        <div className="flex flex-wrap gap-2">
          {horizons.map((item) => (
            <FilterPill
              key={item.label}
              active={horizon === item.value}
              onClick={() => setHorizon(item.value)}
              testId={`button-news-horizon-${item.value || 'all'}`}
            >
              {item.label}
            </FilterPill>
          ))}
        </div>
      </div>
    </div>

    {query.isLoading ? (
      <StateMessage kind="loading" title={t('news.title')} body="" />
    ) : query.isError && !feed ? (
      <StateMessage kind="error" title={t('error.title')} body={t('error.desc')} onRetry={() => query.refetch()} />
    ) : (
      <div className="mt-5 space-y-3">
        {feed?.items.map((item) => (
          <article className="panel panel-hover p-5" key={item.id} data-testid={`news-item-${item.id}`}>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <span className="mono text-xs text-muted-foreground">{formatNewsTimestamp(item.publishedAt, locale)}</span>
                <span className="text-xs font-semibold text-muted-foreground">•</span>
                <span className="text-xs font-semibold text-accent">{item.source}</span>
              </div>
              <div className="flex gap-2">
                <Badge tone={item.sentiment === 'supportive' ? 'positive' : item.sentiment === 'adverse' ? 'negative' : 'neutral'}>
                  {item.sentiment === 'supportive' ? t('news.sentiment.supportive') : item.sentiment === 'adverse' ? t('news.sentiment.adverse') : t('news.sentiment.mixed')}
                </Badge>
                <Badge tone="amber">{item.theme === 'Macro / Tassi' ? t('news.catMacroRates') : item.theme === 'Azionario' ? t('news.catEquities') : item.theme === 'FX / Macro' ? t('news.catFxMacro') : item.theme === 'Materie prime' ? t('news.catCommodities') : item.theme}</Badge>
                <Badge tone={verificationTone(item.verification.status)}>{item.verification.status === 'confirmed' ? t('news.verification.confirmed') : item.verification.status === 'contradicted' ? t('news.verification.contradicted') : item.verification.status === 'duplicate' ? t('news.verification.duplicate') : t('news.verification.standalone')}</Badge>
              </div>
            </div>
            <h2 className="text-lg font-bold text-foreground">{item.title}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{item.summary}</p>
            <a href={item.canonicalUrl} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline" data-testid={`news-citation-${item.id}`}><ExternalLink size={13} />{t('news.openSource')}</a>

            <div className="mt-4 grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
              <div>
                <span className="eyebrow block mb-2">{t('news.impactAnalysis')}</span>
                <p className="text-xs leading-relaxed text-muted-foreground">{item.analysis}</p>
                <p className="mt-3 text-[11px] text-muted-foreground">{item.verification.sourceCount > 1 ? `${t('news.sourcesAvailable')}: ${item.verification.sourceCount}` : t('news.singleSource')}</p>
              </div>
              <div>
                <span className="eyebrow block mb-2">{t('news.relevance')}</span>
                <div className="flex items-center gap-2">
                  <div className="h-1.5 flex-1 rounded-full bg-secondary">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${item.relevance}%` }} />
                  </div>
                  <span className="mono text-xs text-primary">{item.relevance}%</span>
                </div>
                <div className="mt-3">
                  <span className="eyebrow block mb-1">{t('dashboard.trackedMarkets')}</span>
                  <div className="flex gap-1 flex-wrap">
                    {item.symbols.map(sym => <span key={sym} className="mono text-[10px] rounded bg-secondary/50 px-1.5 py-0.5 text-foreground">{sym}</span>)}
                  </div>
                </div>
              </div>
            </div>
          </article>
        ))}
        {(!feed?.items || feed.items.length === 0) && (
          <Notice><span>{t('news.internalOnly')}</span></Notice>
        )}
      </div>
    )}
  </div>;
}


export function BacktestPage() {
  const { t } = useI18n();
  return <div className="content-wrap"><PageHeader eyebrow={t('backtest.eyebrow')} title={t('backtest.title')} subtitle={t('backtest.subtitle')} /><div className="panel flex min-h-[420px] flex-col items-center justify-center p-8 text-center"><div className="mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-primary"><BarChart3 size={25} /></div><Badge tone="amber">{t('backtest.unavailable')}</Badge><h2 className="display mt-5 text-2xl font-bold text-foreground">{t('backtest.notConnected')}</h2><p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">{t('backtest.desc')}</p></div></div>;
}


export function SystemPage() {
  const { t } = useI18n();
  const { user } = useUser();
  const deviceQuery = useGetMt5OutboundDeviceStatus({ query: {
    queryKey: ['mt5-outbound-device-status', user?.id], enabled: !!user?.id,
    refetchInterval: 5_000, staleTime: 0,
  } });
  const contact = selectedBrokerContact(deviceQuery.isError ? undefined : deviceQuery.data, Date.now());
  const selectedMt5Device = deviceQuery.data?.devices.find(device =>
    device.deviceId === deviceQuery.data?.selectedDeviceId);
  const query = useHealthCheck();
  const online = query.data?.status === 'ok' || query.data?.status === 'healthy';
  const brokerQuery = useGetBrokerStatus({ query: { queryKey: [...getGetBrokerStatusQueryKey(), user?.id, contact.device?.deviceId ?? 'legacy'], enabled: !!user?.id, refetchInterval: 5_000 } });
  const broker = brokerQuery.isError ? undefined : brokerQuery.data;
  const services = [
    [t('system.marketData'), broker?.dataStatus.quotes.status ?? t('broker.dataUnknown'), broker?.dataStatus.quotes.status === 'available'],
    [t('system.healthEndpoint'), query.isLoading ? t('system.checking') : online ? t('system.healthy') : t('system.unavailable'), online],
  ];
   const brokerState = brokerQuery.isError ? t('bridgeEvidence.serviceUnknown') : broker?.connected ? t('broker.ready')
    : contact.fresh ? t('broker.deviceAliveCheckPending') : t('broker.disconnected');
  const healthTone = broker?.health === 'healthy' ? 'positive' : broker?.health === 'degraded' ? 'negative' : 'amber';
   const databaseTone = broker?.database?.status === 'healthy' ? 'positive' : broker?.database?.status === 'degraded' ? 'negative' : 'amber';
   const databaseLabel = broker?.database?.status === 'healthy' ? t('broker.persistenceHealthy') : broker?.database?.status === 'degraded' ? t('broker.persistenceDegraded') : t('broker.persistenceUnknown');
   const databaseMessage = broker?.database?.status === 'healthy' ? t('broker.persistenceHealthyMessage') : broker?.database?.status === 'degraded' ? t('broker.persistenceDegradedMessage') : t('broker.persistenceUnknownMessage');
  const dataReads: Array<[string, string, { status: string; lastCheckedAt?: string }]> = broker ? [
    ['quotes', t('broker.readQuotes'), broker.dataStatus.quotes],
    ['account', t('broker.readAccount'), broker.dataStatus.account],
    ['positions', t('broker.readPositions'), broker.dataStatus.positions],
    ['history', t('broker.readHistory'), broker.dataStatus.history],
  ] : [];
  const dataReadTone = (status: string) => status === 'available' ? 'positive' : status === 'unknown' ? 'amber' : 'negative';
  const dataReadLabel = (status: string) => status === 'available'
    ? t('broker.dataAvailable')
    : status === 'unavailable'
      ? t('broker.dataUnavailable')
      : status === 'malformed'
        ? t('broker.dataMalformed')
        : status === 'error'
          ? t('broker.dataError')
          : t('broker.dataUnknown');
  const hasDataReadIssue = dataReads.some(([, , read]) => ['unavailable', 'malformed', 'error'].includes(read.status));
  const heartbeatAt = contact.device ? contact.at : broker?.lastHeartbeatAt;
  const heartbeatAgeMs = heartbeatAt
    ? Math.max(0, Date.now() - Date.parse(heartbeatAt))
    : undefined;
  const heartbeatState = !broker
    ? 'unknown'
    : contact.device ? (contact.fresh ? 'fresh' : contact.at ? 'stale' : 'missing')
    : broker.connected
      ? 'fresh'
      : broker.lastHeartbeatAt
        ? 'stale'
        : 'missing';
  const heartbeatTone = heartbeatState === 'fresh' ? 'positive' : heartbeatState === 'stale' ? 'negative' : 'amber';
  const formatHeartbeatAge = (ageMs?: number) => {
    if (ageMs === undefined) return t('broker.heartbeatUnknownAge');
    const totalSeconds = Math.floor(ageMs / 1_000);
    if (totalSeconds < 60) return `${totalSeconds}${t('broker.seconds')}`;
    const totalMinutes = Math.floor(totalSeconds / 60);
    if (totalMinutes < 60) return `${totalMinutes}${t('broker.minutes')}`;
    const totalHours = Math.floor(totalMinutes / 60);
    return `${totalHours}${t('broker.hours')} ${totalMinutes % 60}${t('broker.minutes')}`;
  };
  const formatTimestamp = (value?: string) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value)) : t('broker.noHeartbeat');
  return <div className="content-wrap">
    <PageHeader eyebrow={t('system.eyebrow')} title={t('system.title')} subtitle={t('system.subtitle')} action={<button onClick={() => { query.refetch(); brokerQuery.refetch(); }} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground hover:text-primary" data-testid="button-refresh-system"><RefreshCw size={14} />{t('system.runChecks')}</button>} />
    <SectionLabel>{t('system.nativeReadChecks')}</SectionLabel>
    <div className="mb-5 grid items-stretch gap-4 md:grid-cols-2 [&>div]:mt-0" data-testid="system-terminal-read-verifications">
      <Mt5ReadVerification
        key={deviceQuery.data?.selectedDeviceId ?? 'unselected'}
        selectedDeviceId={deviceQuery.isError ? null : deviceQuery.data?.selectedDeviceId}
        terminal={selectedMt5Device?.terminal}
        compact
      />
      <BertoMt4ConnectionPanel nativeOnly compact />
    </div>
    <SectionLabel>{t('system.bridgeSources')}</SectionLabel>
    <div className="mb-5 grid items-start gap-4 md:grid-cols-2" data-testid="system-bridge-panels">
      <Mt5OutboundPanel compact showReadVerification={false} />
      <Mt4OutboundPanel compact />
    </div>
    <details className="panel p-5 md:p-6" data-testid="system-technical-details">
      <summary className="cursor-pointer text-sm font-bold text-foreground">{t('system.technicalDetails')}</summary>
      <div className="mt-5 space-y-5">
        {brokerQuery.isError && <Notice tone="negative">{t('bridgeEvidence.serviceUnknown')}</Notice>}
        {heartbeatState === 'stale' && <Notice tone="negative"><div><p className="font-semibold">{t('broker.heartbeatStaleTitle')}</p><p className="mt-1">{t('broker.heartbeatStaleDetail')} <strong>{formatHeartbeatAge(heartbeatAgeMs)}</strong>. {t('broker.checkVps')}</p></div></Notice>}
        {heartbeatState === 'missing' && <Notice><div><p className="font-semibold">{t('broker.heartbeatMissingTitle')}</p><p className="mt-1">{t('broker.heartbeatMissingDetail')} {t('broker.checkVps')}</p></div></Notice>}
        {hasDataReadIssue && <Notice tone="negative"><div><p className="font-semibold">{t('broker.dataReadAttentionTitle')}</p><p className="mt-1">{t('broker.dataReadAttentionDetail')}</p></div></Notice>}
        <section>
          <SectionLabel aside={<Badge tone={broker?.connected ? 'positive' : 'amber'}>{broker?.mode === 'paper' ? t('broker.paperOnly') : brokerState}</Badge>}>{t('broker.title')}</SectionLabel>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div><p className="eyebrow">{t('broker.mt5HealthCheck')}</p><Badge tone={healthTone}>{broker?.health ?? 'unknown'}</Badge></div>
            <div><p className="eyebrow">{t(contact.device ? 'broker.deviceContact' : 'broker.heartbeatStatus')}</p><Badge tone={heartbeatTone}>{heartbeatState === 'fresh' ? t('broker.heartbeatFresh') : heartbeatState === 'stale' ? t('broker.heartbeatStale') : heartbeatState === 'missing' ? t('broker.heartbeatMissing') : t('broker.heartbeatUnknown')}</Badge></div>
            <div><p className="eyebrow">{t(contact.device ? 'broker.lastDeviceContact' : 'broker.lastHeartbeat')}</p><p className="mt-1 mono text-xs text-foreground">{formatTimestamp(heartbeatAt ?? undefined)}</p></div>
            <div><p className="eyebrow">{t('broker.version')}</p><p className="mt-1 mono text-xs text-foreground">{broker?.bridgeVersion ?? '—'}</p></div>
            <div><p className="eyebrow">{t('broker.auditPersistence')}</p><Badge tone={databaseTone}>{databaseLabel}</Badge><p className="mt-1 text-[10px] leading-relaxed text-muted-foreground">{databaseMessage}</p></div>
          </div>
        </section>
        {broker && <section>
          <SectionLabel>{t('broker.dataReads')}</SectionLabel>
          <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{t('broker.dataReadsDetail')}</p>
          <div className="divide-y divide-border">
            {dataReads.map(([key, label, read]) => <div className="flex items-center justify-between gap-4 py-3" key={key} data-testid={`broker-read-status-${key}`}>
              <div><p className="text-sm font-semibold text-foreground">{label}</p><p className="mt-1 mono text-[10px] text-muted-foreground">{read.lastCheckedAt ? formatTimestamp(read.lastCheckedAt) : t('broker.dataUnknown')}</p></div>
              <Badge tone={dataReadTone(read.status)}>{dataReadLabel(read.status)}</Badge>
            </div>)}
          </div>
        </section>}
        <section>
          <SectionLabel>{t('broker.auditTrail')}</SectionLabel>
          {broker?.auditTrail?.length ? <div className="divide-y divide-border">{broker.auditTrail.slice(-5).reverse().map((event) => <div className="flex items-start justify-between gap-4 py-3" key={`${event.at}-${event.event}`}><div><p className="mono text-xs text-foreground">{event.event}</p><p className="mt-1 text-xs text-muted-foreground">{event.detail ?? event.actor}</p></div><time className="shrink-0 mono text-[10px] text-muted-foreground">{formatTimestamp(event.at)}</time></div>)}</div> : <p className="text-sm text-muted-foreground">{t('broker.noAudit')}</p>}
        </section>
        <section className="border-t border-border pt-4">
          <SectionLabel aside={<Badge tone={online ? 'positive' : 'amber'}>{online ? t('system.healthy') : t('system.mockFallback')}</Badge>}>{t('system.serviceChecks')}</SectionLabel>
          <div className="divide-y divide-border">{services.map(([name, status, good]) => <div className="flex items-center justify-between py-3" key={name as string}><div className="flex items-center gap-3"><span className={`h-2 w-2 rounded-full ${good ? 'bg-accent' : 'bg-primary'}`} /><span className="text-sm text-foreground">{name}</span></div><span className={`mono text-xs ${good ? 'text-accent' : 'text-primary'}`}>{status}</span></div>)}</div>
        </section>
      </div>
    </details>
  </div>;
}

export function SettingsPage() {
  const { t } = useI18n();
  const [mode, setMode] = useState('Beginner'); const [saved, setSaved] = useState(false); const [updates, setUpdates] = useState(true);
  return <div className="content-wrap">
    <PageHeader eyebrow={t('settings.eyebrow')} title={t('settings.title')} subtitle={t('settings.subtitle')} action={saved ? <Badge tone="positive"><CheckCircle2 size={11} />{t('settings.savedLocally')}</Badge> : undefined} />
    <Mt5OutboundPanel />
    <TradingAccountsPanel />
    <div className="grid gap-5 lg:grid-cols-[.8fr_1.2fr]"><section className="panel p-5"><SectionLabel>{t('settings.expLevel')}</SectionLabel><p className="mb-4 text-xs leading-relaxed text-muted-foreground">{t('settings.expDesc')}</p><div className="space-y-2">{['Beginner', 'Advanced'].map((item) => <button onClick={() => setMode(item)} className={`flex w-full items-center justify-between rounded-md border p-4 text-left transition ${mode === item ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/40'}`} key={item} data-testid={`button-mode-${item.toLowerCase()}`}><div><p className="text-sm font-semibold text-foreground">{item === 'Beginner' ? t('settings.beginner') : t('settings.advanced')}</p><p className="mt-1 text-xs text-muted-foreground">{item === 'Beginner' ? t('settings.beginnerDesc') : t('settings.advancedDesc')}</p></div><span className={`h-4 w-4 rounded-full border-2 ${mode === item ? 'border-primary bg-primary shadow-[inset_0_0_0_3px_hsl(var(--card))]' : 'border-muted-foreground'}`} /></button>)}</div></section><section className="panel p-5 md:p-6"><SectionLabel>{t('settings.behavior')}</SectionLabel><div className="divide-y divide-border"><div className="flex items-center justify-between py-4"><div><p className="text-sm font-semibold text-foreground">{t('settings.refresh')}</p><p className="mt-1 text-xs text-muted-foreground">{t('settings.refreshDesc')}</p></div><button onClick={() => setUpdates(!updates)} className={`h-6 w-11 rounded-full p-1 transition ${updates ? 'bg-accent/60' : 'bg-secondary'}`} data-testid="button-toggle-market-refresh"><span className={`block h-4 w-4 rounded-full bg-foreground transition-transform ${updates ? 'translate-x-5' : ''}`} /></button></div><div className="flex items-center justify-between py-4"><div><p className="text-sm font-semibold text-foreground">{t('settings.paperMode')}</p><p className="mt-1 text-xs text-muted-foreground">{t('settings.paperModeDesc')}</p></div><Badge tone="teal"><LockKeyhole size={11} />{t('settings.locked')}</Badge></div><div className="flex items-center justify-between py-4"><div><p className="text-sm font-semibold text-foreground">{t('settings.resetLocal')}</p><p className="mt-1 text-xs text-muted-foreground">{t('settings.resetDesc')}</p></div><button onClick={() => { setMode('Beginner'); setUpdates(true); setSaved(false); }} className="rounded-md border border-border px-3 py-2 text-xs font-semibold text-muted-foreground hover:border-destructive/40 hover:text-destructive" data-testid="button-reset-preferences">{t('settings.reset')}</button></div></div><button onClick={() => setSaved(true)} className="mt-5 rounded-md bg-primary px-4 py-2.5 text-xs font-bold text-primary-foreground hover:brightness-110" data-testid="button-save-preferences">{t('settings.save')}</button></section></div>
  </div>;
}