import { useState } from "react";
import { Link } from "wouter";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetBotOperationsQueryKey, useControlBotOperation, useGetBotOperations } from "@workspace/api-client-react";
import type { BertoMt4Execution, BotOperation, BotOperationChannel, BotOperationInputAction } from "@workspace/api-client-react";
import { Badge, Notice } from "@/components/common";
import { InfoButton } from "@/components/info-button";
import { useObservationClock } from "@/hooks/use-observation-clock";
import { useI18n } from "@/lib/i18n";
import { botOperationSourceIssue, botToggleIsDisabled, currentBotOperation } from "@/lib/bot-operation-evidence";

type Channel = "DEMO" | "PAPER";
type Tone = "positive" | "amber" | "negative" | "neutral" | "teal";
const FRESH_MS = 30_000;

function errText(e: unknown) {
  const err = e as { status?: number; message?: string; data?: { error?: string; message?: string } | string } | null;
  const d = err?.data; const detail = typeof d === "string" ? d : d?.error ?? d?.message;
  return [err?.status ? `HTTP ${err.status}` : null, detail ?? err?.message].filter(Boolean).join(" · ");
}

function phaseTone(c: BotOperationChannel, fresh: boolean): Tone {
  if (!fresh) return "neutral";
  if (c.sourceStatus === "MIGRATION_REQUIRED") return "negative";
  switch (c.phase) {
    case "ACTIVE": return "positive";
    case "WAITING": case "CLOSING": case "UNVERIFIED": return "amber";
    case "UNAVAILABLE": return "negative";
    case "EXTERNAL": return "teal";
    default: return "neutral";
  }
}

/** Shared DEMO/PAPER operations panel. Broker actions stay confirmed; PAPER start is a direct command. */
export function BotOperationsPanel({ channel, deviceId, deviceLabel }: { channel: Channel; deviceId?: string | null; deviceLabel?: string }) {
  const { user } = useUser();
  return <BotOperationsInner key={`${user?.id ?? "anon"}:${channel}`} channel={channel} ownerId={user?.id ?? null} deviceId={deviceId ?? null} deviceLabel={deviceLabel} />;
}

