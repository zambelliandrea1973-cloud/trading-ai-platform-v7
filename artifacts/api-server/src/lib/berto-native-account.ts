import type { BertoNativeAccountMetrics, BertoNativePositionMetrics } from "@workspace/api-zod";
import type { AccountSnapshot, NormalizedPosition } from "./broker/contract";

type PositionEvidence = {
  accountId: string; currency: string; observedAt: string; openPnl: number;
  strategyId: string; openPositions: number;
};
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const fresh = (v: unknown, now: number) => typeof v === "string" &&
  Number.isFinite(Date.parse(v)) && now - Date.parse(v) >= -1_000 && now - Date.parse(v) <= 30_000;

/** Bridge berto/state contains only positions matching BERTO's magic, symbol and comment. */
export function projectBertoPositionEvidence(value: {
  accountId: string; currency: string; observedAt: string; positions: Record<string, unknown>[];
  strategyId?: string;
}): PositionEvidence | null {
  if (!value.currency || !Number.isFinite(Date.parse(value.observedAt)) ||
    value.positions.some(position => !record(position) || !finite(position.profit))) return null;
  const openPnl = value.positions.reduce((sum, position) => sum + (position.profit as number), 0);
  if (!Number.isFinite(openPnl)) return null;
  return { accountId: value.accountId, currency: value.currency, observedAt: value.observedAt,
    strategyId: value.strategyId ?? "BERTO_GOLDEN_SETUP", openPositions: value.positions.length,
    openPnl: Number(openPnl.toFixed(8)) };
}

/** Only persisted, validated berto/state snapshots qualify, never whole-account readings. */
export function bertoPositionMetrics(state: unknown, accountId: string | undefined,
  strategyId = "BERTO_GOLDEN_SETUP", currency?: string, now = Date.now()): BertoNativePositionMetrics {
  const empty: BertoNativePositionMetrics = { status: "UNAVAILABLE", source: "AXI_DEMO_MT5",
    observedAt: null, expiresAt: null, currency: null, openPnl: null, openPositions: null };
  const position = record(state) && record(state.nativePositionMetrics) ? state.nativePositionMetrics : null;
  if (!position || !accountId || position.accountId !== accountId || position.strategyId !== strategyId ||
    typeof position.currency !== "string" || !position.currency || (currency && currency !== position.currency) ||
    !finite(position.openPnl) || !finite(position.openPositions) ||
    !Number.isSafeInteger(position.openPositions) || position.openPositions < 0 ||
    (position.openPositions === 0 && position.openPnl !== 0) ||
    typeof position.observedAt !== "string" || !Number.isFinite(Date.parse(position.observedAt)) ||
    Date.parse(position.observedAt) > now + 1000) return empty;
  const times = { observedAt: position.observedAt,
    expiresAt: new Date(Date.parse(position.observedAt) + 30_000).toISOString(), currency: position.currency };
  if (!fresh(position.observedAt, now)) return { ...empty, ...times, status: "STALE" };
  return { ...empty, ...times, status: "READY", openPnl: position.openPnl, openPositions: position.openPositions };
}

/**
 * Fallback projection from a fresh whole-account MT5 positions read. Every
 * row must retain its native comment so an empty strategy match is meaningful.
 */
export function projectBertoPositionsRead(value: {
  accountId: string; currency: string; observedAt: string; accountObservedAt: string;
  positions: NormalizedPosition[]; commentPrefix: string; strategyId?: string; now?: number;
}): { metrics: BertoNativePositionMetrics; positions: NormalizedPosition[] } | null {
  if (!value.accountId || !value.currency || !value.commentPrefix ||
    !fresh(value.observedAt, value.now ?? Date.now()) ||
    !fresh(value.accountObservedAt, value.now ?? Date.now())) return null;
  if (value.positions.some(position => !position.externalId || !position.symbol ||
    typeof position.comment !== "string" || !position.comment.trim()) ||
    new Set(value.positions.map(position => position.externalId)).size !== value.positions.length) return null;
  const positions = value.positions.filter(position => position.comment!.startsWith(value.commentPrefix));
  const profits = positions.map(position => position.profit);
  if (!profits.every(finite)) return null;
  const openPnl = Number(profits.reduce((sum, profit) => sum + profit, 0).toFixed(8));
  const observedAt = value.observedAt;
  return {
    metrics: {
      status: "READY", source: "AXI_DEMO_MT5", observedAt,
      expiresAt: new Date(Date.parse(observedAt) + 30_000).toISOString(),
      currency: value.currency, openPnl, openPositions: positions.length,
    },
    positions,
  };
}

export function createBertoAccountReader(
  read: (deviceId: string) => Promise<AccountSnapshot>,
  now: () => number = Date.now,
) {
  // Coalesce both successful reads and failures; dashboard polling must not flood the PC.
  const cache = new Map<string, { until: number; pending: Promise<Partial<BertoNativeAccountMetrics>> }>();
  return async (input: {
    userId: string; deviceId?: string; accountId?: string; online: boolean; state?: unknown;
  }): Promise<BertoNativeAccountMetrics> => {
    const base: BertoNativeAccountMetrics = {
      status: "UNAVAILABLE", reason: null, currency: null, observedAt: null,
      balance: null, equity: null, margin: null, freeMargin: null,
      strategyOpenPnl: null, strategyObservedAt: null,
    };
    const state = record(input.state) ? input.state : {};
    const position = bertoPositionMetrics(state, input.accountId, "BERTO_GOLDEN_SETUP",
      typeof state.currency === "string" ? state.currency : undefined, now());
    if (position.status === "READY") {
      base.strategyOpenPnl = position.openPnl;
      base.strategyObservedAt = position.observedAt;
      base.currency = position.currency;
    }
    if (!input.deviceId || !input.accountId || !input.online) {
      return { ...base, reason: "Bridge del conto DEMO non raggiungibile; nessun valore stimato." };
    }
    for (const [key, entry] of cache) if (entry.until < now()) cache.delete(key);
    const key = JSON.stringify([input.userId, input.deviceId, input.accountId]);
    let entry = cache.get(key);
    if (!entry) {
      const pending = (async (): Promise<Partial<BertoNativeAccountMetrics>> => {
        try {
          const account = await read(input.deviceId!);
          if (account.externalAccountId !== input.accountId || !account.accountIdentityVerified ||
            account.accountEnvironment !== "DEMO" || account.terminalType !== "MT5" ||
            !fresh(account.observedAt, now()) || !account.currency ||
            !finite(account.balance) || !finite(account.equity)) {
            return { reason: "Identità, conto DEMO o freschezza della lettura MT5 non verificati." };
          }
          return { status: "READY", reason: null, currency: account.currency, observedAt: account.observedAt!,
            balance: account.balance, equity: account.equity,
            margin: finite(account.margin) ? account.margin : null,
            freeMargin: finite(account.freeMargin) ? account.freeMargin : null };
        } catch {
          return { reason: "Lettura conto Axi DEMO non riuscita; nessun saldo o equity inventato." };
        }
      })();
      entry = { until: now() + 20_000, pending };
      cache.set(key, entry);
    }
    const account = await entry.pending;
    if (!fresh(base.strategyObservedAt, now())) {
      base.strategyOpenPnl = null;
      base.strategyObservedAt = null;
    }
    if (account.status === "READY" && !fresh(account.observedAt, now())) {
      return { ...base, reason: "Lettura conto Axi DEMO scaduta; in attesa di aggiornamento." };
    }
    if (account.currency && base.currency && base.currency !== account.currency) {
      base.strategyOpenPnl = null;
      base.strategyObservedAt = null;
    }
    return { ...base, ...account };
  };
}
