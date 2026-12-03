import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import {
  getGetBertoDemoExecutionQueryKey, useGetBertoDemoExecution, useRenameMt5Device,
  useSelectMt5ExecutionDevice, type Mt5OutboundDeviceStatus,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Monitor } from 'lucide-react';
import { useI18n } from '@/lib/i18n';
import { Badge, Notice } from './common';
import { InfoButton } from './info-button';

export function isDeviceOnline(device: Mt5OutboundDeviceStatus, now = Date.now()) {
  const age = now - Date.parse(device.lastSeenAt ?? "");
  return device.status === 'paired' && Number.isFinite(age) && age >= 0 && age < 30_000;
}

export function useDeviceLabel() {
  const { t, locale } = useI18n();
  return (device: Mt5OutboundDeviceStatus) => {
    const name = device.displayName?.trim();
    if (name) return name;
    const d = new Date(device.pairedAt);
    const date = Number.isNaN(d.getTime()) ? '' : ` · ${t('mt5Execution.pairedOn')} ${d.toLocaleDateString(locale === 'en' ? 'en-GB' : 'it-IT')}`;
    return `${t('mt5Execution.unnamed')}${date}`;
  };
}

function DeviceChoice({ device, selected, onSaved }: {
  device: Mt5OutboundDeviceStatus; selected: boolean; onSaved: () => void;
}) {
  const { t } = useI18n();
  const { user } = useUser();
  const labelOf = useDeviceLabel();
  const owner = useRef(user?.id);
  owner.current = user?.id;
  const queryClient = useQueryClient();
  const [name, setName] = useState(device.displayName ?? '');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const rename = useRenameMt5Device();
  const select = useSelectMt5ExecutionDevice();
  useEffect(() => { setName(device.displayName ?? ''); }, [device.displayName]);
  const online = isDeviceOnline(device);
  const busy = rename.isPending || select.isPending;
  const label = labelOf(device);
  const trimmed = name.trim();
  const nameValid = trimmed.length >= 1 && trimmed.length <= 60;
  async function saveName() {
    const submittingOwner = user?.id;
    setError(''); setMessage('');
    if (!nameValid) { setError(t('mt5Execution.nameRequired')); return; }
    try {
      await rename.mutateAsync({ data: { deviceId: device.deviceId, displayName: trimmed } });
      if (submittingOwner === owner.current) { setMessage(t('mt5Execution.nameSaved')); onSaved(); }
    } catch { if (submittingOwner === owner.current) setError(t('mt5Execution.saveError')); }
  }
  async function selectPc() {
    const submittingOwner = user?.id;
    setError(''); setMessage('');
    try {
      await select.mutateAsync({ data: { deviceId: device.deviceId } });
      if (submittingOwner !== owner.current) return;
      setConfirming(false); setMessage(`${t('mt5Execution.savedNamed')}${label}. ${t('mt5Execution.selectedSaved')}`); onSaved();
      await queryClient.invalidateQueries({ predicate: query => {
        const key = JSON.stringify(query.queryKey);
        return /mt5|berto-execution|strategy-demo/.test(key);
      } });
    } catch (failure) {
      if (submittingOwner === owner.current) {
        const detail = failure as { data?: { error?: string } };
        setError(detail.data?.error || t('mt5Execution.selectError'));
      }
    }
  }
  const canSelect = !selected && device.status === 'paired';
  return <div className={`rounded-md border p-4 ${selected ? 'border-primary/50 bg-primary/5' : 'border-border'}`} data-testid={`mt5-pc-${device.deviceId}`}>
    <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <Monitor size={16} className="shrink-0 text-muted-foreground" />
        <p className="break-words text-base font-semibold" data-testid={`mt5-pc-label-${device.deviceId}`}>{label}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {selected && <Badge tone="positive">{t('mt5Execution.selected')}</Badge>}
        <Badge tone={online ? 'positive' : 'amber'}>{device.status === 'revoked' ? t('mt5Outbound.revoked') : t(online ? 'mt5Outbound.polling' : 'mt5Outbound.offline')}</Badge>
      </div>
    </div>
    {!device.displayName?.trim() && <p className="mb-2 text-xs text-muted-foreground">{t('mt5Execution.renameUnnamed')}</p>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
        {t('mt5Execution.name')}
        <input value={name} onChange={event => setName(event.target.value)} maxLength={60}
          placeholder={t('mt5Execution.nameExample')} data-testid={`mt5-pc-name-${device.deviceId}`}
          className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground" />
      </label>
      <button type="button" onClick={saveName} disabled={busy || !nameValid || trimmed === (device.displayName ?? '')}
        data-testid={`mt5-pc-save-${device.deviceId}`}
        className="min-h-11 rounded-md border border-border px-3 text-xs disabled:opacity-50">{t('mt5Execution.saveName')}</button>
    </div>
    {canSelect && <button type="button" onClick={() => { setError(''); setConfirming(true); }}
      disabled={busy || !online} data-testid={`mt5-pc-select-${device.deviceId}`}
      className="mt-3 min-h-11 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50">
      {t('mt5Execution.usePc')}
    </button>}
    {canSelect && !online && <p className="mt-2 text-[11px] text-muted-foreground">{t('mt5Execution.offlineCannot')}</p>}
    {device.status === 'revoked' && <p className="mt-2 text-[11px] text-muted-foreground">{t('mt5Execution.revokedCannot')}</p>}
    {confirming && canSelect && <div className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-3">
      <p className="mb-1 text-sm font-semibold">{t('mt5Execution.confirmNamed')}{label}</p>
      <p className="mb-3 text-xs leading-relaxed">{t('mt5Execution.confirm')}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={selectPc} disabled={busy || !online}
          data-testid={`mt5-pc-confirm-${device.deviceId}`}
          className="min-h-11 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50">
          {busy ? t('mt5Execution.checking') : t('mt5Execution.confirmButton')}
        </button>
        <button type="button" onClick={() => setConfirming(false)} disabled={busy}
          className="min-h-11 rounded-md border border-border px-3 text-xs">{t('mt5Execution.cancel')}</button>
      </div>
    </div>}
    {error && <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>}
    {message && <p role="status" className="mt-3 flex items-start gap-1 text-xs text-accent"><Check size={13} className="mt-0.5 shrink-0" />{message}</p>}
  </div>;
}

function MasterSummary({ devices, selectedDeviceId }: { devices: Mt5OutboundDeviceStatus[]; selectedDeviceId: string | null }) {
  const { t, locale } = useI18n();
  const labelOf = useDeviceLabel();
  const master = devices.find(d => d.deviceId === selectedDeviceId);
  const online = master ? isDeviceOnline(master) : false;
  let note = t('mt5Execution.noMaster'); let tone: 'amber' | 'positive' = 'amber';
  if (selectedDeviceId && !master) note = t('mt5Execution.masterMissing');
  else if (master?.status === 'revoked') note = t('mt5Execution.masterRevoked');
  else if (master && !online) note = t('mt5Execution.masterOffline');
  else if (master) { note = t('mt5Execution.masterOnline'); tone = 'positive'; }
  const loc = locale === 'en' ? 'en-GB' : 'it-IT';
  return <div className={`rounded-md border-2 p-4 md:p-5 ${tone === 'positive' ? 'border-primary/50 bg-primary/5' : 'border-amber-500/40'}`} data-testid="mt5-master-summary">
    <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('mt5Execution.masterTitle')}</p>
    <p className="break-words text-xl font-semibold" data-testid="mt5-master-name">{master ? labelOf(master) : '—'}</p>
    <p className="mt-1 text-sm text-muted-foreground">{note}</p>
    {master?.lastSeenAt && <p className="mt-1 text-[11px] text-muted-foreground">{t('mt5Outbound.lastSeen')}: {new Date(master.lastSeenAt).toLocaleString(loc)}</p>}
  </div>;
}

