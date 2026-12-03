import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import { useCreateMt5OutboundPairing, useGetMt5OutboundDeviceStatus, type Mt5OutboundPairing } from '@workspace/api-client-react';
import { Copy, Download, KeyRound, RefreshCw } from 'lucide-react';
import { Badge, Notice, SectionLabel } from '@/components/common';
import { useI18n } from '@/lib/i18n';
import { Mt5ReadVerification } from './mt5-read-verification';
import { Mt5ExecutionSelector } from './mt5-execution-selector';

const downloadPath = `${import.meta.env.BASE_URL}downloads/VectorAI-MT5-Bridge.zip`;

export function Mt5OutboundPanel({
  compact = false,
  showReadVerification = true,
}: { compact?: boolean; showReadVerification?: boolean } = {}) {
  const { t } = useI18n();
  const { user } = useUser();
  const currentOwner = useRef(user?.id);
  currentOwner.current = user?.id;
  const status = useGetMt5OutboundDeviceStatus({
    query: { queryKey: ['mt5-outbound-device-status', user?.id], enabled: !!user?.id, refetchInterval: 5_000, staleTime: 0 },
  });
  const pairing = useCreateMt5OutboundPairing();
  const [code, setCode] = useState<Mt5OutboundPairing | null>(null);
  const [createdAt, setCreatedAt] = useState(0);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [pcName, setPcName] = useState('');
  const nameOk = pcName.trim().length >= 1 && pcName.trim().length <= 60;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    setCode(null); setError(''); setCopied(false);
  }, [user?.id]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!code) return;
    const consumed = status.data?.devices.some((device) => Date.parse(device.pairedAt) >= createdAt);
    if (Date.parse(code.expiresAt) <= now || consumed) setCode(null);
  }, [code, now, createdAt, status.data]);

  async function createPairing() {
    setError(''); setCopied(false);
    if (!nameOk) { setError(t('mt5Outbound.pcNameInvalid')); return; }
    const owner = user?.id;
    try {
      const result = await pairing.mutateAsync({ data: { displayName: pcName.trim() } });
      if (owner === currentOwner.current) {
        setPcName('');
        setCreatedAt(Date.now());
        setCode(result);
      }
    } catch {
      setError(t('mt5Outbound.pairingError'));
    } finally {
      // A pairing credential is transient, not query-cache or localStorage data.
      pairing.reset();
    }
  }
  async function copyCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code.pairingCode);
      setCopied(true);
    } catch {
      setError(t('mt5Outbound.copyError'));
    }
  }
  const secondsLeft = code ? Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000)) : 0;
  const alreadyPaired = status.data?.devices.some(device => device.status === 'paired') === true;
  return <section className="mb-5 panel p-5 md:p-6" data-testid="mt5-outbound-panel">
    <SectionLabel aside={<Badge tone="amber">{t('mt5Outbound.readOnly')}</Badge>}>{t('mt5Outbound.title')}</SectionLabel>
    {!compact && <p className="mb-4 text-sm leading-relaxed text-muted-foreground">{t('mt5Outbound.description')}</p>}
    {!compact && <div className="mb-4"><Notice>{t('mt5Outbound.siteVsBridge')}</Notice></div>}
    {!alreadyPaired && !status.isLoading && !status.isError && <ol className="mb-4 list-inside list-decimal space-y-2 text-xs text-muted-foreground">
      <li>{t('mt5Outbound.stepDownload')}</li>
      <li>{t('mt5Outbound.stepPair')}</li>
      <li>{t('mt5Outbound.stepStart')}</li>
    </ol>}
    <label className="mb-3 block text-xs font-semibold text-foreground">{t('mt5Outbound.pcNameLabel')}
      <input value={pcName} onChange={e => setPcName(e.target.value)} maxLength={60} placeholder={t('mt5Outbound.pcNamePlaceholder')} data-testid="mt5-pairing-name"
        className="mt-1 block min-h-11 w-full max-w-md rounded-md border border-border bg-background px-3 text-sm font-normal" />
      <span className="mt-1 block text-[11px] font-normal text-muted-foreground">{t('mt5Outbound.pcNameHelp')}</span>
    </label>
    <div className="flex flex-wrap gap-3">
      <a href={downloadPath} download className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-foreground" data-testid="download-mt5-bridge"><Download size={14} />{t('mt5Outbound.download')}</a>
      <button type="button" disabled={pairing.isPending || !nameOk || !!code || !user?.id || status.isLoading || status.isError} onClick={createPairing} className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50" data-testid="create-mt5-pairing"><KeyRound size={14} />{pairing.isPending ? t('mt5Outbound.creating') : t(alreadyPaired ? 'mt5Outbound.anotherDevice' : 'mt5Outbound.createCode')}</button>
      <button type="button" onClick={() => status.refetch()} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"><RefreshCw size={14} />{t('mt5Outbound.refresh')}</button>
    </div>
    {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
    {code && <div className="mt-4 rounded-md border border-primary/25 bg-primary/5 p-4">
      <label htmlFor="mt5-pairing-code" className="mb-2 block text-xs font-semibold text-foreground">{t('mt5Outbound.privateCode')}</label>
      <div className="flex flex-wrap gap-2">
        <input id="mt5-pairing-code" type="password" value={code.pairingCode} readOnly autoComplete="off" className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 mono text-xs" onFocus={(event) => event.target.select()} />
        <button type="button" onClick={copyCode} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-foreground"><Copy size={13} />{copied ? t('mt5Outbound.copied') : t('mt5Outbound.copy')}</button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t('mt5Outbound.codeWarning')} {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</p>
    </div>}
    <div className="mt-4 space-y-3">
      {status.isError && <Notice tone="negative">{t('mt5Outbound.statusError')}</Notice>}
      {status.isLoading && <p className="text-xs text-muted-foreground">{t('mt5Outbound.loading')}</p>}
      {status.data && !status.data.devices.length && <p className="text-xs text-muted-foreground">{t('mt5Outbound.noDevices')}</p>}
      {status.data?.devices.map(device => {
        const recent = !status.isError && device.status === 'paired' && !!device.lastSeenAt
          && now - Date.parse(device.lastSeenAt) >= 0 && now - Date.parse(device.lastSeenAt) < 30_000;
        const identified = recent && device.installation?.status !== 'UNKNOWN'
          && !!device.installation?.checkedAt && now >= Date.parse(device.installation.checkedAt)
          && now - Date.parse(device.installation.checkedAt) <= 90_000;
        const proofAt = device.terminal?.checkedAt ? Date.parse(device.terminal.checkedAt) : NaN;
        const terminal = recent && Number.isFinite(proofAt) && now >= proofAt && now - proofAt <= 90_000
          ? device.terminal?.status ?? 'UNKNOWN' : 'UNKNOWN';
        return <div key={device.deviceId} className="rounded-md border border-border p-3" data-testid="mt5-device-diagnostics">
          <p className="text-xs font-semibold">{device.displayName?.trim() || t('mt5Execution.unnamed')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('mt5Outbound.lastSeen')}: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : '—'}</p>
          {!compact && <div className="mt-2 flex flex-wrap gap-2">
            <Badge tone={identified ? 'positive' : 'amber'}>{t(identified ? 'mt5Bridge.identified' : 'mt5Bridge.UNKNOWN')}</Badge>
            <Badge tone={terminal === 'READS_AVAILABLE' ? 'positive' : 'amber'}>{t(`mt5Terminal.${terminal}`)}</Badge>
          </div>}
          {!compact && <p className="mt-2 text-xs text-muted-foreground">{t('mt5Bridge.identityOnly')}</p>}
          {!compact && device.terminal?.checkedAt && <p className="mt-1 text-[10px] text-muted-foreground">{t('mt5Terminal.checkedAt')}: {new Date(device.terminal.checkedAt).toLocaleString()}</p>}
        </div>;
      })}
    </div>
    {status.data && status.data.devices.length > 0 && <div className="mt-5 border-t border-border pt-5"><Mt5ExecutionSelector
      devices={status.data.devices} selectedDeviceId={status.data.selectedDeviceId ?? null} showBotStatus={!compact}
      onSaved={() => { void status.refetch(); }} /></div>}
    {status.data && status.data.devices.length > 0 && <details className="mt-5 rounded-md border border-border p-3" data-testid="mt5-technical-details">
      <summary className="cursor-pointer text-xs font-semibold">{t('mt5Execution.technical')}</summary>
      <div className="mt-3 space-y-3">
      {status.data.devices.map((device) => {
        const recent = !status.isError && device.status === 'paired' && !!device.lastSeenAt &&
          now - Date.parse(device.lastSeenAt) >= 0 && now - Date.parse(device.lastSeenAt) < 30_000;
        return <div key={device.deviceId} className="rounded-md border border-border p-3" data-testid="mt5-bridge-installation">
          <p className="text-xs font-semibold text-foreground">{device.displayName?.trim() || t('mt5Execution.unnamed')}</p>
          <p className="mt-1 text-[10px] text-muted-foreground">{t('mt5Execution.deviceId')}:</p>
          <p className="break-all mono text-[10px] text-muted-foreground">{device.deviceId}</p>
          <p className="mt-1 text-[10px] text-muted-foreground">{t('mt5Execution.pairedOn')}: {new Date(device.pairedAt).toLocaleString()} · {t('mt5Outbound.lastSeen')}: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : '—'}</p>
          <div className="mt-2"><Badge tone={recent && ['CURRENT', 'COMPATIBLE'].includes(device.installation?.status ?? '') ? 'positive' : 'amber'}>
            {t(`mt5Bridge.${recent ? device.installation?.status ?? 'UNKNOWN' : 'UNKNOWN'}`)}
          </Badge></div>
          <p className="mt-2 text-xs text-muted-foreground">{t('mt5Bridge.release')}: {device.installation?.installedRelease ?? '—'} · {t('mt5Bridge.available')}: {device.installation?.expectedRelease ?? '—'}</p>
          {device.installation?.installedBuildId && <p className="mt-1 break-all mono text-[10px] text-muted-foreground">{device.installation.installedBuildId}</p>}
          {device.installation?.checkedAt && <p className="mt-1 text-[10px] text-muted-foreground">{t('mt5Bridge.lastHealth')}: {new Date(device.installation.checkedAt).toLocaleString()}</p>}
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t(recent && device.installation?.status === 'UPDATE_REQUIRED' ? 'mt5Bridge.requiredHelp' : recent && device.installation?.status === 'COMPATIBLE' ? 'mt5Bridge.compatibleHelp' : recent && device.installation?.status === 'CURRENT' ? 'mt5Bridge.currentHelp' : 'mt5Bridge.unknownHelp')}</p>
          {!!device.installation?.missingCapabilities.length && <p className="mt-1 break-all mono text-[10px] text-muted-foreground">{t('mt5Bridge.missing')}: {device.installation.missingCapabilities.join(', ')}</p>}
        </div>;
      })}
      </div>
    </details>}
    {showReadVerification && <Mt5ReadVerification key={status.data?.selectedDeviceId ?? 'unselected'}
      selectedDeviceId={status.isError ? null : status.data?.selectedDeviceId}
      terminal={status.data?.devices.find(d => d.deviceId === status.data?.selectedDeviceId)?.terminal}
      compact={compact} />}
    {!compact && <div className="mt-4"><Notice>{t('mt5Outbound.safety')}</Notice></div>}
  </section>;
}