function BotOperationsInner({ channel, ownerId, deviceId, deviceLabel }: { channel: Channel; ownerId: string | null; deviceId: string | null; deviceLabel?: string }) {
  const { t, locale } = useI18n();
  const raw = t as unknown as (k: string) => string | undefined;
  const tx = (k: string, fb?: string) => raw(k) ?? fb ?? k;
  const loc = locale === "en" ? "en-GB" : "it-IT";
  const qc = useQueryClient();
  const now = useObservationClock();
  const queryKey = [...getGetBotOperationsQueryKey(), ownerId];
  const q = useGetBotOperations({ query: { queryKey, enabled: !!ownerId, refetchInterval: 10_000, staleTime: 0, retry: false } });
  const ctl = useControlBotOperation({ mutation: { retry: false } });
  const [pending, setPending] = useState<{ bot: BotOperation; action: BotOperationInputAction } | null>(null);
  const [demoAck, setDemoAck] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; report?: BertoMt4Execution; botId: string } | null>(null);

  // Cached owner-scoped actions may still offer protective pause/close, never start.
  const data = q.data;
  const checkedAge = now - Date.parse(data?.checkedAt ?? "");
  const fresh = !!data && !q.isError && q.dataUpdatedAt > 0 && now - q.dataUpdatedAt < FRESH_MS &&
    Number.isFinite(checkedAge) && checkedAge >= -1_000 && checkedAge < FRESH_MS;
  const fmt = (v: string | null | undefined) => v ? new Intl.DateTimeFormat(loc, { dateStyle: "short", timeStyle: "medium", timeZone: "Europe/Rome" }).format(new Date(v)) : tx("ops.na");

  const run = (bot: BotOperation, action: BotOperationInputAction) => {
    if (ctl.isPending || ((!fresh || q.isError) && !["pause", "close"].includes(action))) return;
    setMsg(null);
    const body = { action, ...(channel === "DEMO" && (action === "start" || action === "close") ? { confirmDemo: true } : {}),
      ...(action === "verify" && bot.terminal === "MT5" && deviceId ? { deviceId } : {}) };
    ctl.mutate({ botId: bot.id, channel, data: body }, {
      onSuccess: (r) => {
        setMsg({ ok: true, botId: bot.id, text: tx(`ops.receipt.${action}`), report: r.verification });
        setPending(null); setDemoAck(false);
      },
      onError: (e) => { setMsg({ ok: false, botId: bot.id, text: `${tx("ops.error")} ${errText(e)}` }); setPending(null); setDemoAck(false); },
      onSettled: () => {
        void qc.invalidateQueries({ queryKey: getGetBotOperationsQueryKey() });
        if (ownerId) void qc.invalidateQueries({ predicate: (x) => x.queryKey.includes(ownerId) });
      },
    });
  };

  const click = (bot: BotOperation, action: BotOperationInputAction) => {
    if (action === "close" || (channel === "DEMO" && (action === "start" || action === "pause"))) {
      setPending({ bot, action }); setDemoAck(false); setMsg(null); return;
    }
    run(bot, action);
  };

  const btn = "min-h-10 rounded-md px-3 text-xs font-semibold disabled:border-border disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100";

  return <div className="min-w-0 space-y-3" data-testid={`panel-bot-operations-${channel.toLowerCase()}`}>
    <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-secondary/25 p-3 text-[11px]">
      <Badge tone={channel === "DEMO" ? "teal" : "neutral"}>{channel === "DEMO" ? tx("ops.channelDemo") : tx("ops.channelPaper")}</Badge>
      <span className="text-muted-foreground">{tx(channel === "DEMO" ? "ops.leadDemo" : "ops.leadPaper")}</span>
      <span className="ml-auto flex items-center gap-2" data-testid="status-ops-freshness">
        <Badge tone={q.isError ? "negative" : fresh ? "neutral" : "amber"}>{q.isError ? tx("ops.readError") : fresh ? tx("ops.fresh") : tx("ops.stale")}</Badge>
        <span className="mono text-muted-foreground">{data ? `${tx("ops.checkedAt")} ${fmt(data.checkedAt)}` : ""}</span>
        <InfoButton title={tx("ops.title")} testId={`button-info-ops-${channel.toLowerCase()}`}><p>{tx("ops.info")}</p><p>{tx("ops.receiptInfo")}</p><p>{tx("ops.liveOff")}</p></InfoButton>
      </span>
    </div>

    {q.isLoading && <div className="space-y-2" aria-busy="true"><div className="skeleton h-16" /><div className="skeleton h-16" /></div>}
    {q.isError && <div role="alert" className="space-y-2" data-testid="status-ops-error">
      <Notice tone="negative"><span>{tx("ops.readErrorLong")} <span className="mono">{errText(q.error)}</span></span></Notice>
      <button type="button" onClick={() => void q.refetch()} className={`${btn} border border-border text-foreground`} data-testid="button-ops-retry">{tx("ops.retry")}</button>
    </div>}
    {data && data.bots.length === 0 && <p className="rounded-md border border-dashed border-border p-4 text-xs text-muted-foreground">{tx("ops.empty")}</p>}

    {data && <ul className="grid min-w-0 gap-2 lg:grid-cols-2">
      {data.bots.filter(bot => channel === "PAPER" || bot.nativeIntegration !== "NONE").map((bot) => {
        const recorded = bot.channels.find((x) => x.channel === channel);
        const c = recorded ? currentBotOperation(recorded, now) : undefined;
        const slug = bot.id.toLowerCase();
        const capabilityOnly = channel === "DEMO" && (bot.nativeIntegration === "EXTERNAL" || bot.nativeIntegration === "NONE");
        const mismatch = c?.sourceStatus === "MIGRATION_REQUIRED";
        const actions = (["start", "pause", "close", "verify"] as const).filter((a) =>
          c?.actions.includes(a) && !(a === "verify" && bot.terminal === "MT5" && !deviceId));
        const blindVerifyHidden = (c?.actions ?? []).includes("verify") && bot.terminal === "MT5" && !deviceId;
        const lastCycle = c?.lastCycleAt; const ageS = lastCycle ? Math.max(0, Math.round((now - Date.parse(lastCycle)) / 1000)) : null;
        const sourceIssue = botOperationSourceIssue(c?.reason);
        const messageIssue = msg?.botId === bot.id && !msg.ok ? botOperationSourceIssue(msg.text) : null;
        return <li key={bot.id} className={`flex min-w-0 flex-col rounded-md border p-3 ${mismatch ? "border-destructive/50 bg-destructive/5" : "border-border bg-background/40"}`} data-testid={`card-ops-${slug}`}>
          <div className="flex min-h-12 flex-wrap items-start gap-2">
            <span className="mono text-sm font-bold text-foreground">{bot.name}</span>
            <Badge tone="neutral">{bot.terminal}</Badge>
            <Badge tone={channel === "DEMO" ? "teal" : "neutral"}>{channel}</Badge>
            <span className="ml-auto" data-testid={`status-ops-phase-${slug}`}>
              {!c ? <Badge tone="neutral">{tx("ops.noChannel")}</Badge>
                : capabilityOnly ? <Badge tone="teal">{tx(`ops.integration.${bot.nativeIntegration}`)}</Badge>
                : <Badge tone={phaseTone(c, fresh)}>{tx(`ops.phase.${c.phase}`, c.phase)}{!fresh ? ` · ${tx("ops.notCurrent")}` : ""}</Badge>}
            </span>
          </div>
          {c && <dl className="mt-2 grid grid-cols-2 auto-rows-[minmax(3rem,auto)] gap-x-3 gap-y-1 text-[11px]">
            <div><dt className="text-muted-foreground">{tx("ops.strategyPhase")}</dt><dd className="mono break-words text-foreground">{c.strategyPhase ?? tx("ops.na")}</dd></div>
            <div><dt className="text-muted-foreground">{tx("ops.source")}</dt><dd className="mono text-foreground">{tx(`ops.sourceStatus.${c.sourceStatus}`, c.sourceStatus)}</dd></div>
            <div><dt className="text-muted-foreground">{tx("ops.lastCycle")}</dt><dd className="mono text-foreground">{fmt(lastCycle)}{ageS != null ? ` (${ageS}s)` : ""}</dd></div>
            <div><dt className="text-muted-foreground">{tx("ops.lastVerified")}</dt><dd className="mono text-foreground">{fmt(c.lastVerifiedAt)}</dd></div>
          </dl>}
          {c?.reason && <div className="mt-2 flex min-h-8 items-start justify-between gap-2 text-[11px]">
            <p className={sourceIssue ? "text-amber" : "text-muted-foreground"}>{sourceIssue ? tx(`ops.issue.${sourceIssue}`) : tx("ops.reasonAvailable")}</p>
            <InfoButton title={tx("ops.reasonTitle")} testId={`button-ops-reason-${slug}`}><p className="mono break-words">{c.reason}</p></InfoButton>
          </div>}
          {c && c.pauseBehavior !== "NONE" && <p className="mt-2 text-[11px] text-muted-foreground">{tx(`ops.pause.${c.pauseBehavior}`)}</p>}
          {capabilityOnly && <p className="mt-2 text-[11px] text-muted-foreground">{tx(`ops.integrationHelp.${bot.nativeIntegration}`)}</p>}
          {mismatch && c && <div className="mt-2" data-testid={`status-ops-mismatch-${slug}`}><Notice tone="negative"><span>
            {tx("ops.mismatch")} {tx("ops.assigned")}: <b className="mono">{bot.terminal}</b> · {tx("ops.recorded")}: <b className="mono">{c.recordedTerminal ?? tx("ops.na")}</b>. {tx("ops.mismatchFix")}
          </span></Notice></div>}
          {c?.sourceStatus === "UNVERIFIED" && <p className="mt-2 text-[11px] text-amber">{tx("ops.sourceUnverified")}</p>}
          {blindVerifyHidden && <p className="mt-2 text-[11px] text-muted-foreground">{tx("ops.verifyNeedsDevice")}</p>}

          <div className="mt-auto pt-3">
          {sourceIssue && <Link href="/system" className="mb-2 inline-flex min-h-10 items-center text-xs font-semibold text-primary underline underline-offset-4" data-testid={`link-ops-source-${slug}`}>{tx("ops.openConnections")}</Link>}
          {actions.length > 0 && <div className="grid grid-cols-2 gap-2">
            {actions.map((a) => <button key={a} type="button" disabled={ctl.isPending || pending?.bot.id === bot.id ||
              (a === "start" || a === "pause" ? botToggleIsDisabled(a, c?.enabled) : false) ||
              (!fresh && !["pause", "close"].includes(a))} onClick={() => click(bot, a)}
              className={`${btn} ${a === "start" ? "bg-primary text-primary-foreground" : a === "close" ? "border border-destructive/60 text-destructive" : "border border-border text-foreground"}`}
              data-testid={`button-ops-${a}-${slug}`}>{tx(`ops.action.${a}`)}{a === "verify" && bot.terminal === "MT5" && deviceLabel ? ` · ${deviceLabel}` : ""}</button>)}
          </div>}
          {actions.length > 0 && !fresh && <p className="mt-1 text-[10px] text-muted-foreground">{tx("ops.disabledStale")}</p>}
          </div>

          {pending?.bot.id === bot.id && <div role="alertdialog" aria-labelledby={`ops-confirm-${slug}`} className="mt-3 rounded-md border border-primary/50 bg-background p-3" data-testid={`dialog-ops-confirm-${slug}`}>
            <p id={`ops-confirm-${slug}`} className="text-xs font-bold text-foreground">{tx(`ops.confirm.${pending.action}`)}</p>
            <p className="mono mt-1 text-[11px] text-foreground">{bot.name} · {channel} · {bot.terminal}</p>
            <p className="mt-1 text-[11px] text-muted-foreground">{tx(channel === "DEMO" ? "ops.confirmDemoBody" : "ops.confirmPaperBody")}</p>
            {pending.action === "pause" && c && <p className="mt-1 text-xs text-amber">{tx(`ops.pause.${c.pauseBehavior}`)}</p>}
            {channel === "DEMO" && <label className="mt-2 flex items-start gap-2 text-[11px] text-foreground">
              <input type="checkbox" checked={demoAck} onChange={(e) => setDemoAck(e.target.checked)} className="mt-0.5" data-testid={`checkbox-ops-demo-${slug}`} />
              <span>{tx("ops.demoAck")}</span></label>}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" disabled={ctl.isPending || (!fresh && pending.action === "start") || (channel === "DEMO" && !demoAck)} onClick={() => run(bot, pending.action)} className={`${btn} bg-primary text-primary-foreground`} data-testid={`button-ops-confirm-${slug}`}>{ctl.isPending ? tx("ops.sending") : tx("ops.confirmBtn")}</button>
              <button type="button" disabled={ctl.isPending} onClick={() => { setPending(null); setDemoAck(false); }} className={`${btn} border border-border text-foreground`} data-testid={`button-ops-cancel-${slug}`}>{tx("ops.cancel")}</button>
            </div>
          </div>}

          {msg?.botId === bot.id && <div role="status" className="mt-2 space-y-1 text-[11px]" data-testid={`text-ops-message-${slug}`}>
            <p className={msg.ok ? "text-foreground" : "text-destructive"}>{messageIssue ? tx(`ops.issue.${messageIssue}`) : msg.text}</p>
            {messageIssue && <div className="flex items-center justify-between gap-2">
              <Link href="/system" className="inline-flex min-h-10 items-center font-semibold text-primary underline underline-offset-4">{tx("ops.openConnections")}</Link>
              <InfoButton title={tx("ops.reasonTitle")} testId={`button-ops-error-${slug}`}><p className="break-words">{msg.text}</p></InfoButton>
            </div>}
            {msg.ok && <p className="text-muted-foreground">{tx("ops.receiptNotProof")}</p>}
            {msg.report && <div className="rounded-md border border-border bg-secondary/25 p-2" data-testid={`report-ops-mt4-${slug}`}>
              <p className="font-semibold text-foreground">{tx("ops.mt4Report")}: <span className="mono">{msg.report.status} · {msg.report.reason}</span></p>
              {(!msg.report.observedAt || now - Date.parse(msg.report.observedAt) > 30_000 || q.isError) &&
                <p className="text-amber">{tx("ops.notCurrent")} · {tx("ops.receiptNotProof")}</p>}
              <p className="mono text-muted-foreground">{tx("ops.observedAt")} {fmt(msg.report.observedAt)} · {tx("ops.openPositions")} {msg.report.openPositions ?? tx("ops.na")} · {tx("ops.closedTrades")} {msg.report.closedTrades ?? tx("ops.na")}</p>
              {msg.report.diagnostics && <p className="mono text-muted-foreground">bridge {msg.report.diagnostics.bridge} · account {msg.report.diagnostics.account} · market {msg.report.diagnostics.market} · mapping {msg.report.diagnostics.mapping}</p>}
              {msg.report.status !== "READY" && <p className="text-amber">{tx("ops.mt4NotReady")}</p>}
            </div>}
          </div>}
        </li>;
      })}
    </ul>}
    <p className="text-[10px] text-muted-foreground">{tx("ops.footer")}</p>
  </div>;
}
