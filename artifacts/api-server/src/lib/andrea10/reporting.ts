import type { Andrea10NativeDemo } from "@workspace/api-zod";
import { digest, STRATEGY } from "./engine";
import { nativeStateSchema } from "./reconciliation";

export const DEMO_REPORT_MAX_AGE_MS = 10_000;
type Trade = { id: string; mode: string; status: string; signalKey: string;
  detail: unknown };
type Command = { status: string; responseStatusCode: number | null; resultLate: boolean;
  completedAt: Date | null; createdAt: Date; responseBody: unknown };

/** Projection only: no reconciliation, ledger mutation, execution or broker calls. */
export function projectAndrea10Demo(input: {
  userId: string; accountId: string; bound: boolean; currency: string | null;
  trades: Trade[]; command: Command | null; now?: number;
}): Andrea10NativeDemo {
  const now = input.now ?? Date.now();
  const trades = input.trades.filter(t => t.mode === "DEMO");
  const active = trades.filter(t => ["OPEN", "SUBMITTING", "UNCERTAIN"].includes(t.status));
  const base: Andrea10NativeDemo = {
    status: "UNAVAILABLE", reason: "Lettura nativa Andrea10 non disponibile.",
    observedAt: null, expiresAt: null, currency: null, openPositions: null,
    submitting: active.filter(t => t.status === "SUBMITTING").length,
    uncertain: active.filter(t => t.status === "UNCERTAIN").length,
    confirmedTradeIds: [], openProfit: null, stopRisk: null,
  };
  const unavailable = (reason: string): Andrea10NativeDemo => ({ ...base, reason,
    // A recorded OPEN without current native proof remains possible exposure.
    uncertain: base.uncertain + active.filter(t => t.status === "OPEN").length });
  if (!input.bound) return unavailable("Proprietario, PC selezionato o conto MT5 non confermati.");
  const c = input.command;
  if (!c || c.status !== "completed" || c.responseStatusCode !== 200 || c.resultLate || !c.completedAt)
    return unavailable("Ultima lettura nativa Andrea10 assente, fallita o fuori tempo; nessun valore stimato.");
  const parsed = nativeStateSchema.safeParse(c.responseBody);
  if (!parsed.success || parsed.data.accountId !== input.accountId)
    return unavailable("Identità DEMO o risposta nativa Andrea10 non verificata.");
  const native = parsed.data, at = Date.parse(native.observedAt);
  if (!Number.isFinite(at) || at > now + 1000 || at > c.completedAt.getTime() + 1000 ||
    at < c.createdAt.getTime() - 1000 || c.completedAt.getTime() > now + 1000)
    return unavailable("Orario della prova nativa Andrea10 non valido.");
  base.observedAt = native.observedAt;
  base.expiresAt = new Date(at + DEMO_REPORT_MAX_AGE_MS).toISOString();
  if (now - at > DEMO_REPORT_MAX_AGE_MS)
    return { ...unavailable("Lettura nativa Andrea10 scaduta; attesa di una nuova prova."), status: "STALE" };
  const tag = (t: Trade) => `A10_${digest([input.userId, input.accountId, STRATEGY, t.signalKey, "DEMO"]).slice(0, 20)}`;
  const matches = native.positions.map(p => active.filter(t => {
    const d = t.detail as Record<string, unknown> | null;
    return d && tag(t) === p.comment && d.brokerSymbol === p.symbol &&
      d.volume === p.volume && (d.side === "BUY" ? 0 : d.side === "SELL" ? 1 : -1) === p.type;
  }));
  if (new Set(native.positions.map(p => String(p.ticket))).size !== native.positions.length ||
    matches.some(m => m.length !== 1) ||
    new Set(matches.map(m => m[0]!.id)).size !== matches.length ||
    native.orders.some(o => !active.some(t => tag(t) === o.comment &&
      (t.detail as Record<string, unknown> | null)?.brokerSymbol === o.symbol)))
    return unavailable("Esposizione nativa non attribuibile univocamente agli intenti Andrea10.");
  const confirmedTradeIds = matches.map(m => m[0]!.id);
  const profit = native.positions.reduce((sum, p) => sum + p.profit, 0);
  if (!Number.isFinite(profit)) return unavailable("P&L nativo Andrea10 non valido.");
  const nativeRisk = native.positions.every(p => typeof p.riskAtStop === "number")
    ? native.positions.reduce((sum, p) => sum + p.riskAtStop!, 0) : null;
  return { ...base, status: "READY",
    reason: "Posizioni confermate dal terminale. P&L aperto MT5 esclusi swap e commissioni; rischio allo stop disponibile solo con calcolo nativo.",
    currency: input.currency, confirmedTradeIds, openPositions: native.positions.length,
    // A confirmed native position supersedes an unresolved ledger label for display only.
    submitting: active.filter(t => t.status === "SUBMITTING" && !confirmedTradeIds.includes(t.id)).length,
    uncertain: active.filter(t => (t.status !== "SUBMITTING" && !confirmedTradeIds.includes(t.id)) ||
      (confirmedTradeIds.includes(t.id) && native.orders.some(o => o.comment === tag(t)))).length,
    openProfit: input.currency ? profit : null,
    // No account-currency conversion or reconstruction from the old sizing estimate.
    stopRisk: input.currency && native.orders.length === 0 &&
      (native.positions.length > 0 || active.length === 0) &&
      nativeRisk != null && Number.isFinite(nativeRisk) ? nativeRisk : null };
}
