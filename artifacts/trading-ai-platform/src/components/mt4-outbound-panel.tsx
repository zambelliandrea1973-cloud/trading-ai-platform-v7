import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import { useCreateMt4OutboundPairing, useGetMt4OutboundDeviceStatus, useLinkMt4DemoAccount, useSelectMt4OutboundDevice, type Mt5OutboundPairing } from '@workspace/api-client-react';
import { Copy, Download, KeyRound, Link2, RefreshCw } from 'lucide-react';
import { Badge, Notice, SectionLabel } from '@/components/common';
import { useI18n } from '@/lib/i18n';

const downloadPath = `${import.meta.env.BASE_URL}downloads/VectorAI-MT4-Bridge.zip?release=1.0.4`;

/** Read-only MT4 bridge: pairing, PC contact and DEMO account link. No order controls exist here. */
export function Mt4OutboundPanel({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useI18n();
  const { user } = useUser();
  const owner = useRef(user?.id);
  owner.current = user?.id;
  const status = useGetMt4OutboundDeviceStatus({
    query: { queryKey: ['mt4-outbound-device-status', user?.id], enabled: !!user?.id, refetchInterval: 5_000, staleTime: 0 },
  });
  const pairing = useCreateMt4OutboundPairing();
  const link = useLinkMt4DemoAccount();
  const selectDevice = useSelectMt4OutboundDevice();
  const [code, setCode] = useState<Mt5OutboundPairing | null>(null);
  const [deviceName, setDeviceName] = useState('PC MT4');
  const [createdAt, setCreatedAt] = useState(0);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [linkMessage, setLinkMessage] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => { setCode(null); setError(''); setLinkMessage(''); }, [user?.id]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!code) return;
    const consumed = status.data?.devices.some(device => Date.parse(device.pairedAt) >= createdAt);
    if (Date.parse(code.expiresAt) <= now || consumed) setCode(null);
  }, [code, now, createdAt, status.data]);

  async function createPairing() {
    setError(''); setCopied(false);
    const name = deviceName.trim();
    if (!name || name.length > 60) { setError(t('mt4Outbound.nameInvalid')); return; }
    const requester = user?.id;
    try {
      const result = await pairing.mutateAsync({ data: { displayName: name } });
      if (requester === owner.current) { setCreatedAt(Date.now()); setCode(result); }
    } catch {
      setError(t('mt4Outbound.pairingError'));
    } finally {
      pairing.reset();
    }
  }
  async function linkAccount() {
    setError(''); setLinkMessage('');
    try {
      const result = await link.mutateAsync();
      setLinkMessage(`${t('mt4Outbound.linked')}: ${result.accountId}`);
      void status.refetch();
    } catch (failure) {
      const data = (failure as { data?: { error?: unknown } })?.data;
      setError(typeof data?.error === 'string' ? data.error : t('mt4Outbound.statusError'));
    }
  }
  async function chooseDevice(deviceId: string) {
    setError(''); setLinkMessage('');
    try {
      await selectDevice.mutateAsync({ data: { deviceId } });
      await status.refetch();
    } catch (failure) {
      const data = (failure as { data?: { error?: unknown } })?.data;
      setError(typeof data?.error === 'string' ? data.error : t('mt4Outbound.selectError'));
    } finally {
      selectDevice.reset();
    }
  }
  async function copyCode() {
    if (!code) return;
    try { await navigator.clipboard.writeText(code.pairingCode); setCopied(true); } catch { /* the field stays selectable */ }
  }
  const secondsLeft = code ? Math.max(0, Math.ceil((Date.parse(code.expiresAt) - now) / 1000)) : 0;
  const selected = status.data?.devices.find(device => device.deviceId === status.data?.selectedDeviceId);
  const online = (lastSeen?: string | null) => !!lastSeen && now - Date.parse(lastSeen) >= 0 && now - Date.parse(lastSeen) < 30_000;

  return <section className="mb-5 panel p-5 md:p-6" data-testid="mt4-outbound-panel">
    <SectionLabel aside={<Badge tone="amber">{t('mt4Outbound.readOnly')}</Badge>}>{t('mt4Outbound.title')}</SectionLabel>
    {!compact && <p className="mb-4 text-sm leading-relaxed text-muted-foreground">{t('mt4Outbound.description')}</p>}
    <label htmlFor="mt4-device-name" className="mb-3 block max-w-md text-xs font-medium text-muted-foreground">
      {t('mt4Outbound.deviceName')}
      <input id="mt4-device-name" value={deviceName} maxLength={60} onChange={event => setDeviceName(event.target.value)}
        className="mt-1 block w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground" />
    </label>
    <div className="flex flex-wrap gap-3">
      <a href={downloadPath} download className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs font-semibold text-foreground" data-testid="download-mt4-bridge"><Download size={14} />{t('mt4Outbound.download')}</a>
      <button type="button" onClick={createPairing} disabled={pairing.isPending || !!code || !user?.id || status.isLoading || status.isError}
        className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50" data-testid="create-mt4-pairing">
        <KeyRound size={14} />{pairing.isPending ? t('mt4Outbound.creating') : t('mt4Outbound.createCode')}</button>
      <button type="button" onClick={() => status.refetch()} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-muted-foreground"><RefreshCw size={14} />{t('mt5Outbound.refresh')}</button>
    </div>
    {code && <div className="mt-4 rounded-md border border-primary/25 bg-primary/5 p-4">
      <label htmlFor="mt4-pairing-code" className="mb-2 block text-xs font-semibold text-foreground">{t('mt4Outbound.privateCode')}</label>
      <div className="flex flex-wrap gap-2">
        <input id="mt4-pairing-code" type="password" value={code.pairingCode} readOnly autoComplete="off" onFocus={event => event.target.select()}
          className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 mono text-xs" />
        <button type="button" onClick={copyCode} className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-xs text-foreground"><Copy size={13} />{copied ? t('mt4Outbound.copied') : t('mt4Outbound.copy')}</button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{t('mt4Outbound.expires')} {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</p>
    </div>}
    <div className="mt-4 space-y-2">
      {status.isError && <Notice tone="negative">{t('mt4Outbound.statusError')}</Notice>}
      {status.data && !status.data.devices.length && <p className="text-xs text-muted-foreground">{t('mt4Outbound.noDevices')}</p>}
      {status.data?.devices.map(device => <div key={device.deviceId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3" data-testid="mt4-device-status">
        <div>
          <p className="text-xs font-semibold">{device.displayName?.trim() || 'PC MT4'}</p>
          <p className="mt-1 text-[11px] text-muted-foreground">{t('mt4Outbound.lastSeen')}: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : '—'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={online(device.lastSeenAt) ? 'positive' : 'amber'}>{t(online(device.lastSeenAt) ? 'mt4Outbound.online' : 'mt4Outbound.offline')}</Badge>
          {status.data?.selectedDeviceId === device.deviceId
            ? <Badge tone="positive">{t('mt4Outbound.selected')}</Badge>
            : <button type="button" onClick={() => void chooseDevice(device.deviceId)}
                disabled={selectDevice.isPending || !online(device.lastSeenAt)}
                className="rounded-md border border-primary/40 px-3 py-1.5 text-xs font-semibold text-foreground disabled:opacity-50"
                data-testid="select-mt4-device">{t('mt4Outbound.select')}</button>}
        </div>
      </div>)}
    </div>
    {status.data && <div className="mt-4 rounded-md border border-border p-3">
      <p className="text-xs text-muted-foreground">{status.data.linkedAccountId
        ? <>{t('mt4Outbound.linkedAccount')}: <span className="mono text-foreground">{status.data.linkedAccountId}</span></>
        : t('mt4Outbound.noLinkedAccount')}</p>
      {!status.data.linkedAccountId && <button type="button" onClick={linkAccount} disabled={link.isPending || !selected || !online(selected.lastSeenAt)}
        className="mt-3 inline-flex items-center gap-2 rounded-md border border-primary/40 px-3 py-2 text-xs font-semibold text-foreground disabled:opacity-50" data-testid="link-mt4-account">
        <Link2 size={14} />{link.isPending ? t('mt4Outbound.linking') : t('mt4Outbound.link')}</button>}
      {linkMessage && <p className="mt-2 text-xs text-accent">{linkMessage}</p>}
    </div>}
    {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
  </section>;
}
