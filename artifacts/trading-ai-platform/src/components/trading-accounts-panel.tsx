import { useState } from "react";
import { useAuth } from "@clerk/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  assignAccountHistory, listTradingAccounts, listUnassignedAccountHistory,
  registerTradingAccount, useGetMt5OutboundDeviceStatus, customFetch,
} from "@workspace/api-client-react";
import { useI18n } from "@/lib/i18n";

export function TradingAccountsPanel() {
  const { userId, sessionId, sessionClaims, isLoaded } = useAuth();
  // Match the server's effective identity, not merely the visible Clerk user.
  const owner = sessionClaims?.userId ?? userId;
  if (!isLoaded || typeof owner !== "string" || !owner.trim()) return null;
  const scopeKey = JSON.stringify([sessionId, owner]);
  return <OwnedTradingAccounts key={scopeKey} ownerKey={scopeKey} />;
}

function OwnedTradingAccounts({ ownerKey }: { ownerKey: string }) {
  const { t } = useI18n();
  const client = useQueryClient();
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<"PAPER" | "DEMO">("PAPER");
  const [deviceId, setDeviceId] = useState("");
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const accountKey = ["trading-accounts", ownerKey];
  const unassignedKey = ["unassigned-history", ownerKey];
  const accounts = useQuery({ queryKey: accountKey, queryFn: () => listTradingAccounts(), refetchOnMount: "always" });
  const history = useQuery({ queryKey: unassignedKey, queryFn: () => listUnassignedAccountHistory(), refetchOnMount: "always" });
  const devices = useGetMt5OutboundDeviceStatus({ query: { queryKey: ["account-devices", ownerKey] } });
  const account = accounts.data?.find(a => a.id === selected);
  const headers = { "x-trading-account-id": selected };
  const ledgerKey = ["account-memory", ownerKey, selected];
  const ledger = useQuery({
    queryKey: ledgerKey, enabled: !!account,
    queryFn: ({ signal }) => customFetch<Array<{ id: number; symbol: string; externalId: string }>>(
      `${import.meta.env.BASE_URL}api/decision-memory/recent`, { headers, signal }),
    refetchOnMount: "always",
  });
  const register = useMutation({
    mutationFn: () => registerTradingAccount({ displayName: name, mode, ...(mode === "DEMO" ? { deviceId } : {}) }),
    onSuccess: async created => {
      await client.invalidateQueries({ queryKey: accountKey });
      setSelected(created.id); setName(""); setPendingId(null); setConfirmed(false);
    },
  });
  const assign = useMutation({
    mutationFn: () => {
      if (!account || !confirmed || pendingId == null) throw new Error(t("accounts.confirmRequired"));
      return assignAccountHistory({ recordId: pendingId, confirm: true }, { headers });
    },
    onSuccess: async () => {
      setPendingId(null); setConfirmed(false);
      await Promise.all([
        client.invalidateQueries({ queryKey: unassignedKey }),
        client.invalidateQueries({ queryKey: ["account-memory", ownerKey] }),
      ]);
    },
  });
  const field = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm";
  const issue = accounts.error || history.error || ledger.error || register.error || assign.error;
  return <section className="panel mb-5 space-y-4 p-5 md:p-6" data-testid="trading-accounts-panel">
    <h2 className="text-lg font-semibold">{t("accounts.title")}</h2>
    <p className="text-xs text-muted-foreground">{t("accounts.scope")}</p>
    {issue && <p role="alert" className="text-sm text-destructive">{t("accounts.error")}</p>}
    <label className="block space-y-1 text-sm">
      <span>{t("accounts.select")}</span>
      <select className={field} value={account ? selected : ""} data-testid="select-trading-account"
        onChange={event => {
          // Cancel in-flight previous-account reads and drop their cache before
          // changing the query key. Never show placeholder data from that scope.
          void client.cancelQueries({ queryKey: ["account-memory", ownerKey] });
          client.removeQueries({ queryKey: ["account-memory", ownerKey] });
          setSelected(event.target.value); setPendingId(null); setConfirmed(false);
        }}>
        <option value="">{t("accounts.selectRequired")}</option>
        {accounts.data?.map(a => <option key={a.id} value={a.id}>
          {a.displayName} · {a.mode} · {a.venue}{a.externalAccountId ? ` · ${a.externalAccountId}` : ""}
        </option>)}
      </select>
    </label>
    <form className="grid items-end gap-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); register.mutate(); }}>
      <label className="space-y-1 text-sm"><span>{t("accounts.name")}</span>
        <input required maxLength={80} className={field} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="space-y-1 text-sm"><span>{t("accounts.mode")}</span>
        <select className={field} value={mode} onChange={e => setMode(e.target.value as "PAPER" | "DEMO")}>
          <option value="PAPER">{t("accounts.paper")}</option><option value="DEMO">{t("accounts.demo")}</option>
        </select></label>
      {mode === "DEMO" && <label className="space-y-1 text-sm"><span>{t("accounts.device")}</span>
        <select required className={field} value={deviceId} onChange={e => setDeviceId(e.target.value)}>
          <option value="">{t("accounts.selectRequired")}</option>
          {devices.data?.devices.map(d => <option key={d.deviceId} value={d.deviceId}>{d.displayName || d.deviceId}</option>)}
        </select></label>}
      <button className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
        type="submit" disabled={register.isPending || !name.trim()} data-testid="button-register-account">
        {register.isPending ? t("accounts.working") : t("accounts.register")}
      </button>
    </form>
    <p className="text-xs text-muted-foreground">{t("accounts.noOrders")}</p>
    <div className="border-t border-border pt-4">
      <h3 className="text-sm font-semibold">{t("accounts.legacy")}</h3>
      <p className="my-2 text-xs text-muted-foreground">{t("accounts.legacyScope")}</p>
      {history.isPending ? <p>{t("accounts.working")}</p> : !history.data?.length
        ? <p className="text-xs text-muted-foreground">{t("accounts.none")}</p>
        : <ul className="space-y-2">{history.data.map(row => <li key={row.id} className="flex items-center justify-between gap-3 text-sm">
          <span>#{row.id} · {row.symbol} · {new Date(row.createdAt).toLocaleDateString()}</span>
          <button type="button" disabled={!account || assign.isPending} className="rounded border border-border px-3 py-1"
            onClick={() => { setPendingId(row.id); setConfirmed(false); }}>{t("accounts.assign")}</button>
        </li>)}</ul>}
      {pendingId != null && account && <div className="mt-3 space-y-3 rounded border border-primary/50 p-3" role="group">
        <p className="text-sm">#{pendingId} → {account.displayName} · {account.mode}</p>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
          <span>{t("accounts.confirm")}</span>
        </label>
        <button type="button" disabled={!confirmed || assign.isPending} className="rounded bg-primary px-3 py-2 text-sm text-primary-foreground"
          onClick={() => assign.mutate()} data-testid="button-confirm-account-history">{t("accounts.confirmAction")}</button>
        <button type="button" className="ml-3 text-sm" onClick={() => setPendingId(null)}>{t("accounts.cancel")}</button>
      </div>}
    </div>
    {account && <div className="border-t border-border pt-4" data-testid="account-scoped-memory">
      <h3 className="text-sm font-semibold">{t("accounts.assigned")} · {account.displayName}</h3>
      {ledger.isPending ? <p>{t("accounts.working")}</p>
        : <ul className="mt-2 space-y-1 text-xs">{ledger.data?.map(row => <li key={row.id}>#{row.id} · {row.symbol} · {row.externalId}</li>)}</ul>}
    </div>}
  </section>;
}
