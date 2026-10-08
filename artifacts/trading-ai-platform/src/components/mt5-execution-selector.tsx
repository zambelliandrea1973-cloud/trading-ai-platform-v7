import { useEffect, useRef, useState } from 'react';
import { useUser } from '@clerk/react';
import {
  useRenameMt5Device, useSelectMt5ExecutionDevice, type Mt5OutboundDeviceStatus,
} from '@workspace/api-client-react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '@/lib/i18n';
import { Badge, Notice } from './common';

function DeviceChoice({ device, selected, onSaved }: {
  device: Mt5OutboundDeviceStatus; selected: boolean; onSaved: () => void;
}) {
  const { t } = useI18n();
  const { user } = useUser();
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
  const online = device.status === 'paired' && !!device.lastSeenAt &&
    Date.now() - Date.parse(device.lastSeenAt) < 30_000;
  const busy = rename.isPending || select.isPending;
  const label = device.displayName || `${t('mt5Execution.pc')} ${device.deviceId.slice(0, 8)}`;
  async function saveName() {
    const submittingOwner = user?.id;
    setError(''); setMessage('');
    try {
      await rename.mutateAsync({ data: { deviceId: device.deviceId, displayName: name.trim() } });
      if (submittingOwner === owner.current) { setMessage(t('mt5Execution.nameSaved')); onSaved(); }
    } catch { if (submittingOwner === owner.current) setError(t('mt5Execution.saveError')); }
  }
  async function selectPc() {
    const submittingOwner = user?.id;
    setError(''); setMessage('');
    try {
      await select.mutateAsync({ data: { deviceId: device.deviceId } });
      if (submittingOwner !== owner.current) return;
      setConfirming(false); setMessage(t('mt5Execution.selectedSaved')); onSaved();
      // Verification belongs to the selected PC, not to the previous PC.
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
  return <div className="rounded-md border border-border p-3" data-testid={`mt5-pc-${device.deviceId}`}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm font-semibold">{label}</p>
      <div className="flex gap-2">
        {selected && <Badge tone="positive">{t('mt5Execution.selected')}</Badge>}
        <Badge tone={online ? 'positive' : 'amber'}>{t(online ? 'mt5Outbound.polling' : 'mt5Outbound.offline')}</Badge>
      </div>
    </div>
    <p className="mb-2 break-all mono text-[10px] text-muted-foreground">{device.deviceId}</p>
    <div className="flex flex-wrap gap-2">
      <label className="min-w-0 flex-1 text-xs text-muted-foreground">
        {t('mt5Execution.name')}
        <input value={name} onChange={event => setName(event.target.value)} maxLength={60}
          placeholder={t('mt5Execution.nameExample')} data-testid={`mt5-pc-name-${device.deviceId}`}
          className="mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm text-foreground" />
      </label>
      <button type="button" onClick={saveName} disabled={busy || !name.trim() || name.trim() === device.displayName}
        data-testid={`mt5-pc-save-${device.deviceId}`}
        className="mt-5 min-h-11 rounded-md border border-border px-3 text-xs disabled:opacity-50">{t('mt5Execution.saveName')}</button>
    </div>
    {!selected && device.status === 'paired' && <button type="button" onClick={() => { setError(''); setConfirming(true); }}
      disabled={busy || !online} data-testid={`mt5-pc-select-${device.deviceId}`}
      className="mt-3 min-h-11 rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground disabled:opacity-50">
      {t('mt5Execution.usePc')}
    </button>}
    {confirming && !selected && <div className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-3">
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
    {message && <p role="status" className="mt-3 text-xs text-accent">{message}</p>}
  </div>;
}

export function Mt5ExecutionSelector({ devices, selectedDeviceId, onSaved }: {
  devices: Mt5OutboundDeviceStatus[]; selectedDeviceId: string | null; onSaved: () => void;
}) {
  const { t } = useI18n();
  const { user } = useUser();
  return <div className="mt-5 space-y-3 border-t border-border pt-5" data-testid="mt5-execution-selector">
    <h3 className="text-sm font-semibold">{t('mt5Execution.title')}</h3>
    <p className="text-xs leading-relaxed text-muted-foreground">{t('mt5Execution.description')}</p>
    <Notice>{t('mt5Execution.safety')}</Notice>
    {!selectedDeviceId && devices.length > 1 && <Notice tone="negative">{t('mt5Execution.choose')}</Notice>}
    {devices.map(device => <DeviceChoice key={`${user?.id}:${device.deviceId}`} device={device}
      selected={selectedDeviceId === device.deviceId} onSaved={onSaved} />)}
  </div>;
}
