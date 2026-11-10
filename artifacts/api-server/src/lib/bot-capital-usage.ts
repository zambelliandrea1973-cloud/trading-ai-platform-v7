import { createHash } from "node:crypto";
import type { BotCapitalUsage, BertoDemoStatus } from "@workspace/api-zod";
import { bertoSimulationsTable, bertoDemoRunsTable } from "@workspace/db";
import type { NormalizedPosition } from "./broker/contract";
import { Mt5OutboundService } from "./broker/outbound-store";
import { mt5OutboundStore } from "./broker/outbound-postgres-store";

type Portfolio = typeof bertoSimulationsTable.$inferSelect;
type Main = typeof bertoDemoRunsTable.$inferSelect;
type Device = { deviceId: string; lastSeenAt: Date | null; clientIdentity?: unknown };
type RequestItem = { key: number; strategyId: string; id: string; symbol: string; side: string; volume: number };
type Evidence = { observedAt: string; items: Map<number, number | null>; native: Map<string, number | null> | null };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const marginValue = (v: unknown) => finite(v) && v >= 0 ? v : null;
const fresh = (at: unknown, now: number, age = 30_000) => typeof at === "string" &&
  now - Date.parse(at) >= -1000 && now - Date.parse(at) <= age;
const transport = new Mt5OutboundService(mt5OutboundStore);
const cache = new Map<string, { retryAfter: number; value?: Evidence; pending?: Promise<void> }>();

export function summarizeCapital(usage: BotCapitalUsage): BotCapitalUsage {
  const complete = usage.openPositions !== null && usage.positions.length === usage.openPositions &&
    usage.positions.every(p => p.margin !== null && Number.isFinite(p.margin) && p.margin >= 0);
  return { ...usage, margin: complete
    ? usage.positions.reduce((sum, p) => sum + p.margin!, 0) : null };
}

/** Validate at receipt, bind identity and exact requested keys, and never
 * reinterpret missing/partial/negative values as zero. */
export function validateMarginEvidence(raw: unknown, accountId: string, currency: string,
  keys: number[], now: number): Evidence {
  if (!record(raw) || raw.accountId !== accountId || raw.currency !== currency ||
    raw.environment !== "DEMO" || raw.source !== "MT5_ORDER_CALC_MARGIN" || raw.readOnly !== true ||
    !fresh(raw.observedAt, now) || !Array.isArray(raw.items)) throw new Error("Invalid margin evidence.");
  const items = new Map<number, number | null>();
  for (const row of raw.items) {
    if (!record(row) || !Number.isInteger(row.key) || !keys.includes(row.key as number) || items.has(row.key as number)) {
      throw new Error("Margin key mismatch.");
    }
    items.set(row.key as number, marginValue(row.margin));
  }
  if (items.size !== keys.length) throw new Error("Incomplete margin evidence.");
  let native: Evidence["native"] = null;
  if (Array.isArray(raw.native)) {
    native = new Map();
    for (const p of raw.native) {
      if (!record(p) || typeof p.id !== "string" || typeof p.ticket !== "string" || native.has(p.id)) {
        throw new Error("Invalid native margin evidence.");
      }
      const margin = marginValue(p.margin);
      native.set(p.id, margin);
      native.set(`ticket:${p.ticket}`, margin);
    }
  }
  return { observedAt: raw.observedAt as string, items, native };
}