function BertoExecutionStatus() {
  const { t } = useI18n();
  const { user } = useUser();
  const berto = useGetBertoDemoExecution({ query: {
    queryKey: [...getGetBertoDemoExecutionQueryKey(), user?.id], enabled: !!user?.id, refetchInterval: 5000, retry: false } });
  const active = !!berto.data?.enabled;
  return <div className="mt-3 border-t border-border pt-3 text-xs" data-testid="mt5-berto-state">
    <span className="font-semibold">{t('mt5Execution.bertoStatus')}: </span>
    {berto.isError || !berto.data ? t('mt5Execution.bertoUnknown') : <>{t(active ? 'mt5Execution.bertoActive' : 'mt5Execution.bertoInactive')} <span className="mono text-[10px] text-muted-foreground">({berto.data.phase})</span></>}
    <InfoButton className="ml-2 align-middle" title={t('mt5Execution.bertoStatus')} testId="button-info-mt5-berto-note"><p>{t('mt5Execution.bertoNote')}</p></InfoButton>
  </div>;
}

export function Mt5ExecutionSelector({ devices, selectedDeviceId, onSaved, showBotStatus = true }: {
  devices: Mt5OutboundDeviceStatus[]; selectedDeviceId: string | null; onSaved: () => void; showBotStatus?: boolean;
}) {
  const { t } = useI18n();
  const { user } = useUser();
  const selected = devices.find(d => d.deviceId === selectedDeviceId);
  const others = devices.filter(d => d.deviceId !== selected?.deviceId);
  const row = (d: Mt5OutboundDeviceStatus) => <DeviceChoice key={`${user?.id}:${d.deviceId}`} device={d}
    selected={selectedDeviceId === d.deviceId} onSaved={onSaved} />;
  return <div className="space-y-4" data-testid="mt5-execution-selector">
    <div className="flex flex-wrap items-center gap-2"><h3 className="text-sm font-semibold">{t(showBotStatus ? 'mt5Execution.title' : 'system.masterPc')}</h3>
      {showBotStatus && <InfoButton title={t('mt5Execution.title')} testId="button-info-mt5-selector"><p>{t('mt5Execution.description')}</p><p>{t('mt5Execution.safety')}</p></InfoButton>}</div>
    <MasterSummary devices={devices} selectedDeviceId={selectedDeviceId} />
    {showBotStatus && <BertoExecutionStatus />}
    {!selectedDeviceId && devices.length > 1 && <Notice tone="negative">{t('mt5Execution.choose')}</Notice>}
    {selected && row(selected)}
    {others.length > 0 && <p className="pt-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('mt5Execution.otherPcs')}</p>}
    <div className="grid gap-3 lg:grid-cols-2">{others.map(row)}</div>
  </div>;
}