export async function getBotCapitalUsage(input: {
  userId: string; rows: Portfolio[]; main?: Main; native: BertoDemoStatus; device?: Device | null;
  nativePositions?: NormalizedPosition[] | null;
}, deps = { request: (device: string, path: string) => transport.request(device, path, 10_000), now: Date.now }): Promise<BotCapitalUsage[]> {
  const now = deps.now(), main = input.main, device = input.device;
  const usages: BotCapitalUsage[] = [];
  const requests: RequestItem[] = [];
  for (const row of [...input.rows].sort((a, b) => a.strategyId.localeCompare(b.strategyId))) {
    const state = record(row.state) ? row.state : {};
    const positions = Array.isArray(state.positions) ? state.positions.filter(p => record(p) && p.status === "OPEN").sort((a, b) => String(a.id).localeCompare(String(b.id)))
      : record(state.position) ? [state.position] : [];
    const bound = main && row.deviceId === main.deviceId && row.accountId === main.accountId;
    const reportId = (p: Record<string, unknown>) => row.strategyId === "FIVE_BRAINS_PAPER"
      ? `five-brains-${p.openedAt}` : row.strategyId === "STATISTICAL_MEAN_REVERSION_V1"
        ? `andrea9-${p.openedAt}` : String(p.id);
    const usage: BotCapitalUsage = {
      strategyId: row.strategyId, mode: "PAPER", openPositions: positions.length, margin: null,
      capital: row.initialCapital, currency: row.currency, observedAt: positions.length === 0 ? new Date(now).toISOString() : null,
      reason: positions.length === 0 ? "FLAT" : "UNAVAILABLE",
      positions: positions.map(p => ({ id: reportId(p), margin: null })),
    };
    for (const p of positions) {
      const symbol = typeof p.brokerSymbol === "string" ? p.brokerSymbol : row.brokerSymbol;
      if (bound && symbol && typeof p.id === "string" && ["buy", "sell"].includes(String(p.side)) &&
        finite(p.volume) && p.volume > 0 && row.currency === input.native.currency) {
        requests.push({ key: requests.length, strategyId: row.strategyId, id: reportId(p), symbol, side: String(p.side), volume: p.volume });
      }
    }
    usages.push(summarizeCapital(usage));
  }
  const metric = input.native.positionMetrics;
  const count = metric?.status === "READY" && fresh(metric.observedAt, now) ? metric.openPositions : null;
  const openNative = input.nativePositions
    ? input.nativePositions.map(position => ({
      id: position.externalId, positionId: position.identifier ?? position.externalId,
    })).sort((a, b) => a.id.localeCompare(b.id))
    : input.native.orders.filter(o => o.status === "OPEN")
      .map(order => ({ id: order.id, positionId: order.positionId }))
      .sort((a, b) => a.id.localeCompare(b.id));
  const state = record(main?.state) ? main!.state : {};
  const native: BotCapitalUsage = {
    strategyId: "BERTO_GOLDEN_SETUP", mode: "DEMO", openPositions: count, margin: null,
    capital: finite(state.initialBalance) && state.initialBalance > 0 ? state.initialBalance : null,
    currency: input.native.currency, observedAt: count !== null ? metric?.observedAt ?? null : null, reason: count === 0 ? "FLAT" : "UNAVAILABLE",
    positions: openNative.map(p => ({ id: p.id, margin: null })),
  };
  // A verified flat native snapshot is authoritative, even when an older
  // ledger row has not yet been reconciled.
  if (count === 0) native.positions = [];
  usages.push(summarizeCapital(native));
  const identity = record(device?.clientIdentity) ? device.clientIdentity : {};
  const capable = Array.isArray(identity.bridgeCapabilities) &&
    identity.bridgeCapabilities.includes("position-margin-readonly-v1");
  const online = device?.lastSeenAt && now - device.lastSeenAt.getTime() >= -1000 && now - device.lastSeenAt.getTime() <= 30_000;
  if (!main || !device || device.deviceId !== main.deviceId || !online || !capable || !input.native.currency) {
    return usages.map(u => u.openPositions === 0 ? u : { ...u, reason: !online ? "OFFLINE" : !capable ? "BRIDGE_UPDATE_REQUIRED" : "UNAVAILABLE" });
  }
  if (requests.length === 0 && count === 0) return usages;
  const key = createHash("sha256").update(JSON.stringify([
    input.userId, main.deviceId, main.accountId, input.native.currency, identity.bridgeBuildId,
    requests, count, openNative.map(p => [p.id, p.positionId]),
  ])).digest("hex");
  for (const [k, entry] of cache) if (!entry.pending && entry.retryAfter < now - 60_000) cache.delete(k);
  let entry = cache.get(key);
  if (!entry || (!entry.pending && now >= entry.retryAfter)) {
    entry = { retryAfter: now + 30_000 };
    cache.set(key, entry);
    const target = entry;
    // Reporting must not hold the comparison HTTP response open or change a bot's cycle.
    target.pending = (async () => {
      try {
        let combined: Evidence | undefined;
        const batches: RequestItem[][] = [[]];
        const encode = (batch: RequestItem[]) => Buffer.from(JSON.stringify(
          batch.map(p => [p.key, p.symbol, p.side, p.volume]))).toString("base64url");
        for (const item of requests) {
          const batch = batches.at(-1)!;
          if (batch.length >= 10 || encode([...batch, item]).length > 900) batches.push([item]);
          else batch.push(item);
        }
        for (const [index, batch] of batches.entries()) {
          const encoded = encode(batch);
          const query = new URLSearchParams({ accountId: main.accountId, items: encoded, native: index === 0 ? "1" : "0" });
          const raw = await deps.request(device.deviceId, `simulation/position-margins?${query}`);
          const evidence = validateMarginEvidence(raw, main.accountId, input.native.currency!, batch.map(p => p.key), deps.now());
          if (!combined) combined = evidence;
          else {
            for (const [k, value] of evidence.items) combined.items.set(k, value);
            // Oldest computation governs the combined snapshot's expiry.
            if (Date.parse(evidence.observedAt) < Date.parse(combined.observedAt)) combined.observedAt = evidence.observedAt;
          }
        }
        target.value = combined;
      } catch {
        target.value = undefined;
      } finally {
        target.pending = undefined;
        target.retryAfter = deps.now() + 30_000;
      }
    })();
  }
  const evidence = entry.value;
  if (!evidence || !fresh(evidence.observedAt, now)) return usages;
  return usages.map(usage => {
    if (usage.openPositions === 0) return usage;
    const positions = usage.positions.map(p => {
      if (usage.mode === "DEMO") {
        const order = openNative.find(o => o.id === p.id);
        const value = order?.positionId ? evidence.native?.get(order.positionId) : undefined;
        return { id: p.id, margin: value ?? null };
      }
      const item = requests.find(r => r.strategyId === usage.strategyId && r.id === p.id);
      return { id: p.id, margin: item ? evidence.items.get(item.key) ?? null : null };
    });
    const result = summarizeCapital({ ...usage, positions, observedAt: evidence.observedAt });
    return { ...result, reason: result.margin === null ? "UNAVAILABLE" : "MT5_ORDER_CALC_MARGIN" };
  });
}
